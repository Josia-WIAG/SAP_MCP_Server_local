// Offline/local-only tests. Build, then run with Node 22:
// node --test --experimental-test-isolation=none --test-force-exit tests/test-lazy-metadata.js
// Existing UI imports initialize a token-store timer; force-exit closes that background timer.
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { SAPDiscoveryService } from '../dist/services/sap-discovery.js';
import { SAPClient } from '../dist/services/sap-client.js';
import { MCPServer } from '../dist/mcp-server.js';

const logger = { info() {}, warn() {}, error() {}, debug() {} };
const metadata = {
  version: 'v2',
  namespace: 'Test',
  entitySets: [],
  entityTypes: [
    {
      name: 'PartnerType',
      entitySet: 'Partners',
      namespace: 'Test',
      keys: ['ID'],
      properties: [{ name: 'ID', type: 'Edm.String', nullable: false }],
      navigationProperties: [],
      addressable: true,
    },
  ],
};
const service = (id = 'PARTNER_SRV') => ({
  id,
  technicalName: id,
  odataVersion: 'v2',
  title: id,
  description: '',
  version: '0001',
  url: `/sap/opu/odata/sap/${id}/`,
  metadataUrl: `/sap/opu/odata/sap/${id}/$metadata`,
  metadata: null,
  entitySets: [],
});
function fixture(limit = 2) {
  let allowed = true;
  const config = {
    get: (key, fallback) => (key === 'odata.metadataConcurrency' ? 2 : fallback),
    getServiceFilterConfig: () => ({}),
    getMaxServices: () => limit,
    isServiceAllowed: id => allowed && id.startsWith('PARTNER') && !id.includes('BLOCKED'),
  };
  const discovery = new SAPDiscoveryService({}, logger, config);
  let calls = 0;
  discovery.getServiceMetadata = async () => {
    calls++;
    return structuredClone(metadata);
  };
  return {
    discovery,
    config,
    calls: () => calls,
    revoke: () => {
      allowed = false;
    },
  };
}

test('startup filters the full catalogue without metadata; concurrent consumers share the cache', async () => {
  const f = fixture(1);
  f.discovery.discoverV2Services = async () => [
    service(),
    service('PARTNER_OVER_LIMIT'),
    service('OTHER'),
  ];
  f.discovery.discoverV4Services = async () => [];
  const services = await f.discovery.discoverAllServices();
  assert.deepEqual(
    services.map(s => s.id),
    ['PARTNER_SRV']
  );
  assert.equal(f.calls(), 0);
  assert.equal(services[0].metadata, null);
  await assert.rejects(f.discovery.ensureMetadata('PARTNER_OVER_LIMIT'));
  await assert.rejects(f.discovery.ensureMetadata('OTHER'));
  const results = await Promise.all(
    Array.from({ length: 10 }, () => f.discovery.ensureMetadata('PARTNER_SRV'))
  );
  assert.equal(f.calls(), 1);
  assert.ok(results.every(s => s === services[0]));
  await f.discovery.ensureMetadata('PARTNER_SRV');
  assert.equal(f.calls(), 1);
});

test('failed metadata can be retried; cached services and fallback aliases still obey current filters', async () => {
  const f = fixture();
  const partner = service();
  partner.fallbackService = service('PARTNER_BLOCKED');
  f.discovery.setAvailableServices([partner]);
  f.discovery.getServiceMetadata = async () => {
    throw new Error('Temporary failure');
  };
  await assert.rejects(f.discovery.ensureMetadata(partner.id), /Temporary failure/);
  assert.deepEqual(f.discovery.getDiagnostics().metadataFailures, [partner.id]);
  await assert.rejects(f.discovery.ensureMetadata('PARTNER_BLOCKED'));
  f.discovery.getServiceMetadata = async () => structuredClone(metadata);
  await f.discovery.ensureMetadata(partner.id);
  assert.deepEqual(f.discovery.getDiagnostics().metadataFailures, []);
  f.revoke();
  await assert.rejects(f.discovery.ensureMetadata(partner.id));
  assert.throws(() => f.discovery.assertRequestAllowed(partner.url + 'Partners'));
});

