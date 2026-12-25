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

test('precompiled UnionServiceNative matches current process, IPv4/IPv6 listeners, kernel CreateTime, and guards', { skip: process.platform !== 'win32' }, async t => {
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
    $realProcs = @($all | Where-Object { $_.ProcessId -gt 4 })
    $missingTime = @($realProcs | Where-Object { $_.CreationDate -eq [DateTime]::MinValue }).Count
    $inaccessibleWithTime = @($realProcs | Where-Object { -not $_.ExecutablePath -and $_.CreationDate.Year -ge 2000 }).Count
    $badPortZero = $false
    try { [void][UnionServiceNative]::ListeningOwners(0) } catch [ArgumentOutOfRangeException] { $badPortZero = $true }
    $badPortHigh = $false
    try { [void][UnionServiceNative]::ListeningOwners(70000) } catch [ArgumentOutOfRangeException] { $badPortHigh = $true }
    $nullCmd = $false
    try { [void][UnionServiceNative]::ParseCommandLine([Management.Automation.Language.NullString]::Value) } catch [ArgumentNullException] { $nullCmd = $true }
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
      missingTime = $missingTime
      inaccessibleWithTime = $inaccessibleWithTime
      badPortZero = $badPortZero
      badPortHigh = $badPortHigh
      nullCmd = $nullCmd
      nativeAsm = [UnionServiceNative].Assembly.GetName().Name
      identityAsm = [UnionServiceIdentity].Assembly.GetName().Name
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
  assert.equal(data.missingTime, 0, 'all pid > 4 processes must retain kernel CreationDate');
  assert.ok(data.inaccessibleWithTime > 0, 'expected inaccessible system processes to still carry kernel CreationDate');
  assert.equal(data.badPortZero, true);
  assert.equal(data.badPortHigh, true);
  assert.equal(data.nullCmd, true);
  assert.equal(data.nativeAsm, 'UnionServiceNative');
  assert.equal(data.identityAsm, 'UnionServiceIdentity');
});

test('load-service-native loads MOTW-tagged DLL from memory without locking and falls back on tampered hash', { skip: process.platform !== 'win32' }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-native-motw-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'scripts'), { recursive: true });
  await mkdir(path.join(dir, 'dist'), { recursive: true });
  for (const name of ['load-service-native.ps1', 'ServiceIdentity.cs', 'ServiceNative.cs']) {
    await copyFile(path.join(root, 'scripts', name), path.join(dir, 'scripts', name));
  }
  for (const name of ['UnionServiceNative.dll', 'UnionServiceNative.sha256']) {
    await copyFile(path.join(root, 'dist', name), path.join(dir, 'dist', name));
  }
  const copiedDll = path.join(dir, 'dist', 'UnionServiceNative.dll');
  // Simulate Mark-of-the-Web (ZoneId=3) from browser-downloaded Portable ZIP extraction.
  await writeFile(`${copiedDll}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n');

  const tempLoader = path.join(dir, 'scripts', 'load-service-native.ps1');
  const motwProbe = `
    . ${psQuote(tempLoader)}
    Use-UnionServiceNative
    [IO.File]::Delete(${psQuote(copiedDll)})
    $me = [UnionServiceNative]::GetProcess($PID)
    [pscustomobject]@{
      pidMatch = ($me.ProcessId -eq $PID)
      asmName = [UnionServiceNative].Assembly.GetName().Name
      unlockedDeleted = (-not [IO.File]::Exists(${psQuote(copiedDll)}))
    } | ConvertTo-Json -Compress
  `;
  const motw = JSON.parse((await exec(ps, ['-NoProfile', '-NonInteractive', '-Command', motwProbe], psOptions)).stdout.trim());
  assert.equal(motw.pidMatch, true);
  assert.equal(motw.asmName, 'UnionServiceNative');
  assert.equal(motw.unlockedDeleted, true);

  // Tampered DLL + hash must safely fall back to Add-Type compilation from source.
  await writeFile(copiedDll, 'tampered-bytes');
  await writeFile(path.join(dir, 'dist', 'UnionServiceNative.sha256'), '0'.repeat(64) + ' ' + '0'.repeat(64));
  const fallbackProbe = `
    . ${psQuote(tempLoader)}
    Use-UnionServiceNative
    $me = [UnionServiceNative]::GetProcess($PID)
    [pscustomobject]@{
      pidMatch = ($me.ProcessId -eq $PID)
      asmName = [UnionServiceNative].Assembly.GetName().Name
    } | ConvertTo-Json -Compress
  `;
  const fallback = JSON.parse((await exec(ps, ['-NoProfile', '-NonInteractive', '-Command', fallbackProbe], psOptions)).stdout.trim());
  assert.equal(fallback.pidMatch, true);
  assert.notEqual(fallback.asmName, 'UnionServiceNative');
});
