import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

test('package entry uses the host SDK and exposes working meantime control', async () => {
  const { stdout } = await promisify(execFile)(process.execPath,
    ['--experimental-strip-types', fileURLToPath(new URL('../scripts/package-entry-smoke.mjs', import.meta.url))],
    { timeout: 30000, maxBuffer: 1024 * 1024 });
  assert.match(stdout, /PACKAGE_ENTRY_PASS/);
});
