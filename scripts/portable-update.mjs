import { requireIdleWork } from './maintenance-guard.mjs';
import {launcherEdit,registerProtocol,installShortcuts} from './bootstrap.mjs';
import {replaceTunnelBinding,tunnelCommand} from '../dist/tunnel-command.js';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {readFile,writeFile,rename,open,unlink,mkdir,readdir,link} from 'node:fs/promises';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {randomBytes} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {latestPublishedRelease} from '../dist/github-release.js';
import {installedBuild} from '../dist/updates.js';
import {parseProfile} from './profile.mjs';
import {verify} from './update-dashboard.mjs';
import {downloadBundle} from './windows-bundle.mjs';

const local=fileURLToPath(new URL('../',import.meta.url));
const same=(a,b)=>path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
const script=name=>path.join(local,'scripts',name);
const invalid=()=>{throw Error('Invalid managed registration');};
const bytes=value=>Buffer.from(JSON.stringify(value,null,2)+'\n');
const node=dir=>path.join(dir,'node.exe');
const entry=(dir,dash=false)=>path.join(dir,'dist',dash?'dashboard.js':'server.js');
const args=(app,profile,dash=false)=>[path.join(app,'scripts/profile.mjs'),profile,entry(app,dash)];
const optional=async file=>existsSync(file)?readFile(file):null;
const matches=(current,before)=>current===null?before===null:before!==null && current.equals(before);

export function rewriteTunnel(text,profile,app){
  const next=tunnelCommand([node(app),...args(app,profile)]);
  return replaceTunnelBinding(text,profile,next)??invalid();
}

export async function replaceChecked(file,before,after){
  const temporary=file+'.update-'+randomBytes(10).toString('hex');
  if(after)await writeFile(temporary,after,{flag:'wx',flush:true});
  try {
    if(!matches(await optional(file),before))throw Error('External change detected');
    if(!after)await unlink(file);
    else if(!before)await link(temporary,file);
    else await rename(temporary,file);
  } finally {if(existsSync(temporary))await unlink(temporary);}
}

export async function migrationRoot(config,plain){
  const startup=JSON.parse(await readFile(await plain(config.startup_config,true,true),'utf8'));
  const rows=startup.services.filter(s=>s.name==='union-dashboard');
  if(rows.length!==1)invalid();
  const ids=rows[0].identity_arguments;
  const file=await plain(ids[0]==='-File'?ids[1]:ids[0],true,true);
  const {entry:dashboard}=parseProfile(await readFile(file,'utf8'));
  const base=path.dirname(path.dirname(dashboard));
  if(!same(entry(base,true),dashboard))invalid();
  return base;
}

export function healthReason(active,services){
  for(const {service} of active){
    const row=services.find(s=>s.name===service);
    if(!row||row.ambiguous)return 'service_identity';
    if(!row.running)return service.startsWith('openai')?'tunnel_failed':'startup_failed';
  }
  return 'health_failed';
}

export async function waitHealthy(probe,attempts=6,interval=800){
  let stable=0,last;
  for(let i=0;i<attempts;i++){
    await delay(interval);
    try {await probe();if(++stable===2)return;}
    catch(error){stable=0;last=error;}
  }
  throw last??Error('Readiness unstable');
}

