// Offline fixtures only: no SAP, HTTP or MCP requests.
// Build first, then run: node tests/test-v4-discovery.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SAPDiscoveryService } from '../dist/services/sap-discovery.js';
import { Config } from '../dist/utils/config.js';
import {
  localODataUrl,
  metadataUrl,
  odataEntityUrl,
  compareODataServices,
  findODataPairCandidates,
} from '../dist/utils/odata-service-comparison.js';
import { buildODataKeyPredicate } from '../dist/utils/odata-read-path.js';

const logger = { info() {}, warn() {}, error() {}, debug() {} };
const backend = 'https://sap.example:44300';
const v4Page = {
  value: [
    {
      GroupId: 'PARTNER_GROUP',
      DefaultSystem: {
        SystemAlias: 'LOCAL',
        Services: [
          {
            ServiceId: 'PARTNER',
            ServiceVersion: '0001',
            RepositoryId: 'SRVD_A2X',
            Description: 'Partner service',
            ServiceUrl:
              '/sap/opu/odata4/sap/partner_group/srvd_a2x/sap/partner/0001/?sap-client=000',
          },
        ],
      },
    },
  ],
};
const config = {
  get: (_key, fallback) => fallback,
  getServiceFilterConfig: () => ({}),
  isServiceAllowed: () => true,
  getMaxServices: () => 100,
};
const discovery = new SAPDiscoveryService({}, logger, config);
const v4 = discovery.parseV4CatalogResponse(v4Page, backend)[0];
const v2 = {
  id: 'PARTNER_SRV_0001',
  technicalName: 'PARTNER_SRV',
  version: '0001',
  odataVersion: 'v2',
  title: 'Partner',
  description: '',
  url: '/sap/opu/odata/sap/PARTNER_SRV/',
  metadataUrl: '/sap/opu/odata/sap/PARTNER_SRV/$metadata',
  entitySets: [],
  metadata: null,
};

test('V4 identity includes group, alias, repository, service and version', () => {
  assert.equal(v4.id, 'v4:PARTNER_GROUP:LOCAL:SRVD_A2X:PARTNER:0001');
  assert.equal(v4.url, '/sap/opu/odata4/sap/partner_group/srvd_a2x/sap/partner/0001/');
  assert.equal(v4.metadataUrl, v4.url + '$metadata');
  const other = structuredClone(v4Page);
  other.value[0].GroupId = 'OTHER_GROUP';
  assert.notEqual(discovery.parseV4CatalogResponse(other, backend)[0].id, v4.id);
});

test('catalogue links keep the backend boundary and cannot override the configured client', () => {
  assert.equal(
    localODataUrl('/sap/opu/odata4/sap/x/?sap-client=000&sap-language=DE', backend),
    '/sap/opu/odata4/sap/x/?sap-language=DE'
  );
  assert.throws(() => localODataUrl('https://other.example/sap/opu/odata4/x/', backend));
  assert.throws(() => localODataUrl('/admin', backend));
  assert.equal(
    metadataUrl('/sap/opu/odata4/x/?sap-language=DE'),
    '/sap/opu/odata4/x/$metadata?sap-language=DE'
  );
  assert.equal(
    odataEntityUrl('/sap/opu/odata4/x/?sap-language=DE', 'Partners'),
    '/sap/opu/odata4/x/Partners?sap-language=DE'
  );
});

test('both catalogues are used, with neither protocol hiding the other', async () => {
  const local = new SAPDiscoveryService({}, logger, config);
  let v2Called = false,
    v4Called = false;
  local.discoverV2Services = async () => {
    v2Called = true;
    return [v2];
  };
  local.discoverV4Services = async () => {
    v4Called = true;
    return [v4];
  };
  local.getServiceMetadata = async () => ({
    entityTypes: [],
    entitySets: [],
    version: 'v4',
    namespace: '',
  });
  const services = await local.discoverAllServices();
  assert.ok(v2Called && v4Called);
  assert.deepEqual(
    services.map(s => s.id),
    [v2.id, v4.id]
  );
  assert.equal(local.getDiagnostics().completed, true);
});

