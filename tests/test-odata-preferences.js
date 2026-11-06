// Offline regression checks; no SAP calls. Build, then: node tests/test-odata-preferences.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  preferenceGroups,
  selectPreferredGroup,
  resolveReadPreference,
  executePreferredRead,
  preferenceStatus,
  findODataService,
  assessODataPairs,
} from '../dist/utils/odata-preferences.js';
import { SAPDiscoveryService } from '../dist/services/sap-discovery.js';

const entity = {
  name: 'PartnerType',
  entitySet: 'Partners',
  namespace: 'Test',
  keys: ['ID'],
  properties: [
    { name: 'ID', type: 'Edm.String', nullable: false },
    { name: 'Category', type: 'Edm.String', nullable: true },
    { name: 'IsActiveEntity', type: 'Edm.Boolean', nullable: false },
  ],
  navigationProperties: [],
  addressable: true,
};
const v2 = {
  id: 'PARTNER_V2_0001',
  odataVersion: 'v2',
  version: '0001',
  url: '/v2/',
  metadata: { entityTypes: [entity] },
};
const v4 = {
  id: 'v4:PARTNER:0001',
  odataVersion: 'v4',
  version: '0001',
  url: '/v4/',
  metadata: { entityTypes: [{ ...entity, name: 'PartnerV4Type' }] },
};
const scope = {
  v2EntitySet: 'Partners',
  v4EntitySet: 'Partners',
  fields: ['ID', 'Category'],
  filter: 'IsActiveEntity eq true',
  orderBy: 'ID',
  maxTop: 1,
};
const rule = {
  v2ServiceId: v2.id,
  v4ServiceId: v4.id,
  confirmed: true,
  scope: 'read',
  evidence: 'Explicitly approved fixture',
  readScopes: [scope],
};
const query = { $select: 'ID,Category', $filter: scope.filter, $orderby: scope.orderBy, $top: 1 };

test('partial equivalence preserves both services and routes only the confirmed read scope', () => {
  assert.equal(preferenceGroups([v2, v4], [rule]).length, 2);
  const route = resolveReadPreference([v2, v4], [rule], v2, entity, query, {});
  assert.equal(route.preferred.service.id, v4.id);
  assert.equal(route.preferred.entity.name, 'PartnerV4Type');
  assert.equal(route.fallback.service.id, v2.id);
  assert.equal(preferenceStatus([v2, v4], [rule])[0].activeReadScopes.length, 1);
  for (const change of [
    { $top: 2 },
    { $skip: 1 },
    { $select: '*' },
    { $select: 'Unverified' },
    { $expand: 'Other' },
    { $filter: undefined },
    { $orderby: undefined },
    { $top: undefined },
  ]) {
    assert.equal(
      resolveReadPreference([v2, v4], [rule], v2, entity, { ...query, ...change }, {}),
      undefined
    );
  }
  assert.equal(
    resolveReadPreference([v2, v4], [rule], v2, entity, query, { P_Other: 'x' }),
    undefined
  );
});

test('missing V4 metadata or schema drift leaves V2 available', () => {
  for (const changed of [
    { ...v4, metadata: null },
    {
      ...v4,
      metadata: {
        entityTypes: [
          {
            ...entity,
            properties: entity.properties.map(p =>
              p.name === 'ID' ? { ...p, type: 'Edm.Guid' } : p
            ),
          },
        ],
      },
    },
  ]) {
    assert.equal(resolveReadPreference([v2, changed], [rule], v2, entity, query, {}), undefined);
    assert.equal(preferenceStatus([v2, changed], [rule])[0].activeReadScopes.length, 0);
  }
});

test('automatic pair checks keep structural matches unconfirmed without an explicit rule', () => {
  const namedV2 = { ...v2, technicalName: 'PARTNER_SRV' };
  const namedV4 = { ...v4, technicalName: 'PARTNER' };
  const checks = assessODataPairs([namedV2, namedV4], []);
  assert.equal(checks.length, 1);
  assert.equal(checks[0].structuralMatch, true);
  assert.equal(checks[0].confirmedScope, null);
  assert.equal(checks[0].decision, 'keep_both_unconfirmed_or_unavailable');
  assert.equal(
    assessODataPairs([v2, v4], [rule])[0].decision,
    'prefer_v4_only_for_confirmed_read_scopes'
  );
});

