import { cpSync, mkdirSync } from 'node:fs';

const destination = new URL('../dist/public/', import.meta.url);
mkdirSync(destination, { recursive: true });
cpSync(new URL('../src/public/', import.meta.url), destination, { recursive: true });
