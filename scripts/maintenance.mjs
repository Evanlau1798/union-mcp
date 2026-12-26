import {requireIdle,requireIdleWork} from './maintenance-guard.mjs';
import {maintenanceLease} from '../dist/maintenance.js';
import {readdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {readFileSync,existsSync,lstatSync,writeFileSync,unlinkSync,realpathSync} from 'node:fs';
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {WindowsServiceController} from '../dist/dashboard-services.js';
import {runSystemUninstall} from '../dist/dashboard-uninstall.js';
import {readAuthFile,verifyPassword} from '../dist/dashboard-auth.js';
import {archive,verifyBundle} from './windows-bundle.mjs';
import {updateInstallation} from './update.mjs';

const here=fileURLToPath(new URL('../',import.meta.url));
const json=file=>JSON.parse(readFileSync(file,'utf8'));
const same=(a,b)=>path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
const check=ok=>{if(!ok)throw Error('invalid');};
const text=(en,tw,cn,ja)=>({en,'zh-TW':tw,'zh-CN':cn,ja}[process.env.UNION_SETUP_LANGUAGE]??en);
function plain(file){
  check(/^[A-Za-z]:[\\/]/.test(file)&&!file.slice(2).includes(':'));
  for(let p=path.resolve(file);;p=path.dirname(p)){
    if(existsSync(p))check(!lstatSync(p).isSymbolicLink());
    if(path.dirname(p)===p)break;
  }
  return file;
}

export function installation(root){
  plain(root);
  check(same(realpathSync(root),root)&&!existsSync(path.join(root,'.git'))&&!existsSync(path.join(root,'package.json')));
  const data=path.join(root,'data');
  for(const marker of ['isolated-preview','onboarding-preview','automation-preview'])check(!existsSync(path.join(data,marker)));
  const configFile=plain(path.join(data,'union-update.json')),config=json(configFile);
  const startup=plain(path.join(data,'union-autostart.json'));
  check(same(config.portable_root,root)&&same(config.startup_config,startup));
  const app=path.dirname(plain(config.node_executable));
  const relative=path.relative(root,app).replaceAll('\\','/');
  check(/^(?:runtime|versions\/[a-f0-9]{40}\/runtime)$/i.test(relative)&&same(config.node_executable,path.join(app,'node.exe')));
  const pointer=plain(path.join(root,'current.txt'));
  if(existsSync(pointer)){
    const id=readFileSync(pointer,'utf8').trim();
    check(/^[a-f0-9]{40}$/.test(id)&&same(app,path.join(root,'versions',id,'runtime')));
  }
  const dashboards=json(startup).services.filter(s=>s.name==='union-dashboard');
  check(dashboards.length===1&&same(dashboards[0].executable,config.node_executable));
  const managed=plain(path.join(data,'dashboard/managed-services.json'));
  return {root,data,app,configFile,startup,managed};
}

async function authorize(data){
  const auth=plain(path.join(data,'dashboard/auth.json'));
  const record=readAuthFile(auth);
  check(record&&process.stdin.isTTY);
  const output=new Writable({write(_chunk,_encoding,done){done();}});
  const reader=createInterface({input:process.stdin,output,terminal:true,historySize:0});
  const abort=new AbortController();
  reader.once('close',()=>abort.abort());
  reader.once('SIGINT',()=>reader.close());
  process.stdout.write(text('Dashboard password: ','控制台密碼：','控制台密码：','ダッシュボードのパスワード：'));
  try{
    const password=await reader.question('',{signal:abort.signal});
    if(!verifyPassword(record.username,password,record))throw Error('password');
  }finally{reader.close();console.log();}
}

async function status(info,services){
  const rows=await services.listStatuses(existsSync(info.managed)?info.managed:info.startup);
  const state=name=>{
    const row=rows.find(s=>s.name===name);
    return !row||row.ambiguous?'?':row.running?text('on','執行中','运行中','稼働中'):text('off','已停止','已停止','停止中');
  };
  const stopped=rows.some(s=>s.name==='union-dashboard'&&!s.running&&!s.ambiguous);
  const channels=rows.filter(s=>!['union-dashboard','union-tray'].includes(s.name));
  console.log(text('Dashboard','控制台','控制台','ダッシュボード'),state('union-dashboard'),'  ',
    text('Tray','系統匣','托盘','トレイ'),state('union-tray'),'  ',
    text('Other services','其他服務','其他服务','その他のサービス'),channels.filter(s=>s.running).length+'/'+channels.length);
  if(stopped)console.log(text('Try opening the dashboard first. If it fails, check and repair.','先選 1 開啟控制台。如果無法啟動，再選 3 檢查與修復。','先选 1 打开控制台。如果无法启动，再选 3 检查与修复。','まず 1 で開き、起動しない場合は 3 で点検してください。'));
}

export async function withRemovalLeases(info,run){
  const {data,configFile}=info;
  const states=new Set();
  const add=state=>{
    const dir=plain(path.resolve(state));
    check(path.relative(data,dir).toLowerCase().replaceAll('\\','/').match(/^channels\/[a-z0-9_-]+\/state$/));
    if(existsSync(dir))states.add(dir.toLowerCase());
  };
  const channels=plain(path.join(data,'channels'));
  if(existsSync(channels))for(const child of readdirSync(channels,{withFileTypes:true})){
    check(!child.isSymbolicLink());
    if(child.isDirectory())add(path.join(channels,child.name,'state'));
  }
  for(const target of json(configFile).targets)add(target.state_directory);
  const leases=[];
  try{
    for(const dir of states){
      plain(path.join(dir,'maintenance.sqlite'));
      plain(path.join(dir,'state.json'));
      leases.push(maintenanceLease(dir,true));
    }
    await requireIdle(Array.from(states,state_directory=>({state_directory})));
    requireIdleWork(data);
    return await run();
  }finally{for(const lease of leases)lease.close();}
}

async function remove(info,services,erase,id){
  check(/^[a-f0-9]{32}$/.test(id));
  const {app,data,managed,startup}=info;
  const lock=plain(startup+'.update.lock');
  if(erase)await authorize(data);
  writeFileSync(lock,id,{flag:'wx',flush:true});
  try{
    const current=installation(info.root);
    check(same(current.app,app));
    await withRemovalLeases(current,()=>runSystemUninstall({repoRoot:app,artifactsRoot:data,managedServicesPath:managed,autostartPath:startup,
      removeData:erase,services,maintenanceId:id,signalTrayShutdown:async()=>false}));
    // The foreground PowerShell process takes ownership of the lock after node exits.
  }catch(error){
    if(readFileSync(lock,'utf8')===id)unlinkSync(lock);
    throw error;
  }
}

function progress(stage){
  const phases={
    release:text('Checking version','檢查版本','检查版本','バージョンの確認'),
    prepare:text('Preparing files','準備安裝檔案','准备安装文件','ファイルの準備'),
    preflight:text('Checking services','檢查服務','检查服务','サービスの確認'),
    drain:text('Waiting for active work','等待執行中的工作完成','等待运行中的工作完成','実行中の処理を確認'),
    switch:text('Switching versions','切換執行階段','切换运行环境','バージョン切り替え'),
    startup:text('Restoring services','恢復服務狀態','恢复服务状态','サービスの復元'),
    health:text('Verifying installation','確認安裝狀態','确认安装状态','インストールの確認'),
    rollback:text('Restoring previous version','回復先前的版本','恢复旧版本','元のバージョンに戻しています')
  };
  console.log('  '+Math.floor(process.uptime())+'s  '+(phases[stage]??stage));
}

async function maintain(info,action,commit){
  const stage=path.resolve(here,'../..');
  check(/^[a-f0-9]{40}$/.test(commit)&&same(here,path.join(stage,'portable/runtime')));
  const pkg=json(path.join(here,'package.json'));
  const release={tag:'v'+pkg.version,commit};
  const manifest=readFileSync(path.join(stage,'manifest.json')),sig=readFileSync(path.join(stage,'manifest.sig'));
  const bundle=path.join(stage,archive);
  verifyBundle(release,readFileSync(bundle),manifest,sig);
  const extract=async dir=>{
    const zip=readFileSync(bundle);
    verifyBundle(release,zip,manifest,sig);
    const target=path.join(dir,archive);
    writeFileSync(target,zip,{flag:'wx'});
    execFileSync('C:/Windows/System32/tar.exe',['-xf',archive],{cwd:dir,windowsHide:true,timeout:120000});
    const next=path.join(dir,'runtime');
    const build=json(path.join(next,'dist/build-info.json'));
    check(build.commit===commit&&build.dirty===false&&json(path.join(next,'package.json')).version===pkg.version);
    return next;
  };
  const result=await updateInstallation(info.configFile,undefined,commit,false,{action,release,previous:info.app,extract,progress});
  if(result.status!=='updated'){
    console.error(result.status,result.stage,result.reason??'');
    throw Error(result.status);
  }
}

async function main([root,action,arg]){
  const info=installation(root);
  if(['update','repair'].includes(action))return maintain(info,action,arg);
  check(same(info.app,here)&&same(process.execPath,path.join(here,'node.exe')));
  const services=new WindowsServiceController();
  if(action==='status')return status(info,services);
  if(action==='check'){
    execFileSync(process.execPath,['--disable-warning=ExperimentalWarning','scripts/bootstrap.mjs','--check'],{cwd:here,windowsHide:true,timeout:30000});
    return;
  }
  check(action==='erase'||action==='uninstall');
  return remove(info,services,action==='erase',arg);
}

export function maintenanceFailure(error){
  if(error?.message==='password')return text('Incorrect password.','密碼不正確。','密码不正确。','パスワードが違います。');
  const details=error?.details;
  const lists=[details?.stopped_services,details?.unconfirmed_services,details?.not_attempted_services];
  if(error?.code==='SERVICE_ERROR'&&lists.every(Array.isArray)){
    const labels=[
      text('Stopped','已停止','已停止','停止済み'),
      text('Unconfirmed','未確認','未确认','未確認'),
      text('Not attempted','未處理','未处理','未処理'),
    ];
    const list=value=>value.map(v=>typeof v==='string'&&/^[a-z0-9._-]{1,128}$/i.test(v)?v:'?').join(', ')||'—';
    return [
      text('Removal stopped.','移除作業已中止。','移除操作已中止。','削除を中止しました。'),
      ...lists.map((value,i)=>labels[i]+'  '+list(value)),
      text('Open Union MCP from Start. Check service status and restart only the channels you need.',
        '從開始功能表開啟 Union MCP，確認服務狀態後，只重啟需要的通道。',
        '从开始菜单打开 Union MCP，检查服务状态后，只重启需要的通道。',
        'スタートから Union MCP を開き、状態を確認して必要な接続だけを再起動してください。'),
    ].join('\n');
  }
  if(error?.code==='INVALID_ARGUMENT'&&error.message?.startsWith('Unrecognized or shared data.'))
    return text('Shared or unknown data. Keep data when uninstalling.','有共用或無法辨識的資料，請選擇保留資料解除安裝。','有共享或无法识别的数据，请选择保留数据卸载。','共有または不明なデータがあります。データを残して削除してください。');
  return text('Could not complete maintenance. Check the installation and running tasks.','無法完成維護，請檢查安裝與執行中工作。','无法完成维护，请检查安装和正在执行的工作。','メンテナンスできません。インストールと実行中の作業をご確認ください。');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  main(process.argv.slice(2)).catch(error=>{
    console.error(maintenanceFailure(error));
    process.exitCode=1;
  });
}