test('whole-service confirmation collapses the pair while preserving a resolvable fallback', () => {
  const full = { ...rule, scope: 'service', readScopes: [] };
  const groups = preferenceGroups([v2, v4], [full]);
  assert.equal(groups.length, 1);
  const selected = selectPreferredGroup(groups[0]);
  assert.equal(selected.id, v4.id);
  assert.equal(findODataService([selected], v2.id).id, v2.id);
  assert.equal(selectPreferredGroup([{ ...v4, metadata: null }, v2]).id, v2.id);
  assert.equal(preferenceGroups([v2], [full])[0][0].id, v2.id);
});

test('a failed preferred read retries V2 once; successful V4 never calls V2', async () => {
  let primary = 0,
    fallback = 0,
    notices = 0;
  const result = await executePreferredRead(
    async () => {
      primary++;
      throw new Error('V4 unavailable');
    },
    async () => {
      fallback++;
      return 'V2 result';
    },
    () => {
      notices++;
    }
  );
  assert.equal(result, 'V2 result');
  assert.deepEqual([primary, fallback, notices], [1, 1, 1]);
  fallback = 0;
  assert.equal(
    await executePreferredRead(
      async () => 'V4 result',
      async () => {
        fallback++;
      },
      () => {}
    ),
    'V4 result'
  );
  assert.equal(fallback, 0);
  const failure = new Error('V2 also unavailable');
  await assert.rejects(
    executePreferredRead(
      async () => {
        throw new Error('V4 unavailable');
      },
      async () => {
        throw failure;
      },
      () => {}
    ),
    error => error === failure
  );
});

test('both catalogues finish before filters and limits; metadata is loaded only on demand', async () => {
  const full = { ...rule, scope: 'service', readScopes: [] };
  const other = { ...v2, id: 'OTHER' },
    excluded = { ...v2, id: 'EXCLUDED' };
  let leftDone = false,
    rightDone = false,
    active = 0,
    peak = 0;
  const settings = { 'odata.equivalenceRules': [full], 'odata.metadataConcurrency': 2 };
  const config = {
    get: (key, fallback) => settings[key] ?? fallback,
    getServiceFilterConfig: () => ({}),
    getMaxServices: () => 2,
    isServiceAllowed: id => {
      assert.ok(leftDone && rightDone);
      return id !== 'EXCLUDED';
    },
  };
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const discovery = new SAPDiscoveryService({}, logger, config);
  discovery.discoverV2Services = async () => {
    leftDone = true;
    return [structuredClone(v2), other, excluded];
  };
  discovery.discoverV4Services = async () => {
    rightDone = true;
    return [structuredClone(v4)];
  };
  discovery.getServiceMetadata = async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 10));
    active--;
    return { entityTypes: [entity] };
  };
  const services = await discovery.discoverAllServices();
  assert.deepEqual(
    services.map(s => s.id),
    [v4.id, 'OTHER']
  );
  assert.equal(services[0].fallbackService.id, v2.id);
  assert.equal(discovery.getDiagnostics().filteredCount, 3);
  assert.equal(discovery.getDiagnostics().selectedCount, 2);
  assert.equal(discovery.getDiagnostics().processedCount, 0);
  assert.equal(peak, 0);
  // Catalogue responses do not carry metadata, unlike the other preference fixtures.
  for (const service of [services[0], services[0].fallbackService, services[1]]) service.metadata = null;
  await Promise.all([v2.id, v4.id, 'OTHER'].map(id => discovery.ensureMetadata(id)));
  assert.equal(discovery.getDiagnostics().processedCount, 3);
  assert.equal(peak, 2);
});

test('targeted controls remain inside the configured filters', async () => {
  const config = {
    get: (_key, fallback) => fallback,
    getServiceFilterConfig: () => ({}),
    getMaxServices: () => 200,
    isServiceAllowed: id => id === v2.id,
  };
  const discovery = new SAPDiscoveryService(
    {},
    { info() {}, warn() {}, error() {}, debug() {} },
    config
  );
  discovery.discoverV2Services = async () => [v2];
  discovery.discoverV4Services = async () => [v4];
  discovery.getServiceMetadata = async () => {
    throw new Error('Excluded metadata must not be requested');
  };
  assert.deepEqual(await discovery.discoverAllServices([v4.id]), []);
});
