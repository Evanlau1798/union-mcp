import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { openSync, closeSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, writeFile, link, symlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:net';
import { test } from 'node:test';

const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const starter = path.join(root, 'scripts', 'start-services.ps1');
const psOptions = { windowsHide: true, env: { ...process.env, PSModulePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules' } };
const absolute = value => path.resolve(value);
const psQuote = value => "'" + value.replaceAll("'", "''") + "'";
async function removeInstalledTask(taskName, created, configFile) {
  if (!created) return;
  const args = '-NoProfile -WindowStyle Hidden -File "' + starter + '" -ConfigPath "' + configFile + '"';
  await exec(powershell, ['-NoProfile', '-Command', `$t=Get-ScheduledTask -TaskName ${psQuote(taskName)} -TaskPath '\\' -ErrorAction SilentlyContinue; if ($t -and $t.TaskPath -eq '\\' -and $t.Description -eq 'Union MCP: current-user services and private tunnels.' -and $t.Actions.Count -eq 1 -and $t.Actions[0].Execute -eq ${psQuote(powershell)} -and $t.Actions[0].Arguments -ceq ${psQuote(args)} -and $t.Actions[0].WorkingDirectory -eq ${psQuote(path.dirname(starter))}) { Unregister-ScheduledTask -TaskName ${psQuote(taskName)} -TaskPath '\\' -Confirm:$false };exit 0`], psOptions);
}

async function waitFor(read, predicate, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let value;
  do {
    value = await read();
    if (predicate(value)) return value;
    await delay(100);
  } while (Date.now() < deadline);
  return value;
}

test('Windows autostart adopts existing services and serializes concurrent starts', { skip: process.platform !== 'win32', timeout: 120000 }, async t => {
  await mkdir(path.join(root, '.artifacts'), { recursive: true });
  const folder = await mkdtemp(path.join(root, '.artifacts', 'autostart-test-'));
  const work = path.join(folder, 'space 中文 & (fixture)');
  await mkdir(work);
  const fixture = path.join(work, 'service.mjs');
  const records = path.join(folder, 'started.jsonl');
  const secretFile = path.join(folder, 'token.dpapi');
  const configFile = path.join(folder, 'config.json');
  const tricky = ['space 中文 & (value)', 'quote"inside', 'trailing\\', '', 'slash\\"quote'];
  const knownPids = new Set();
  await writeFile(fixture, `import {appendFileSync} from 'node:fs';import {createServer} from 'node:net';
const [name,records,...args]=process.argv.slice(2);
appendFileSync(records,JSON.stringify({name,pid:process.pid,args,tokenMatched:process.env.TUNNEL_TOKEN==='SYNTHETIC-ONLY-AUTOSTART-TOKEN'})+'\\n');
if(args.includes('--listen'))createServer().listen(Number(args[args.indexOf('--listen')+1]),'127.0.0.1');
setInterval(()=>{},1000);
`);
  const rows = async () => {
    try { return (await readFile(records, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  };
  let runId = 0;
  const run = async (entry = starter, extra = []) => {
    const stdoutFile = path.join(folder, 'run-' + (++runId) + '.stdout');
    const stderrFile = path.join(folder, 'run-' + runId + '.stderr');
    const stdout = openSync(stdoutFile, 'wx'), stderr = openSync(stderrFile, 'wx');
    let code;
    try {
      // Console hosts can retain pipe handles after PowerShell exits; wait for the root process.
      const child = spawn(powershell, ['-NoProfile', '-File', entry, '-ConfigPath', configFile, ...extra], { ...psOptions, stdio: ['ignore', stdout, stderr] });
      code = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { child.kill(); reject(new Error('Startup root process timed out')); }, 30000);
        child.once('error', error => { clearTimeout(timer); reject(error); });
        child.once('exit', result => { clearTimeout(timer); resolve(result); });
      });
    } finally { closeSync(stdout); closeSync(stderr); }
    const result = { stdout: await readFile(stdoutFile, 'utf8'), stderr: await readFile(stderrFile, 'utf8') };
    if (code !== 0) throw Object.assign(new Error('Startup failed'), result, { code });
    return result;
  };
  const stop = async pid => {
    const loader = path.join(root, 'scripts', 'load-service-native.ps1');
    await exec(powershell, ['-NoProfile', '-Command', `. ${psQuote(loader)}; Use-UnionServiceNative; $p=[UnionServiceNative]::GetProcess(${pid}); if ($p -and $p.CommandLine -and $p.CommandLine.Contains(${psQuote(fixture)})) { Stop-Process -Id ${pid} -Force }`], psOptions);
  };
  t.after(async () => {
    for (const row of await rows()) knownPids.add(row.pid);
    for (const pid of knownPids) await stop(pid);
  });
  await exec(powershell, ['-NoProfile', '-Command', `$s=ConvertTo-SecureString -String 'SYNTHETIC-ONLY-AUTOSTART-TOKEN' -AsPlainText -Force; try { [IO.File]::WriteAllText(${psQuote(secretFile)},(ConvertFrom-SecureString $s)) } finally { $s.Dispose() }`], psOptions);
  const executableSha256 = createHash('sha256').update(await readFile(process.execPath)).digest('hex');
  const services = ['http-fixture', 'tunnel-fixture'].map(name => ({
    name, executable: absolute(process.execPath), executable_sha256: executableSha256, arguments: [fixture, name, records, ...tricky],
    identity_arguments: [fixture, name], working_directory: work,
    stdout: path.join(folder, name + '.stdout'), stderr: path.join(folder, name + '.stderr'),
    ...(name === 'tunnel-fixture' ? { dpapi_token_file: secretFile } : {}),
  }));
  await writeFile(configFile, JSON.stringify({ services }));
  const cold = await run();
  const initial = await waitFor(rows, value => value.length === 2, 3000);
  assert.equal(initial.length, 2, 'startup must launch each configured service once');
  initial.forEach(row => { knownPids.add(row.pid); assert.deepEqual(row.args, tricky); });
  assert.equal(initial.find(row => row.name === 'tunnel-fixture').tokenMatched, true);
  assert.ok(!cold.stdout.includes('SYNTHETIC-ONLY-AUTOSTART-TOKEN'));
  assert.ok(!cold.stderr.includes('SYNTHETIC-ONLY-AUTOSTART-TOKEN'));
  const managed = await run(path.join(root, 'scripts', 'manage-service.ps1'), ['-Mode','Start','-ServiceName','http-fixture']);
  const adopted = JSON.parse(managed.stdout).result.services;
  assert.deepEqual(adopted, [{name:'http-fixture',status:'already_running',process_id:initial.find(row=>row.name==='http-fixture').pid}]);
  const parallel = await Promise.all([run(), run(), run()]);
  assert.equal((await rows()).length, 2, 'parallel retries must retain the original PIDs');
  assert.ok(parallel.every(result => !result.stdout.includes('SYNTHETIC-ONLY-AUTOSTART-TOKEN')));
  await stop(initial[0].pid);
  await run();
  const restarted = await waitFor(rows, value => value.length === 3, 3000);
  assert.equal(restarted.length, 3, 'only the stopped component should restart');
  assert.equal(restarted[2].name, initial[0].name);
  assert.notEqual(restarted[2].pid, initial[0].pid);
  knownPids.add(restarted[2].pid);

  await t.test('changed incidental arguments still match the same service identity', async () => {
    services[0].arguments.push('incidental-new-argument');
    await writeFile(configFile, JSON.stringify({ services }));
    await run();
    assert.equal((await rows()).length, 3);
  });
  await t.test('duplicate existing identity fails closed without starting or stopping anything', async () => {
    const twin = spawn(process.execPath, services[0].arguments, { windowsHide: true, stdio: 'ignore' });
    knownPids.add(twin.pid);
    try {
      await waitFor(rows, value => value.length === 4);
      await assert.rejects(run(), error => error.stderr.includes('Multiple processes'));
      assert.equal((await rows()).length, 4);
    } finally { await stop(twin.pid); }
  });
  await t.test('invalid later entry is rejected before any earlier entry starts', async () => {
    const invalid = { ...services[0], name: 'never-start', arguments: [fixture, 'never-start', records], identity_arguments: [fixture, 'never-start'] };
    await writeFile(configFile, JSON.stringify({ services: [invalid, { ...services[1], executable: 'relative.exe' }] }));
    await assert.rejects(run(), error => error.stderr.includes('local drive paths'));
    assert.equal((await rows()).length, 4);
  });
  await t.test('UNC executables are rejected before any service starts', async () => {
    const invalid = { ...services[0], name: 'remote-executable', executable: '\\\\attacker.example\\share\\payload.exe', arguments: [fixture, 'remote-executable', records], identity_arguments: [fixture, 'remote-executable'] };
    await writeFile(configFile, JSON.stringify({ services: [services[0], invalid] }));
    await assert.rejects(run(), error => error.stderr.includes('local drive paths'));
    assert.equal((await rows()).length, 4);
  });
  await t.test('digest mismatches are rejected before any service starts', async () => {
    const invalid = { ...services[0], name: 'digest-mismatch', executable_sha256: '0'.repeat(64), arguments: [fixture, 'digest-mismatch', records], identity_arguments: [fixture, 'digest-mismatch'] };
    await writeFile(configFile, JSON.stringify({ services: [services[0], invalid] }));
    await assert.rejects(run(), error => error.stderr.includes('approved SHA-256'));
    assert.equal((await rows()).length, 4);
  });
  await t.test('missing protected credential never launches the service or leaks its content', async () => {
    const invalid = { ...services[1], name: 'secret-failure', arguments: [fixture, 'secret-failure', records], identity_arguments: [fixture, 'secret-failure'], dpapi_token_file: path.join(folder, 'missing.dpapi') };
    await writeFile(configFile, JSON.stringify({ services: [invalid] }));
    await assert.rejects(run(), error => !error.stderr.includes('SYNTHETIC-ONLY-AUTOSTART-TOKEN'));
    assert.equal((await rows()).length, 4);
  });
  await t.test('occupied readiness ports fail closed and unrelated listeners remain running', async () => {
    const server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const port = server.address().port;
      const contender = { ...services[0], name: 'port-contender', arguments: [fixture, 'port-contender', records], identity_arguments: [fixture, 'port-contender'], ready_port: port };
      await writeFile(configFile, JSON.stringify({ services: [contender] }));
      await assert.rejects(run(), error => error.stderr.includes('Port is already occupied'));
      assert.equal((await rows()).length, 4);
      assert.equal(server.listening, true);
      await writeFile(configFile, JSON.stringify({ services: [{ ...services[0], ready_port: port }] }));
      await assert.rejects(run(), error => error.stderr.includes('belongs to another service'));
      assert.equal((await rows()).length, 4);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
  await t.test('log destinations cannot overwrite config, protected tokens or other logs', async () => {
    const tokenBytes = await readFile(secretFile);
    for (const target of [configFile, secretFile, services[0].stdout]) {
      const candidate = { ...services[0], name: 'log-overlap', arguments: [fixture, 'log-overlap', records], identity_arguments: [fixture, 'log-overlap'], stdout: target };
      const configured = target === services[0].stdout ? [services[0], candidate] : [candidate, services[1]];
      const original = JSON.stringify({ services: configured });
      await writeFile(configFile, original);
      try {
        await assert.rejects(run(), error => error.stderr.includes('Log path overlaps'));
        assert.equal(await readFile(configFile, 'utf8'), original);
        assert.deepEqual(await readFile(secretFile), tokenBytes);
      } finally {
        await writeFile(secretFile, tokenBytes);
        await writeFile(configFile, original);
        for (const row of (await rows()).filter(row => row.name === 'log-overlap')) await stop(row.pid);
      }
    }
  });
  await t.test('log filesystem aliases cannot overwrite protected input files', async () => {
    const hardAlias = path.join(folder, 'config-hardlink.log');
    const junction = path.join(folder, 'log-junction');
    await link(configFile, hardAlias);
    await symlink(folder, junction, 'junction');
    for (const output of [hardAlias, path.join(junction, 'config.json'), configFile + ':autostart-test-stream']) {
      const candidate = { ...services[0], name: 'alias-overlap', arguments: [fixture, 'alias-overlap', records], identity_arguments: [fixture, 'alias-overlap'], stdout: output };
      const original = JSON.stringify({ services: [candidate] });
      await writeFile(configFile, original);
      const count = (await rows()).length;
      try {
        await assert.rejects(run());
        assert.equal((await rows()).length, count, 'filesystem aliases must be rejected before launching a child');
        assert.equal(await readFile(configFile, 'utf8'), original);
      } finally {
        await writeFile(configFile, original);
        for (const row of (await rows()).filter(row => row.name === 'alias-overlap')) await stop(row.pid);
      }
    }
  });
  await t.test('service identities must not match another configured service argv', async () => {
    const marker = '--overlap-' + path.basename(folder);
    const first = { ...services[0], name: 'overlap-a', arguments: [fixture, 'overlap-a', records, marker], identity_arguments: [fixture, 'overlap-a'], stdout: path.join(folder, 'overlap-a.stdout'), stderr: path.join(folder, 'overlap-a.stderr') };
    const other = { ...first, name: 'overlap-b', arguments: [fixture, 'overlap-b', records, marker], identity_arguments: [marker], stdout: path.join(folder, 'overlap-b.stdout'), stderr: path.join(folder, 'overlap-b.stderr') };
    const count = (await rows()).length;
    await writeFile(configFile, JSON.stringify({ services: [first, other] }));
    try {
      await assert.rejects(run(), error => error.stderr.includes('Service identities overlap'));
      assert.equal((await rows()).length, count);
    } finally { for (const row of (await rows()).filter(row => row.name.startsWith('overlap-'))) await stop(row.pid); }
  });
  await t.test('a matching process with an untrusted owner is refused instead of adopted', async () => {
    const wrapper = path.join(folder, 'foreign-owner.ps1');
    await writeFile(wrapper, `\ufeffparam([string]$ConfigPath)\nAdd-Type -TypeDefinition 'public static class UnionServiceIdentity {public static string Owner(int pid, System.DateTime creation) {return "S-1-5-18";}}'\n& ${psQuote(starter)} -ConfigPath $ConfigPath\nexit $LASTEXITCODE\n`);
    await writeFile(configFile, JSON.stringify({ services: [services[1]] }));
    await assert.rejects(run(wrapper), error => error.stderr.includes('owner does not match'));
  });
  await t.test('a service child can own its readiness listener', async () => {
    const reserve = createServer(); await new Promise(resolve => reserve.listen(0, '127.0.0.1', resolve));
    const port = reserve.address().port; await new Promise(resolve => reserve.close(resolve));
    const wrapper = path.join(folder, 'listener-wrapper.ps1');
    await writeFile(wrapper, `\ufeff& ${psQuote(process.execPath)} ${psQuote(fixture)} listener ${psQuote(records)} --listen ${port}\nexit $LASTEXITCODE\n`);
    const service = { ...services[0], name: 'listener', executable: powershell,
      executable_sha256: createHash('sha256').update(await readFile(powershell)).digest('hex'),
      arguments: ['-NoProfile', '-File', wrapper], identity_arguments: ['-File', wrapper],
      ready_port: port, stdout: path.join(folder, 'listener.stdout'), stderr: path.join(folder, 'listener.stderr') };
    await writeFile(configFile, JSON.stringify({ services: [service] }));
    const started = JSON.parse((await run()).stdout).services[0];
    const child = (await rows()).find(row => row.name === 'listener');
    assert.notEqual(started.process_id, child.pid);
    assert.equal(JSON.parse((await run()).stdout).services[0].process_id, started.process_id);
    await stop(child.pid);
  });
});

test('Windows logon registration uses absolute paths, the current user and IgnoreNew', { skip: process.platform !== 'win32', timeout: 60000 }, async t => {
  await mkdir(path.join(root, '.artifacts'), { recursive: true });
  const folder = await mkdtemp(path.join(root, '.artifacts', 'autostart-registration-'));
  const configFile = path.join(folder, 'config.json');
  const taskName = 'Union MCP verification-' + path.basename(folder);
  let created = false;
  await writeFile(configFile, JSON.stringify({ services: [] }));
  const command = `$t=Get-ScheduledTask -TaskName ${psQuote(taskName)} -ErrorAction SilentlyContinue; [pscustomobject]@{exists=($null -ne $t);name=$t.TaskName;user=$t.Principal.UserId;logon=[string]$t.Principal.LogonType;multiple=[string]$t.Settings.MultipleInstances;enabled=$t.Settings.Enabled;limit=$t.Settings.ExecutionTimeLimit;action=@($t.Actions | Select-Object Execute,Arguments,WorkingDirectory);trigger=@($t.Triggers | Select-Object UserId,Enabled,@{n='kind';e={$_.CimClass.CimClassName}})} | ConvertTo-Json -Depth 4 -Compress`;
  t.after(() => removeInstalledTask(taskName, created, configFile));
  const args = ['-NoProfile', '-File', path.join(root, 'scripts', 'install-autostart.ps1'), '-ConfigPath', configFile, '-TaskName', taskName];
  assert.equal(JSON.parse((await exec(powershell, ['-NoProfile', '-Command', command], psOptions)).stdout).exists, false);
  await exec(powershell, args, psOptions); created = true;
  const snapshot = JSON.parse((await exec(powershell, ['-NoProfile', '-Command', command], psOptions)).stdout);
  assert.equal(snapshot.exists, true, 'installation must create a native logon task');
  assert.equal(snapshot.multiple, 'IgnoreNew');
  assert.equal(snapshot.logon, 'Interactive');
  assert.equal(snapshot.enabled, true);
  assert.equal(snapshot.limit, 'PT0S');
  assert.equal(snapshot.action.length, 1);
  assert.equal(snapshot.action[0].Execute, powershell);
  assert.ok(snapshot.action[0].Arguments.includes('"' + starter + '"'));
  assert.ok(snapshot.action[0].Arguments.includes('"' + configFile + '"'));
  assert.ok(snapshot.action[0].Arguments.includes('-WindowStyle Hidden'));
  assert.equal(snapshot.trigger.length, 1);
  assert.equal(snapshot.trigger[0].kind, 'MSFT_TaskLogonTrigger');
  assert.equal(snapshot.trigger[0].Enabled, true);
  await exec(powershell, args, psOptions);
  assert.equal(JSON.parse((await exec(powershell, ['-NoProfile', '-Command', command], psOptions)).stdout).name, taskName);
  const exported = path.join(folder, 'baseline.xml');
  await exec(powershell, ['-NoProfile', '-Command', `[IO.File]::WriteAllText(${psQuote(exported)},(Export-ScheduledTask -TaskName ${psQuote(taskName)}))`], psOptions);
  for (const [name, change] of [
    ['settings', `$t=Get-ScheduledTask -TaskName ${psQuote(taskName)};$t.Settings.MultipleInstances=0;Set-ScheduledTask -InputObject $t | Out-Null`],
    ['volatile boot policy', `$x=[xml](Export-ScheduledTask -TaskName ${psQuote(taskName)});$x.Task.SetAttribute('version','1.4');$v=$x.CreateElement('Volatile',$x.DocumentElement.NamespaceURI);$v.InnerText='true';$x.Task.Settings.AppendChild($v)|Out-Null;Register-ScheduledTask -TaskName ${psQuote(taskName)} -Xml $x.OuterXml -Force|Out-Null;if(-not (Get-ScheduledTask -TaskName ${psQuote(taskName)}).Settings.Volatile){throw 'Volatile test precondition was not established'}`],
    ['working directory', `$t=Get-ScheduledTask -TaskName ${psQuote(taskName)};$t.Actions[0].WorkingDirectory='C:\\Windows'; Set-ScheduledTask -InputObject $t | Out-Null`],
    ['triggers', `$tr=New-ScheduledTaskTrigger -Daily -At (Get-Date).AddDays(3);Set-ScheduledTask -TaskName ${psQuote(taskName)} -Trigger $tr | Out-Null`],
  ]) await t.test('refuse changes to an existing task ' + name, async () => {
    await exec(powershell, ['-NoProfile', '-Command', change], psOptions);
    try { await assert.rejects(exec(powershell, args, psOptions), error => error.stderr.includes('Refusing to overwrite')); }
    finally { await exec(powershell, ['-NoProfile', '-Command', `Register-ScheduledTask -TaskName ${psQuote(taskName)} -Xml ([IO.File]::ReadAllText(${psQuote(exported)})) -Force | Out-Null`], psOptions); }
  });
});

test('cleanup never removes a foreign task with a matching description', { skip: process.platform !== 'win32' }, async () => {
  const taskName = 'Union MCP cleanup-' + Date.now();
  const make = `$a=New-ScheduledTaskAction -Execute 'C:\\Windows\\System32\\cmd.exe' -Argument '/c exit 0';$p=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value) -LogonType Interactive;Register-ScheduledTask -TaskName ${psQuote(taskName)} -Action $a -Principal $p -Description 'Union MCP: current-user services and private tunnels.' | Out-Null`;
  await exec(powershell, ['-NoProfile', '-Command', make], psOptions);
  try {
    for (const created of [false, true]) await removeInstalledTask(taskName, created, 'C:\\union-mcp-fixture\\.artifacts\\not-this-task.json');
    const result = await exec(powershell, ['-NoProfile', '-Command', `[bool](Get-ScheduledTask -TaskName ${psQuote(taskName)} -ErrorAction SilentlyContinue)`], psOptions);
    assert.equal(result.stdout.trim(), 'True');
  } finally { await exec(powershell, ['-NoProfile', '-Command', `$t=Get-ScheduledTask -TaskName ${psQuote(taskName)} -ErrorAction SilentlyContinue;if($t -and $t.Actions[0].Execute -eq 'C:\\Windows\\System32\\cmd.exe'){Unregister-ScheduledTask -TaskName ${psQuote(taskName)} -Confirm:$false};exit 0`], psOptions); }
});
