import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getSecretStatus, writeDpapiSecret } from '../dist/dashboard-secrets.js';
import { WindowsServiceController } from '../dist/dashboard-services.js';

const exec = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const psOptions = { windowsHide: true, env: { ...process.env, PSModulePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules' } };

test('Write-Only DPAPI writes encrypted file and WindowsServiceController starts/stops independent sibling services', {
  skip: process.platform !== 'win32' ? 'Requires native Windows DPAPI and PowerShell' : false,
  timeout: 60_000,
}, async (t) => {
  await mkdir(path.join(repoRoot, '.artifacts'), { recursive: true });
  const dir = await mkdtemp(path.join(repoRoot, '.artifacts', 'dash-dpapi-test-'));
  const logsDir = path.join(dir, 'logs');
  await mkdir(logsDir, { recursive: true });
  const dpapiFile = path.join(dir, 'openai-key.dpapi');
  const scriptFile = path.join(dir, 'dummy-service.mjs');
  const recordA = path.join(dir, 'svc-a.json');
  const recordB = path.join(dir, 'svc-b.json');
  const configPath = path.join(dir, 'managed-services.json');
  const controller = new WindowsServiceController();
  const running = new Set();

  t.after(async () => {
    for (const name of running) {
      try { await controller.stopService(configPath, name); } catch { /* Already stopped. */ }
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  });

  // 1. Write-Only DPAPI roundtrip
  const syntheticSecret = 'SYNTHETIC-OPENAI-API-KEY-987654321';
  const receipt = await writeDpapiSecret({
    targetPath: dpapiFile,
    allowedRoot: path.join(repoRoot, '.artifacts'),
    secret: syntheticSecret,
  });
  assert.equal(receipt.written, true);
  assert.equal(getSecretStatus(dpapiFile).configured, true);
  const ciphertext = await readFile(dpapiFile, 'utf8');
  assert.equal(ciphertext.includes(syntheticSecret), false);

  // Verify PowerShell can decrypt it under current user
  const { stdout: decrypted } = await exec(
    powershell,
    [
      '-NoProfile', '-Command',
      `$s = ConvertTo-SecureString ([IO.File]::ReadAllText('${dpapiFile.replaceAll("'", "''")}'));` +
      `$p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s);` +
      `try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p) }`,
    ],
    psOptions,
  );
  assert.equal(decrypted.trim(), syntheticSecret);

  // 2. Sibling service start/status/stop using dpapi_env_var=CONTROL_PLANE_API_KEY
  await writeFile(scriptFile, `
import { writeFileSync } from 'node:fs';
const [outFile, expectedKey] = process.argv.slice(2);
writeFileSync(outFile, JSON.stringify({
  pid: process.pid,
  envMatched: process.env.CONTROL_PLANE_API_KEY === expectedKey,
}));
setInterval(() => {}, 1000);
`);

  await writeFile(configPath, JSON.stringify({
    services: [
      {
        name: 'svc-a',
        executable: process.execPath,
        arguments: [scriptFile, recordA, syntheticSecret],
        identity_arguments: [recordA],
        working_directory: dir,
        stdout: path.join(logsDir, 'a.out.log'),
        stderr: path.join(logsDir, 'a.err.log'),
        dpapi_token_file: dpapiFile,
        dpapi_env_var: 'CONTROL_PLANE_API_KEY',
      },
      {
        name: 'svc-b',
        executable: process.execPath,
        arguments: [scriptFile, recordB, 'none'],
        identity_arguments: [recordB],
        working_directory: dir,
        stdout: path.join(logsDir, 'b.out.log'),
        stderr: path.join(logsDir, 'b.err.log'),
      },
    ],
  }, null, 2));

  const startResA = await controller.startService(configPath, 'svc-a');
  running.add('svc-a');
  const startResB = await controller.startService(configPath, 'svc-b');
  running.add('svc-b');

  const statusBoth = await controller.listStatuses(configPath);
  const statusA = statusBoth.find(s => s.name === 'svc-a');
  const statusB = statusBoth.find(s => s.name === 'svc-b');
  assert.equal(statusA?.running, true, JSON.stringify({ startResA, startResB, statusBoth }));
  assert.equal(statusB?.running, true, JSON.stringify({ startResA, startResB, statusBoth }));

  const recA = JSON.parse(await readFile(recordA, 'utf8'));
  assert.equal(recA.envMatched, true);

  // Stop only svc-a -> svc-b must stay running untouched!
  const stopA = await controller.stopService(configPath, 'svc-a');
  running.delete('svc-a');
  assert.equal(stopA.stopped, true);
  assert.equal(stopA.was_running, true);

  const statusAfter = await controller.listStatuses(configPath);
  assert.equal(statusAfter.find(s => s.name === 'svc-a')?.running, false);
  assert.equal(statusAfter.find(s => s.name === 'svc-b')?.running, true);
});
