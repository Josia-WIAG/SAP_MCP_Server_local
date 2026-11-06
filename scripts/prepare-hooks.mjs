import { existsSync } from 'node:fs';

// The previous POSIX shell conditional failed under Windows cmd.exe.
if (process.env.NODE_ENV !== 'production' && process.env.CI !== 'true' && existsSync('.git')) {
  const { default: install } = await import('husky');
  const message = install();
  if (message) console.log(message);
}