test('queued requests recheck access after a catalogue change and concurrency stays bounded', async () => {
  const f = fixture();
  const entries = [service(), service('PARTNER_TWO'), service('PARTNER_QUEUED')];
  f.discovery.setAvailableServices(entries);
  const releases = [];
  let active = 0,
    peak = 0;
  const requested = [];
  f.discovery.getServiceMetadata = async s => {
    requested.push(s.id);
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => releases.push(resolve));
    active--;
    return structuredClone(metadata);
  };
  const pending = entries.map(s => f.discovery.ensureMetadata(s.id));
  const outcomes = Promise.allSettled(pending);
  assert.equal(peak, 2);
  f.discovery.setAvailableServices([]);
  releases.forEach(resolve => resolve());
  assert.ok((await outcomes).every(r => r.status === 'rejected'));
  assert.deepEqual(requested, ['PARTNER_SRV', 'PARTNER_TWO']);
});

test('raw URLs, traversal, prefix tricks and batch cannot escape the selected services', async () => {
  const f = fixture();
  f.discovery.setAvailableServices([service()]);
  let destinations = 0;
  const client = new SAPClient(
    {
      getDestinationWithJWT: async () => {
        destinations++;
        throw new Error('No network expected');
      },
    },
    logger
  );
  client.setServiceAccessGuard(url => f.discovery.assertRequestAllowed(url));
  const root = service().url;
  f.discovery.assertRequestAllowed(root + 'Partners?$top=1');
  for (const path of [
    '/sap/opu/odata/sap/OTHER/Partners',
    root.slice(0, -1) + '_OTHER/Partners',
    root + '../OTHER/Partners',
    root + '%2e%2e%2fOTHER/Partners',
    root + '%252e%252e%252fOTHER/Partners',
    root + '$batch',
    `https://external.invalid${root}Partners`,
    `//external.invalid${root}Partners`,
    root + '\\..\\OTHER/Partners',
  ])
    await assert.rejects(client.executeCRUDOperation('read', path));
  assert.equal(destinations, 0);
});

test('HTTP redirects cannot forward a permitted request to an excluded service', async () => {
  const f = fixture();
  f.discovery.setAvailableServices([service()]);
  const received = [];
  const server = http.createServer((request, response) => {
    received.push(request.url);
    response.writeHead(302, { Location: '/sap/opu/odata/sap/OTHER/Partners' });
    response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const client = new SAPClient(
      { getDestinationWithJWT: async () => ({ url: `http://127.0.0.1:${server.address().port}` }) },
      logger
    );
    client.setServiceAccessGuard(url => f.discovery.assertRequestAllowed(url));
    await assert.rejects(client.executeCRUDOperation('read', service().url + 'Partners'));
    assert.deepEqual(received, [service().url + 'Partners']);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('MCP sessions share lazy metadata; schema, entities, resources and operations reject excluded IDs', async () => {
  const f = fixture();
  const entries = [service()];
  f.discovery.setAvailableServices(entries);
  const clients = [],
    servers = [];
  try {
    for (let i = 0; i < 2; i++) {
      const server = new MCPServer(entries, undefined, undefined, f.discovery);
      await server.initialize();
      servers.push(server);
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await server.getServer().connect(serverTransport);
      const client = new Client({ name: 'lazy-test', version: '1.0.0' });
      await client.connect(clientTransport);
      clients.push(client);
    }
    const listed = await clients[0].readResource({ uri: 'sap://services' });
    assert.equal(JSON.parse(listed.contents[0].text).services[0].metadataLoaded, false);
    assert.equal(f.calls(), 0);
    await clients[0].callTool({
      name: 'discover-service-entities',
      arguments: { serviceId: 'PARTNER_SRV' },
    });
    await clients[1].callTool({
      name: 'get-entity-schema',
      arguments: { serviceId: 'PARTNER_SRV', entityName: 'PartnerType' },
    });
    await clients[1].readResource({ uri: 'sap://service/PARTNER_SRV/metadata' });
    assert.equal(f.calls(), 1);
    for (const name of [
      'discover-service-entities',
      'get-entity-schema',
      'execute-entity-operation',
    ]) {
      const result = await clients[0].callTool({
        name,
        arguments: { serviceId: 'OTHER', entityName: 'PartnerType', operation: 'read' },
      });
      assert.equal(result.isError, true);
    }
    await assert.rejects(clients[0].readResource({ uri: 'sap://service/OTHER/metadata' }));
    assert.equal(f.calls(), 1);
  } finally {
    await Promise.all(clients.map(client => client.close()));
    await Promise.all(servers.map(server => server.getServer().close()));
  }
});
