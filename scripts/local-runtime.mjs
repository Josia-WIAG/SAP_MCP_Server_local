import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function initializeLocalConfig(projectRoot) {
  const template = readFileSync(join(projectRoot, 'config/local.env.example'));
  try {
    writeFileSync(join(projectRoot, '.env'), template, { flag: 'wx', mode: 0o600 });
    return { created: true };
  } catch (error) {
    if (error.code === 'EEXIST') return { created: false };
    throw error;
  }
}

export function validateLocalNode(version = process.versions.node,
  supportsSystemCA = process.allowedNodeEnvironmentFlags.has('--use-system-ca')) {
  const [major, minor, patch] = version.split('.').map(Number);
  if (major !== 22 || minor < 23 || (minor === 23 && patch < 4) || !supportsSystemCA) {
    throw new Error('Der lokale Schnellstart benötigt Node.js-22 ab 22.23.4 und --use-system-ca (>=22.23.4 <23).');
  }
}

function validateDestination(destination) {
  let url;
  try { url = new URL(destination.url); } catch {
    throw new Error('SAP_URL muss eine gültige HTTPS-Basisadresse sein.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.pathname !== '/' || url.hostname === 'your-sap-host') {
    throw new Error('SAP_URL: HTTPS-Basisadresse ohne Benutzer, Passwort, Pfad oder URL-Parameter eintragen.');
  }
  if (typeof destination.username !== 'string' || !destination.username.trim() ||
      destination.username === 'your-sap-user' || typeof destination.password !== 'string' ||
      !destination.password || destination.password === 'replace-with-your-password') {
    throw new Error('SAP_USER und SAP_PASSWORD in .env mit den eigenen SAP-Zugangsdaten befüllen.');
  }
  if (!/^\d{3}$/.test(destination.sapClient ?? '')) {
    throw new Error('SAP_CLIENT muss ein dreistelliger Mandant sein, zum Beispiel 100 oder 010.');
  }
  return url;
}

/** Adapt simple local settings to the existing SAP Cloud SDK destination format, in memory only. */
export function configureLocalEnvironment(environment) {
  if (environment.VCAP_APPLICATION || environment.VCAP_SERVICES) {
    throw new Error('Der lokale Starter ist nicht für Cloud Foundry vorgesehen. Dort npm start verwenden.');
  }
  if (environment.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new Error('TLS-Prüfung darf nicht deaktiviert sein. Betriebssystemvertrauen oder NODE_EXTRA_CA_CERTS verwenden.');
  }
  const name = environment.SAP_DESTINATION_NAME || 'LOCAL_S4';
  let destination;
  if (environment.SAP_URL || environment.SAP_USER || environment.SAP_PASSWORD) {
    destination = {
      name, url: environment.SAP_URL, username: environment.SAP_USER,
      password: environment.SAP_PASSWORD, sapClient: environment.SAP_CLIENT || '100',
      authentication: 'BasicAuthentication',
    };
  } else {
    let destinations;
    try { destinations = JSON.parse(environment.destinations || '[]'); } catch {
      throw new Error('Die bestehende destinations-Konfiguration ist kein gültiges JSON.');
    }
    if (!Array.isArray(destinations)) throw new Error('destinations muss eine JSON-Liste sein.');
    destination = destinations.find(entry => entry?.name === name);
    if (!destination) throw new Error('Zuerst npm run setup:local ausführen und SAP_URL, SAP_CLIENT, SAP_USER und SAP_PASSWORD eintragen.');
  }
  const url = validateDestination(destination);
  const port = environment.PORT || '3000';
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error('PORT muss zwischen 1 und 65535 liegen.');
  }
  Object.assign(environment, {
    destinations: JSON.stringify([destination]),
    SAP_DESTINATION_NAME: name, SAP_DESTINATION_NAME_RT: name,
    SAP_USE_SINGLE_DESTINATION: 'true', MCP_LOCAL_NO_AUTH: 'true', PORT: port,
  });
  return { sapHost: url.host, client: destination.sapClient, endpoint: `http://127.0.0.1:${port}/mcp` };
}