async function registrations(config,configFile,app,plain,previous){
  const data=path.dirname(configFile);
  const files=new Map(),services=new Map(),targets=new Map();
  const change=async(file,fn)=>{
    if(files.has(file))return;
    await plain(file,true,true);
    const before=await readFile(file);
    files.set(file,{file,before,after:Buffer.from(fn(before.toString('utf8')))});
  };
  const sourceFiles=[config.startup_config,path.join(data,'dashboard/managed-services.json')];
  for(const file of new Set(sourceFiles.filter(existsSync))){
    await change(file,text=>{
      const doc=JSON.parse(text);
      const names=new Set();
      for(const service of doc.services){
        if(names.has(service.name))invalid();
        names.add(service.name);
        const previous=services.get(service.name);
        if(previous && (previous.executable!==service.executable || JSON.stringify(previous.arguments)!==JSON.stringify(service.arguments)))invalid();
        services.set(service.name,service);
      }
      return text;
    });
  }
  const dash=services.get('union-dashboard');
  if(!dash || !Number.isInteger(dash.ready_port))invalid();
  for(const target of config.targets){
    if(targets.has(target.service)||!services.has(target.service))invalid();
    targets.set(target.service,target);
  }
  const channels=path.join(data,'channels');
  if(existsSync(channels)){
    await plain(channels);
    for(const dir of await readdir(channels,{withFileTypes:true})){
      if(!dir.isDirectory() || !/^[a-z0-9_-]+$/i.test(dir.name))continue;
      const base=path.join(channels,dir.name);
      for(const [prefix,name] of [['union-http-','http'],['openai-tunnel-','stdio']]){
        const service=prefix+dir.name;
        if(services.has(service))targets.set(service,{service,launcher:path.join(base,'start-'+name+'.ps1'),state_directory:path.join(base,'state')});
      }
    }
  }
  const replacements=new Map();
  for(const target of [...targets.values(),{service:dash.name,launcher:dash.identity_arguments[0]==='-File'?dash.identity_arguments[1]:dash.identity_arguments[0]}]){
    const service=services.get(target.service),next=structuredClone(service),profile=target.launcher;
    const isDash=service===dash;
    if(!isDash)await plain(target.state_directory);
    await change(profile,text=>{
      const current=parseProfile(text);
      if(!same(current.entry,entry(previous,isDash)))invalid();
      const quote=value=>"'"+value.replaceAll("'","''")+"'";
      const db=!isDash && !current.env.UNION_MCP_DASHBOARD_DB
        ? '$env:UNION_MCP_DASHBOARD_DB = '+quote(path.join(data,'dashboard/telemetry.sqlite'))+'\r\n':'';
      return text.replace(/^& .*$/m,()=>db+'& '+quote(node(app))+' '+quote(entry(app,isDash)));
    });
    if(service.arguments.includes(profile)){
      if(!service.identity_arguments.includes(profile))invalid();
      next.executable=node(app);
      next.arguments=args(app,profile,isDash);
      next.identity_arguments=next.arguments.slice(1);
      next.working_directory=app;
      delete next.executable_sha256;
    } else {
      const index=service.arguments.indexOf('--config');
      if(isDash || index<0)invalid();
      await change(service.arguments[index+1],text=>rewriteTunnel(text,profile,app));
    }
    replacements.set(service.name,next);
  }
  const tray=services.get('union-tray');
  if(tray){
    const next=structuredClone(tray);
    const i=next.arguments.indexOf('--scripts-dir');
    if(i<0)invalid();
    next.arguments[i+1]=path.join(app,'scripts');
    next.executable=path.join(app,'dist/union-tray.exe');
    next.working_directory=app;
    replacements.set(tray.name,next);
  }
  for(const file of sourceFiles){
    const edit=files.get(file);
    if(!edit)continue;
    const doc=JSON.parse(edit.before);
    doc.services=doc.services.map(service=>replacements.get(service.name)??service);
    edit.after=bytes(doc);
  }
  return {files,services:[...services.values()],targets:[...targets.values()],replacements,dash};
}