test('V4 schema aliases, key types and direct navigation are parsed', () => {
  const xml = `<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0">
    <edmx:DataServices><Schema xmlns="http://docs.oasis-open.org/odata/ns/edm" Namespace="Test.Partner" Alias="Self">
    <EntityType Name="Partner"><Key><PropertyRef Name="ID"/></Key>
      <Property Name="ID" Type="Edm.Guid" Nullable="false"/>
      <NavigationProperty Name="Children" Type="Collection(Self.Partner)"/>
    </EntityType><EntityContainer Name="Container"><EntitySet Name="Partners" EntityType="Self.Partner"/></EntityContainer>
    </Schema></edmx:DataServices></edmx:Edmx>`;
  const meta = discovery.parseMetadata(xml, 'v4');
  const entity = meta.entityTypes[0];
  assert.equal(entity.entitySet, 'Partners');
  assert.deepEqual(entity.keys, ['ID']);
  assert.equal(entity.navigationProperties[0].type, 'Test.Partner.Partner');
  assert.equal(entity.navigationProperties[0].multiplicity, '*');
  const guid = '12345678-1234-1234-1234-123456789abc';
  assert.equal(buildODataKeyPredicate(entity, { ID: guid }, 'v4'), `ID=${guid}`);
  assert.equal(buildODataKeyPredicate(entity, { ID: guid }, 'v2'), `ID=guid'${guid}'`);
  for (const [type, suffix] of [
    ['Edm.Int64', 'L'],
    ['Edm.Decimal', 'M'],
  ]) {
    const numeric = { ...entity, properties: [{ name: 'ID', type, nullable: false }] };
    assert.equal(buildODataKeyPredicate(numeric, { ID: '42' }, 'v2'), `ID=42${suffix}`);
    assert.equal(buildODataKeyPredicate(numeric, { ID: '42' }, 'v4'), 'ID=42');
  }
});

test('similar names produce candidates, never automatic replacement or equivalence', () => {
  assert.equal(findODataPairCandidates([v2, v4]).length, 1);
  const comparison = compareODataServices(v2, v4);
  assert.equal(comparison.structuralMatch, null);
  assert.equal(comparison.businessEquivalence, 'unconfirmed');
  assert.equal(comparison.automaticReplacement, false);
  const metadata = {
    entityTypes: [
      {
        name: 'Partner',
        entitySet: 'Partners',
        keys: ['ID'],
        properties: [{ name: 'ID', type: 'Edm.String', nullable: false }],
        navigationProperties: [],
      },
    ],
  };
  const structural = compareODataServices({ ...v2, metadata }, { ...v4, metadata });
  assert.equal(structural.structuralMatch, true);
  assert.equal(structural.businessEquivalence, 'unconfirmed');
  assert.equal(structural.automaticReplacement, false);
});

test('a V4 catalogue error does not remove working V2 services', async () => {
  const local = new SAPDiscoveryService({}, logger, config);
  local.discoverV2Services = async () => [v2];
  local.discoverV4Services = async () => {
    local.recordCatalogueError('v4', { response: { status: 403 } });
    return [];
  };
  local.getServiceMetadata = async () => ({
    entityTypes: [],
    entitySets: [],
    version: 'v2',
    namespace: '',
  });
  const services = await local.discoverAllServices();
  assert.deepEqual(
    services.map(s => s.id),
    [v2.id]
  );
  assert.equal(local.getDiagnostics().catalogues.v4.httpStatus, 403);
});

test('V4 technical names match includes, but exclusions cannot be bypassed via an alias', () => {
  const local = new Config();
  local.set('odata.allowAllServices', false);
  local.set('odata.servicePatterns', ['PARTNER']);
  local.set('odata.exclusionPatterns', []);
  assert.equal(local.isServiceAllowed(v4.id, ['PARTNER']), true);
  local.set('odata.exclusionPatterns', ['v4:*']);
  assert.equal(local.isServiceAllowed(v4.id, ['PARTNER']), false);
});
