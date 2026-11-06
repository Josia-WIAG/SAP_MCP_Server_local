import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import dotenv from 'dotenv';
import { configureLocalEnvironment, initializeLocalConfig, validateLocalNode } from '../scripts/local-runtime.mjs';

const settings = () => ({
  SAP_URL: 'https://sap.example.test:44300', SAP_CLIENT: '010',
  SAP_USER: 'dummy-user', SAP_PASSWORD: 'dummy # "quoted" password',
});

test('setup creates .env and never replaces an existing configuration', () => {
  const root = mkdtempSync(join(tmpdir(), 'sap-mcp-local-setup-'));
  mkdirSync(join(root, 'config'));
  const template = Buffer.from('SAP_CLIENT=010\nSAP_PASSWORD="dummy"\n');
  writeFileSync(join(root, 'config/local.env.example'), template);
  try {
    assert.deepEqual(initializeLocalConfig(root), { created: true });
    assert.deepEqual(readFileSync(join(root, '.env')), template);
    writeFileSync(join(root, '.env'), 'do not replace this configuration');
    assert.deepEqual(initializeLocalConfig(root), { created: false });
    assert.equal(readFileSync(join(root, '.env'), 'utf8'), 'do not replace this configuration');
  } finally {
    unlinkSync(join(root, '.env'));
    unlinkSync(join(root, 'config/local.env.example'));
    rmdirSync(join(root, 'config'));
    rmdirSync(root);
  }
});

test('simple SAP fields preserve password characters and leading client zeros without exposing credentials', () => {
  const env = settings();
  const publicSettings = configureLocalEnvironment(env);
  const destination = JSON.parse(env.destinations)[0];
  assert.equal(destination.sapClient, '010');
  assert.equal(destination.password, 'dummy # "quoted" password');
  assert.equal(destination.username, 'dummy-user');
  assert.equal(env.SAP_USE_SINGLE_DESTINATION, 'true');
  assert.equal(env.MCP_LOCAL_NO_AUTH, 'true');
  assert.equal(env.SAP_DESTINATION_NAME_RT, env.SAP_DESTINATION_NAME);
  assert.equal(publicSettings.endpoint, 'http://127.0.0.1:3000/mcp');
  assert.equal(JSON.stringify(publicSettings).includes('dummy'), false);
});

test('existing destinations configuration remains supported without rewriting .env', () => {
  const existing = { name: 'SAP_SYSTEM', url: 'https://sap.example.test:44300',
    username: 'dummy-user', password: 'dummy-password', sapClient: '100' };
  const env = { SAP_DESTINATION_NAME: 'SAP_SYSTEM', destinations: JSON.stringify([existing]), PORT: '3002' };
  const result = configureLocalEnvironment(env);
  assert.deepEqual(JSON.parse(env.destinations), [existing]);
  assert.equal(result.endpoint, 'http://127.0.0.1:3002/mcp');
});

test('placeholders, partial credentials and invalid clients fail before server startup', () => {
  const template = dotenv.parse(readFileSync(new URL('../config/local.env.example', import.meta.url)));
  assert.throws(() => configureLocalEnvironment(template), /SAP_URL/);
  for (const change of [{ SAP_PASSWORD: '' }, { SAP_USER: 'your-sap-user' },
    { SAP_CLIENT: '10' }, { SAP_CLIENT: 'abc' }, { PORT: '65536' }]) {
    assert.throws(() => configureLocalEnvironment({ ...settings(), ...change }));
  }
  assert.throws(() => configureLocalEnvironment({ destinations: 'not-json' }), /gültiges JSON/);
  assert.throws(() => configureLocalEnvironment({ destinations: '{}' }), /JSON-Liste/);
});

test('local setup refuses cloud mode, disabled TLS and credentials embedded in URLs', () => {
  for (const change of [{ VCAP_APPLICATION: '{}' }, { VCAP_SERVICES: '{}' },
    { NODE_TLS_REJECT_UNAUTHORIZED: '0' }, { SAP_URL: 'http://sap.example.test' },
    { SAP_URL: 'https://dummy-user:dummy-password@sap.example.test' },
    { SAP_URL: 'https://sap.example.test/sap/opu/odata/' }]) {
    assert.throws(() => configureLocalEnvironment({ ...settings(), ...change }));
  }
});

test('the documented Node runtime must support OS certificate trust', () => {
  assert.doesNotThrow(() => validateLocalNode('22.23.4', true));
  assert.doesNotThrow(() => validateLocalNode('22.24.0', true));
  assert.throws(() => validateLocalNode('22.23.3', true), /Node.js-22/);
  assert.throws(() => validateLocalNode('22.0.0', false), /Node.js-22/);
  assert.throws(() => validateLocalNode('20.0.0', true), /Node.js-22/);
  assert.throws(() => validateLocalNode('24.0.0', true), /Node.js-22/);
});