export async function portableUpdate({configFile,configuration:config,expectedReleaseCommit,migrate=false,maintenance,plain,smoke,powershell,progress,prepare,idle,drain}){
  const data=path.dirname(configFile);
  const root=await plain(config.portable_root??path.join(data,'updates/portable'));
  const startup=await plain(config.startup_config,true,true);
  const lockPath=startup+'.update.lock';
  const lock=await open(lockPath,'wx',0o600);
  const parent=process.ppid;
  try {
    requireIdleWork(data,!!maintenance);
    progress('release');
    const release=maintenance?.release??await latestPublishedRelease();
    if(!migrate && release.commit!==expectedReleaseCommit)throw Error('Release changed');
    const previous=migrate?await migrationRoot(config,plain):maintenance?.previous??local;
    const stamp=path.join(previous,'dist/build-info.json');
    const build=installedBuild(pathToFileURL(stamp));
    // Only the verified repair bundle may replace a missing stamp. Never use
    // this fallback for a conflicting or malformed stamp, or for an upgrade.
    if(maintenance?.action==='repair'&&!existsSync(stamp)){
      const pkg=JSON.parse(await readFile(await plain(path.join(previous,'package.json'),true,true),'utf8'));
      if(pkg.name==='union-mcp'&&'v'+pkg.version===release.tag)build.commit=release.commit;
    }
    if(!build.commit || !/^v\d+\.\d+\.\d+$/.test(release.tag))throw Error('Installed revision invalid');
    if(maintenance?.action==='repair' && build.commit!==release.commit)throw Error('Release changed');
    if(build.commit!==release.commit){
      const url='https://api.github.com/repos/Evanlau1798/union-mcp/compare/'+build.commit+'...'+release.commit+'?per_page=1&page=2';
      const check=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(10000)});
      if(!check.ok || (await check.json()).status!=='ahead')throw Error('Release changed');
    }
    const versions=await plain(path.join(root,'versions'));
    await mkdir(versions,{recursive:true});
    const dir=path.join(versions,randomBytes(20).toString('hex'));
    await mkdir(dir);
    prepare(dir);
    const native=(mode,file,extra=[])=>powershell(script('update-services.ps1'),['-Mode',mode,'-ConfigPath',file,'-UpdaterPid',String(process.pid),...extra]);
    await native('Private',configFile,['-DirectoryPath',dir]);
    progress('prepare');
    const app=maintenance?await maintenance.extract(dir):await downloadBundle(release,dir);
    await smoke(node(app),entry(app),path.join(dir,'smoke'));
    progress('preflight');
    const {files,services,targets,replacements,dash}=await registrations(config,configFile,app,plain,previous);
    const oldFile=path.join(dir,'previous.json'),newFile=path.join(dir,'next.json');
    await writeFile(oldFile,bytes({services}));
    await writeFile(newFile,bytes({services:services.map(s=>replacements.get(s.name)??s)}));
    const status=async file=>(await powershell(script('manage-service.ps1'),['-Mode','Status','-ConfigPath',file])).services;
    const current=await status(oldFile);
    const dashboard=current.find(s=>s.name===dash.name);
    if(current.some(s=>s.ambiguous)||!dashboard||(!dashboard.pid&&!maintenance))invalid();
    if(dashboard.pid)await verify(dash,entry(previous,true));
    const active=targets.filter(t=>current.find(s=>s.name===t.service)?.running);
    const names=active.map(t=>t.service);
    if(current.find(s=>s.name==='union-tray')?.running)names.push('union-tray');
    if(dashboard.pid)names.push(dash.name);
    const probe=async(file,exe,base,mode)=>{
      if(!active.length)return;
      const probeFile=file+'.'+mode;
      const checked=mode==='Snapshot'?active:active.filter(t=>t.health_url_file || services.find(s=>s.name===t.service)?.ready_port);
      if(!existsSync(probeFile))await writeFile(probeFile,bytes({startup_config:file,node_executable:exe,targets:checked}),{flag:'wx'});
      await native(mode,probeFile,['-ExpectedEntry',entry(base)]);
    };
    await probe(oldFile,config.node_executable,previous,'Snapshot');
    const next={...config,portable_root:root,targets:config.targets,node_executable:node(app)};
    files.set(configFile,{file:configFile,before:await readFile(configFile),after:bytes(next)});
    if(JSON.stringify(JSON.parse(files.get(configFile).before))!==JSON.stringify(config))invalid();
    const launcher=await launcherEdit({root,app,plain});
    files.set(launcher.file,launcher);
    const pointer=await plain(path.join(root,'current.txt'));
    files.set(pointer,{file:pointer,before:await optional(pointer),after:Buffer.from(path.basename(dir))});
    config.targets=targets;
    progress('drain');
    await idle();await drain();await idle();
    const edits=[...files.values()];
    for(const [i,edit] of edits.entries()){
      if(!matches(await optional(edit.file),edit.before))invalid();
      if(edit.before)await writeFile(path.join(dir,i+'.before'),edit.before,{flag:'wx'});
    }
    await writeFile(path.join(dir,'transaction.json'),bytes({files:edits.map(e=>e.file),names,commit:release.commit}),{flag:'wx'});
    await probe(oldFile,config.node_executable,previous,'Snapshot');
    const stop=async(file,name)=>powershell(script('manage-service.ps1'),['-Mode','Stop','-ConfigPath',file,'-ServiceName',name,'-CallerPid',String(process.pid)]);
    let stage='switch',reason='service_identity';
    const start=async(file,dir,exe)=>{
      stage='startup';
      for(const name of names){
        reason=name.startsWith("openai")?"tunnel_failed":"startup_failed";
        const result=await powershell(script('start-services.ps1'),['-ConfigPath',file,'-ServiceName',name],90000);
        if (result.services?.[0]?.name!==name)invalid();
      }
      stage='health';reason='health_failed';progress(stage);
      if(!names.length)return;
      await waitHealthy(async()=>{
        if(dashboard.pid)await verify(dash,entry(dir,true));
        await probe(file,exe,dir,'Snapshot');
        if(active.some(t=>t.health_url_file || services.find(s=>s.name===t.service)?.ready_port))await probe(file,exe,dir,'Verify');
      });
    };
    const before=await status(oldFile);
    for(const name of replacements.keys()){
      const a=current.find(s=>s.name===name),b=before.find(s=>s.name===name);
      if(!a||!b||b.ambiguous||a.pid!==b.pid||a.running!==b.running||a.created!==b.created)invalid();
    }
    requireIdleWork(data,!!maintenance);
    progress('switch');
    if(!migrate&&!maintenance){
      const closed=once(process,'disconnect',{signal:AbortSignal.timeout(20000)});
      process.send('shutdown-dashboard');
      await closed;
    }
    const applied=[];
    let starting=false;
    try {
      if(migrate||maintenance&&dashboard.pid)await stop(oldFile,dash.name);
      for(let attempt=0;!migrate && !maintenance && attempt<100;attempt++){
        try{process.kill(parent,0);}catch{break;}
        if(attempt===99)throw Error('Dashboard still active');
        await delay(150);
      }
      for(const name of names.filter(n=>n!==dash.name))await stop(oldFile,name);
      reason='launcher_failed';
      for(const edit of edits){
        await replaceChecked(edit.file,edit.before,edit.after);
        applied.push(edit);
      }
      progress('startup');
      starting=true;
      await start(newFile,app,node(app));
      try {if(!maintenance)registerProtocol(root);installShortcuts(root,app);}
      catch {console.error('warning=protocol_registration_failed');}
      return {status:'updated',commit:release.commit,release_tag:release.tag};
    } catch {
      if(stage==='health'){
        try {reason=healthReason(active,await status(newFile));}
        catch {reason='service_identity';}
      }
      const failure={stage,reason};
      progress('rollback');
      try {
        await idle();
        if(starting)for(const name of names.slice().reverse())await stop(newFile,name);
        for(const edit of applied.reverse())await replaceChecked(edit.file,edit.after,edit.before);
        await start(oldFile,previous,config.node_executable);
        return {status:'rolled_back',...failure};
      } catch {return {status:'rollback_failed',...failure};}
    }
  } finally {await lock.close();await unlink(lockPath);}
}
