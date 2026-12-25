import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const loader = path.join(root, 'scripts', 'load-service-native.ps1');
const psQuote = value => "'" + value.replaceAll("'", "''") + "'";
const psOptions = { windowsHide: true, timeout: 30000 };

test('precompiled UnionServiceNative matches current process, IPv4/IPv6 listeners, parents, and identity', { skip: process.platform !== 'win32' }, async t => {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const server6 = createServer();
  await new Promise(resolve => server6.listen(0, '::1', resolve));
  t.after(() => new Promise(resolve => server6.close(resolve)));
  const port6 = server6.address().port;

  const probe = `
    . ${psQuote(loader)}
    Use-UnionServiceIdentity
    Use-UnionServiceNative
    $me = [UnionServiceNative]::GetProcess($PID)
    $all = [UnionServiceNative]::ListProcesses()
    $parents = [UnionServiceNative]::ProcessParents()
    $owners = @([UnionServiceNative]::ListeningOwners(${port}))
    $owners6 = @([UnionServiceNative]::ListeningOwners(${port6}))
    $ownerSid = [UnionServiceIdentity]::Owner($me.ProcessId, $me.CreationDate)
    $parsed = [UnionServiceNative]::ParseCommandLine('"a b" c')
    $fid = [UnionServiceNative]::FileIdentity(${psQuote(loader)})
    $missing = [UnionServiceNative]::GetProcess(99999999)
    [pscustomobject]@{
      pid = $me.ProcessId
      hasExe = [bool]$me.ExecutablePath
      hasCmd = [bool]$me.CommandLine
      inList = (@($all | Where-Object ProcessId -eq $PID).Count -eq 1)
      hasParent = $parents.ContainsKey($PID)
      owners = $owners
      owners6 = $owners6
      sidMatches = ($ownerSid -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value)
      parsed = $parsed
      hasFid = ($fid -match '^[0-9A-F]{8}:[0-9A-F]{16}$')
      missingNull = ($null -eq $missing)
      dllLoaded = ([UnionServiceNative].Assembly.Location -like '*\\dist\\UnionServiceNative.dll')
    } | ConvertTo-Json -Compress
  `;
  const { stdout } = await exec(ps, ['-NoProfile', '-NonInteractive', '-Command', probe], psOptions);
  const data = JSON.parse(stdout.trim());
  assert.equal(data.hasExe, true);
  assert.equal(data.hasCmd, true);
  assert.equal(data.inList, true);
  assert.equal(data.hasParent, true);
  assert.deepEqual(data.owners, [process.pid]);
  assert.deepEqual(data.owners6, [process.pid]);
  assert.equal(data.sidMatches, true);
  assert.deepEqual(data.parsed, ['a b', 'c']);
  assert.equal(data.hasFid, true);
  assert.equal(data.missingNull, true);
  assert.equal(data.dllLoaded, true);
});

test('load-service-native falls back to Add-Type when precompiled DLL hash mismatches', { skip: process.platform !== 'win32' }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-native-fallback-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'scripts'), { recursive: true });
  await mkdir(path.join(dir, 'dist'), { recursive: true });
  for (const name of ['load-service-native.ps1', 'ServiceIdentity.cs', 'ServiceNative.cs']) {
    await copyFile(path.join(root, 'scripts', name), path.join(dir, 'scripts', name));
  }
  await writeFile(path.join(dir, 'dist', 'UnionServiceNative.dll'), 'tampered-bytes');
  await writeFile(path.join(dir, 'dist', 'UnionServiceNative.sha256'), '0'.repeat(64) + ' ' + '0'.repeat(64));

  const tempLoader = path.join(dir, 'scripts', 'load-service-native.ps1');
  const probe = `
    . ${psQuote(tempLoader)}
    Use-UnionServiceNative
    $me = [UnionServiceNative]::GetProcess($PID)
    [pscustomobject]@{
      pidMatch = ($me.ProcessId -eq $PID)
      fromTampered = ([UnionServiceNative].Assembly.Location -like '*UnionServiceNative.dll')
    } | ConvertTo-Json -Compress
  `;
  const { stdout } = await exec(ps, ['-NoProfile', '-NonInteractive', '-Command', probe], psOptions);
  const data = JSON.parse(stdout.trim());
  assert.equal(data.pidMatch, true);
  assert.equal(data.fromTampered, false);
});
