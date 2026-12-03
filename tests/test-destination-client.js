// Run after building: node tests/test-destination-client.js
// Uses a local HTTP server and dummy credentials; never connects to SAP.
import assert from 'node:assert/strict';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import http from 'node:http';
import { test } from 'node:test';
import { executeHttpRequest } from '@sap-cloud-sdk/http-client';
import { Config } from '../dist/utils/config.js';
import { Logger } from '../dist/utils/logger.js';
import { DestinationService } from '../dist/services/destination-service.js';
import { SAPClient } from '../dist/services/sap-client.js';

test('destination resolution does not pin expired proxy credentials for design-time or runtime', async () => {
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const calls = [];
  const expired = {
    url: 'https://sap.invalid',
    proxyConfiguration: {
      headers: { 'Proxy-Authorization': 'Bearer expired-test-token' },
    },
  };
  const renewed = {
    url: 'https://sap.invalid',
    proxyConfiguration: {
      headers: { 'Proxy-Authorization': 'Bearer renewed-test-token' },
    },
  };
  let destination = expired;
  const sap = new SAPClient(
    {
      async getDesignTimeDestination(context) {
        calls.push(['design-time', context]);
        return destination;
      },
      async getRuntimeDestination(context) {
        calls.push(['runtime', context]);
        return destination;
      },
    },
    logger
  );
  const contexts = [
    { type: 'design-time', operation: 'discovery' },
    { type: 'runtime', operation: 'read' },
    { operation: 'create' },
  ];
  for (const context of contexts) {
    destination = expired;
    assert.equal(await sap.getDestination(context), expired);
    destination = renewed;
    assert.equal(await sap.getDestination(context), renewed);
  }
  assert.deepEqual(
    calls.map(([type]) => type),
    ['design-time', 'design-time', 'runtime', 'runtime', 'runtime', 'runtime']
  );
  assert.equal(calls[0][1], contexts[0]);
  assert.equal(calls[2][1], contexts[1]);
  destination = renewed;
  assert.equal(await sap.getDestination_legacy(), renewed);
  assert.deepEqual(calls.at(-1), ['design-time', { type: 'design-time', operation: 'discovery' }]);
});

test('JWT destination resolution preserves each user context and retries after a lookup failure', async () => {
  const calls = [];
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  let failure = false;
  const sap = new SAPClient(
    {
      async getDestinationWithJWT(context, jwt) {
        calls.push({ context, jwt });
        if (failure) throw new Error('Temporary destination lookup failure');
        return { url: 'https://sap.invalid', jwt };
      },
    },
    logger
  );
  const context = { type: 'runtime', operation: 'read' };
  const [a, b] = await Promise.all([
    sap.getDestinationWithJWT(context, 'user-a-test-token'),
    sap.getDestinationWithJWT(context, 'user-b-test-token'),
  ]);
  assert.equal(a.jwt, 'user-a-test-token');
  assert.equal(b.jwt, 'user-b-test-token');
  assert.deepEqual(calls, [
    { context, jwt: 'user-a-test-token' },
    { context, jwt: 'user-b-test-token' },
  ]);
  failure = true;
  await assert.rejects(sap.getDestinationWithJWT(context, 'user-a-test-token'), /Temporary/);
  failure = false;
  assert.equal(
    (await sap.getDestinationWithJWT(context, 'user-a-test-token')).jwt,
    'user-a-test-token'
  );
  assert.equal(calls.length, 4);
});

test('local SAP destinations send the configured client on HTTP requests', async () => {
  const keys = ['destinations', 'SAP_DESTINATION_NAME', 'SAP_USE_SINGLE_DESTINATION', 'LOG_LEVEL'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  let received;
  const server = http.createServer((request, response) => {
    received = request.headers;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ d: { results: [] } }));
  });

  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    process.env.SAP_DESTINATION_NAME = 'LOCAL_CLIENT_TEST';
    process.env.SAP_USE_SINGLE_DESTINATION = 'true';
    process.env.LOG_LEVEL = 'error';
    const logger = new Logger('DestinationClientTest');
    const service = new DestinationService(logger, new Config());
    const sapClient = new SAPClient(service, logger);
    const routes = [
      () => service.getDesignTimeDestination(),
      () => service.getRuntimeDestination(),
      () => service.getRuntimeDestinationWithJWT('dummy-token'),
      () => service.getSAPDestination(),
    ];

    for (const client of ['100', '010', undefined]) {
      process.env.destinations = JSON.stringify([
        {
          name: 'LOCAL_CLIENT_TEST',
          url: `http://127.0.0.1:${server.address().port}`,
          username: 'dummy-user',
          password: 'dummy-password',
          sapClient: client,
        },
      ]);

      for (const resolveDestination of routes) {
        const destination = await resolveDestination();
        const response = await executeHttpRequest(destination, {
          method: 'GET',
          url: '/metadata',
          timeout: 3000,
        });
        assert.equal(response.status, 200);
        assert.equal(received['sap-client'], client);
        assert.equal(
          received.authorization,
          `Basic ${Buffer.from('dummy-user:dummy-password').toString('base64')}`
        );
      }

      await sapClient.executeCRUDOperation('read', '/entities?$top=1');
      assert.equal(received['sap-client'], client);

      await sapClient.getMetadata('/catalog/');
      assert.equal(received['sap-client'], client);
      assert.equal(received.accept, 'application/xml');
    }
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});
