import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { configureLocalEnvironment, validateLocalNode } from './local-runtime.mjs';

try {
  validateLocalNode();
  if (process.argv.slice(2).some(argument => argument !== '--check')) {
    throw new Error('Aufruf: node scripts/start-local.mjs [--check]');
  }
  const projectRoot = fileURLToPath(new URL('../', import.meta.url));
  const environmentFile = new URL('../.env', import.meta.url);
  if (!existsSync(environmentFile)) throw new Error('.env fehlt. Zuerst npm run setup:local ausführen.');
  dotenv.config({ path: environmentFile, quiet: true });
  const settings = configureLocalEnvironment(process.env);
  console.log(`Lokaler MCP: ${settings.endpoint} | SAP: ${settings.sapHost} | Mandant: ${settings.client}`);
  if (process.argv.includes('--check')) {
    console.log('Konfiguration geprüft. Kein Serverstart und kein SAP-Aufruf.');
  } else {
    const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
    if (!existsSync(entry)) throw new Error('Build fehlt. npm run start:local verwenden.');
    const server = spawn(process.execPath, ['--use-system-ca', entry], {
      cwd: projectRoot, env: process.env, stdio: 'inherit',
    });
    server.on('error', () => {
      console.error('MCP-Server konnte nicht gestartet werden. Node.js-Installation prüfen.');
      process.exitCode = 1;
    });
    server.on('exit', (code, signal) => { process.exitCode = code ?? (signal === 'SIGINT' ? 0 : 1); });
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.on(signal, () => { if (!server.killed) server.kill(signal); });
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
