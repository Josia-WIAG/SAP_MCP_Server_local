// Explicit read-only SAP check using the local .env. Run from the project root:
// node --use-system-ca tests/test-local-sap-metadata.js
import fs from 'node:fs';
import process from 'node:process';
import dotenv from 'dotenv';
import { Config } from '../dist/utils/config.js';
import { DestinationService } from '../dist/services/destination-service.js';
import { SAPClient } from '../dist/services/sap-client.js';

const logger = { debug() {}, info() {}, warn() {}, error() {} };
const timeout = setTimeout(() => {
  console.error('SAP metadata check timed out. No response details logged.');
  process.exit(1);
}, 20000);

try {
  const local = dotenv.parse(fs.readFileSync('.env'));
  for (const key of ['destinations', 'SAP_DESTINATION_NAME', 'SAP_USE_SINGLE_DESTINATION']) {
    if (local[key] !== undefined) process.env[key] = local[key];
  }
  process.env.LOG_LEVEL = 'error';
  const service = new DestinationService(logger, new Config());
  const destination = await service.getDesignTimeDestination();
  if (!destination.sapClient || !destination.username || !destination.password) {
    throw new Error('Incomplete local destination');
  }
  if (new URL(destination.url).protocol !== 'https:') {
    throw new Error('HTTPS is required');
  }
  const sapClient = new SAPClient(service, logger);
  // No sap-client query parameter: the destination must supply the header.
  const response = await sapClient.getMetadata('/sap/opu/odata/IWFND/CATALOGSERVICE;v=2/');
  const isEdmx = typeof response.data === 'string' && /<(?:[\w.-]+:)?Edmx\b/.test(response.data);
  console.log(
    JSON.stringify({
      check: 'SAP catalog metadata via project SAPClient',
      httpStatus: response.status,
      sapClient: destination.sapClient,
      isEdmx,
    })
  );
  if (response.status !== 200 || !isEdmx) process.exitCode = 1;
} catch (error) {
  const codes = [];
  const statuses = [];
  const pending = [error];
  const seen = new Set();
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    if (typeof current.code === 'string' && /^[A-Z_0-9]+$/.test(current.code))
      codes.push(current.code);
    if (typeof current.response?.status === 'number') statuses.push(current.response.status);
    pending.push(current.cause, current.rootCause);
  }
  console.error(
    JSON.stringify({ check: 'SAP metadata', ok: false, codes, httpStatuses: statuses })
  );
  console.error(
    'SAP metadata check failed. Check local configuration, network, certificates and SAP permissions. No credentials or response details logged.'
  );
  process.exitCode = 1;
} finally {
  clearTimeout(timeout);
}
