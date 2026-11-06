// Build first, then run: node tests/test-parameterized-odata.js
// No SAP connection or credentials are required.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SAPDiscoveryService } from '../dist/services/sap-discovery.js';
import { buildODataReadPath, buildODataKeyPredicate } from '../dist/utils/odata-read-path.js';
import { Logger } from '../dist/utils/logger.js';

const xml = `<?xml version="1.0"?>
<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx">
  <edmx:DataServices>
    <edm:Schema xmlns:edm="http://schemas.microsoft.com/ado/2008/09/edm"
      xmlns:sap="http://www.sap.com/Protocols/SAPData" Namespace="Test.Sales">
      <edm:EntityType Name="Parameters" sap:semantics="parameters">
        <edm:Key><edm:PropertyRef Name="P_ExchangeRateType"/><edm:PropertyRef Name="P_DisplayCurrency"/></edm:Key>
        <edm:Property Name="P_ExchangeRateType" Type="Edm.String" Nullable="false" MaxLength="4"/>
        <edm:Property Name="P_DisplayCurrency" Type="Edm.String" Nullable="false"/>
        <edm:NavigationProperty Name="Results" Relationship="Test.Sales.ToResults" ToRole="Results"/>
      </edm:EntityType>
      <edm:EntityType Name="Result">
        <edm:Key><edm:PropertyRef Name="ID"/></edm:Key>
        <edm:Property Name="ID" Type="Edm.String" Nullable="false"/>
      </edm:EntityType>
      <edm:EntityType Name="Currency">
        <edm:Key><edm:PropertyRef Name="Code"/></edm:Key>
        <edm:Property Name="Code" Type="Edm.String" Nullable="false"/>
      </edm:EntityType>
      <edm:Association Name="ToResults">
        <edm:End Role="Parameters" Type="Test.Sales.Parameters" Multiplicity="1"/>
        <edm:End Role="Results" Type="Test.Sales.Result" Multiplicity="*"/>
      </edm:Association>
      <edm:EntityContainer Name="Container">
        <edm:EntitySet Name="Query" EntityType="Test.Sales.Parameters" sap:creatable="false"/>
        <edm:EntitySet Name="QueryResults" EntityType="Test.Sales.Result" sap:addressable="false"/>
        <edm:EntitySet Name="Currencies" EntityType="Test.Sales.Currency"/>
      </edm:EntityContainer>
    </edm:Schema>
  </edmx:DataServices>
</edmx:Edmx>`;
const discovery = new SAPDiscoveryService({}, {}, {});
const metadata = discovery.parseMetadata(xml, 'v2');
const service = { url: '/sap/opu/odata/sap/SALES/', metadata };
const result = metadata.entityTypes.find(e => e.name === 'Result');
const currency = metadata.entityTypes.find(e => e.name === 'Currency');
const parameters = { P_ExchangeRateType: 'M', P_DisplayCurrency: 'EUR' };

test('XML namespaces, key casing, parameter semantics and association targets survive parsing', () => {
  const parameterEntity = metadata.entityTypes.find(e => e.name === 'Parameters');
  assert.equal(metadata.namespace, 'Test.Sales');
  assert.equal(parameterEntity.entitySet, 'Query');
  assert.equal(parameterEntity.isParameterEntity, true);
  assert.deepEqual(parameterEntity.keys, ['P_ExchangeRateType', 'P_DisplayCurrency']);
  assert.deepEqual(parameterEntity.navigationProperties, [
    { name: 'Results', type: 'Test.Sales.Result', multiplicity: '*' },
  ]);
  assert.deepEqual(result.keys, ['ID']);
  assert.equal(result.addressable, false);
  assert.equal(parameterEntity.properties[0].nullable, false);
  assert.throws(() => discovery.parseMetadata('<broken>', 'v2'));
});

test('parameterized reads address the parameter entity and navigate to results', () => {
  assert.equal(
    buildODataReadPath(service, result, parameters),
    "/sap/opu/odata/sap/SALES/Query(P_ExchangeRateType='M',P_DisplayCurrency='EUR')/Results"
  );
  assert.equal(buildODataReadPath(service, currency, {}), '/sap/opu/odata/sap/SALES/Currencies');
  assert.equal(
    buildODataReadPath(service, result, { ...parameters, session_id: 'ignored' }),
    buildODataReadPath(service, result, parameters)
  );
});

