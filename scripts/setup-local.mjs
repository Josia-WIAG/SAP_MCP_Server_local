import { fileURLToPath } from 'node:url';
import { initializeLocalConfig, validateLocalNode } from './local-runtime.mjs';

try {
  validateLocalNode();
  const { created } = initializeLocalConfig(fileURLToPath(new URL('../', import.meta.url)));
  console.log(created ? '.env wurde aus config/local.env.example angelegt.' : 'Vorhandene .env bleibt unverändert.');
  console.log('SAP_URL, SAP_CLIENT, SAP_USER und SAP_PASSWORD in .env prüfen.');
  console.log('Danach: npm run check:local und npm run start:local');
} catch {
  console.error('Lokale Einrichtung fehlgeschlagen. Aktuelles Node.js 22 und Schreibrechte im Projekt prüfen.');
  process.exitCode = 1;
}