test('missing and unknown parameters fail before any HTTP request', () => {
  assert.throws(() => buildODataReadPath(service, result, {}), /Missing CDS parameters/);
  assert.throws(
    () => buildODataReadPath(service, result, { P_ExchangeRateType: 'M' }),
    /P_DisplayCurrency/
  );
  assert.throws(
    () => buildODataReadPath(service, result, { ...parameters, Other: 'x' }),
    /Unknown CDS parameters/
  );
  assert.throws(
    () => buildODataReadPath(service, result, { ...parameters, P_DisplayCurrency: null }),
    /Missing CDS parameters/
  );
  assert.throws(
    () => buildODataReadPath(service, result, { ...parameters, P_ExchangeRateType: 123 }),
    /Invalid or unsupported/
  );
  assert.throws(
    () => buildODataReadPath(service, result, { ...parameters, P_ExchangeRateType: 'TOO-LONG' }),
    /maximum length/
  );
});

test('quotes and path delimiters cannot escape parameter string literals', () => {
  const path = buildODataReadPath(service, result, { ...parameters, P_DisplayCurrency: "O'B/)?#" });
  assert.equal(
    path,
    "/sap/opu/odata/sap/SALES/Query(P_ExchangeRateType='M',P_DisplayCurrency='O%27%27B%2F%29%3F%23')/Results"
  );
});

test('cyclic HTTP errors remain loggable and secrets remain masked', () => {
  const error = { response: { status: 400 }, password: 'secret-value' };
  error.self = error;
  const sanitized = Logger.sanitize(error);
  assert.equal(sanitized.self, '[Circular]');
  assert.equal(sanitized.response.status, 400);
  assert.ok(!JSON.stringify(sanitized).includes('secret-value'));
  const array = [];
  array.push(array);
  assert.deepEqual(Logger.sanitize(array), ['[Circular]']);
});

test('V2 DateTime parameters and entity keys preserve wall-clock values and validate the calendar', () => {
  const dated = { name: 'Period', keys: ['P_KeyDate'], properties: [{ name: 'P_KeyDate', type: 'Edm.DateTime' }] };
  for (const [input, expected] of [
    ['2026-03-31', '2026-03-31T00:00:00'],
    ['2026-03-31T12:30', '2026-03-31T12:30:00'],
    ['2026-03-31T23:59:59.1234567', '2026-03-31T23:59:59.1234567'],
    ['2024-02-29', '2024-02-29T00:00:00'],
    ['2000-02-29', '2000-02-29T00:00:00'],
    ['1753-01-01', '1753-01-01T00:00:00'],
    ['9999-12-31', '9999-12-31T00:00:00'],
  ]) assert.equal(buildODataKeyPredicate(dated, { P_KeyDate: input }, 'v2'), `P_KeyDate=datetime'${expected}'`);
  for (const input of [
    '2026-02-29', '1900-02-29', '2026-04-31', '2026-00-01', '2026-13-01', '2026-01-00',
    '1752-12-31', '2026-01-01T24:00:00', '2026-01-01T12:60:00', '2026-01-01T12:00:60',
    '2026-01-01T00:00:00.12345678', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00+01:00',
    "2026-01-01')/Other?x=1", "datetime'2026-01-01T00:00:00'", 20260331, null,
  ]) assert.throws(() => buildODataKeyPredicate(dated, { P_KeyDate: input }, 'v2'));
  assert.throws(() => buildODataKeyPredicate(dated, { P_KeyDate: '2026-01-01' }, 'v4'));
});

test('trial-balance date ranges build a parameterized V2 result URL', () => {
  const parameters = {
    name: 'Period', namespace: 'Trial', entitySet: 'Periods', isParameterEntity: true,
    keys: ['P_FromPostingDate', 'P_ToPostingDate'],
    properties: ['P_FromPostingDate', 'P_ToPostingDate'].map(name => ({ name, type: 'Edm.DateTime' })),
    navigationProperties: [{ name: 'Results', type: 'Trial.Balance', multiplicity: '*' }],
  };
  const balance = { name: 'Balance', namespace: 'Trial', entitySet: 'Balances' };
  const service = { url: '/sap/opu/odata/sap/TRIAL/', odataVersion: 'v2', metadata: { entityTypes: [parameters, balance] } };
  assert.equal(buildODataReadPath(service, balance, { P_FromPostingDate: '2026-01-01', P_ToPostingDate: '2026-03-31' }),
    "/sap/opu/odata/sap/TRIAL/Periods(P_FromPostingDate=datetime'2026-01-01T00:00:00',P_ToPostingDate=datetime'2026-03-31T00:00:00')/Results");
});
