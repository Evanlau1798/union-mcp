import path from 'node:path';
import { execFileSync,spawn } from 'node:child_process';
import { existsSync,mkdirSync,readFileSync,writeFileSync,accessSync,openSync,closeSync,unlinkSync } from 'node:fs';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { parseProfile } from './profile.mjs';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';

export const runtime=fileURLToPath(new URL('../',import.meta.url));
const ps='C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
function create(file,content){
  if(!existsSync(file))writeFileSync(file,typeof content==='string'?content:JSON.stringify(content,null,2),{flag:'wx'});
}

const load=file=>JSON.parse(readFileSync(file,'utf8'));
const same=(a,b)=>path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
const product='Union MCP.exe';
const options={stdio:['ignore','pipe','pipe'],windowsHide:true,encoding:'utf8',timeout:90000,cwd:runtime};
const powershell=(args,env={},stdio=options.stdio)=>execFileSync(ps,['-NoProfile','-NonInteractive',...args],{
  ...options,stdio,env:{...process.env,PSModulePath:path.join(path.dirname(ps),'Modules'),...env}
});

// A detached dashboard inherits redirected pipes and can keep a synchronous launcher waiting forever.
const startServices=args=>powershell(['-File','scripts/start-services.ps1',...args],{UNION_DASHBOARD_RECOVERY:'1'},'ignore');

// The caller includes this edit in the same compare-and-replace transaction as current.txt.
export async function launcherEdit({root,app,plain}){
  const file=await plain(path.join(root,product));
  const source=await plain(path.resolve(app,'..',product),true);
  const exists=existsSync(file);
  if(exists)await plain(file,true,true);
  if(exists&&!existsSync(path.join(root,'current.txt'))&&!existsSync(path.join(root,'data/union-update.json')))
    throw Error('Unmanaged launcher already exists');
  return {file,before:exists?readFileSync(file):null,after:readFileSync(source)};
}

export function registerProtocol(root){
  if(existsSync(path.join(root,'data','isolated-preview')))return false;
  const file=path.join(root,product);
  if(!path.isAbsolute(root)||!existsSync(file))throw Error('Launcher unavailable');
  const reg=(sub,...args)=>execFileSync('C:/Windows/System32/reg.exe',['add','HKCU\\Software\\Classes\\union-mcp'+sub,...args,'/f'],options);
  reg('','/ve','/d','URL:Union MCP');
  reg('','/v','URL Protocol','/d','');
  reg('\\shell\\open\\command','/ve','/d','"'+file+'" "%1"');
}

function previewPort(data){
  const marker=path.join(data,'isolated-preview'),setup=path.join(data,'onboarding-preview');
  const automation=path.join(data,'automation-preview');
  if(!existsSync(marker)&&!existsSync(setup)&&!existsSync(automation))return;
  const value=existsSync(marker)?readFileSync(marker,'utf8').trim():'';
  const port=Number(value);
  if(!/^[1-9]\d{3,4}$/.test(value)||port<1024||port>65535||port===28330||
      (existsSync(automation)&&(existsSync(setup)||readFileSync(automation,'utf8').trim()!==value))||
      (existsSync(setup)&&readFileSync(setup,'utf8').trim()!==value))throw Error('Invalid preview port');
  return port;
}

function validatePreview(data,port,config,startup){
  if(!port)return;
  const cfg=load(config);
  if(!same(startup,path.join(data,'union-autostart.json'))||cfg.port!==port||
      !same(cfg.artifacts_root,data)||Object.keys(cfg).some(k=>!['port','artifacts_root'].includes(k)))
    throw Error('Invalid preview configuration');
}

function installed(root){
  const data=existsSync(path.join(root,'data/union-update.json'))?path.join(root,'data'):path.resolve(root,'../..');
  const update=load(path.join(data,'union-update.json'));
  const startup=update.startup_config;
  if(!same(update.portable_root,root)||!path.isAbsolute(startup))throw Error('Invalid installation');
  const dashDir=path.join(data,'dashboard');
  const profile=path.join(dashDir,'start-dashboard.ps1');
  const config=existsSync(profile)?parseProfile(readFileSync(profile,'utf8')).env.UNION_MCP_DASHBOARD_CONFIG:path.join(dashDir,'config.json');
  const portHint=previewPort(data);
  if(portHint&&!same(config,path.join(dashDir,'config.json')))throw Error('Invalid preview profile');
  validatePreview(data,portHint,config,startup);
  const cfg=load(config);
  const auth=cfg.auth_path??path.join(cfg.artifacts_root,'dashboard/auth.json');
  const port=cfg.port??28330;
  if(!path.isAbsolute(auth)||!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid dashboard configuration');
  return {config,auth,startup,url:'http://127.0.0.1:'+port};
}

export function initialize(root,app){
  if(existsSync(path.join(root,'current.txt'))||existsSync(path.join(root,'data/union-update.json')))return installed(root);
  const data=path.join(root,'data'),dash=path.join(data,'dashboard'),logs=path.join(data,'logs');
  const config=path.join(dash,'config.json'),auth=path.join(dash,'auth.json'),startup=path.join(data,'union-autostart.json');
  const managed=path.join(dash,'managed-services.json'),status=path.join(dash,'tray-status.json');
  const profile=path.join(dash,'start-dashboard.ps1'),node=path.join(app,'node.exe');
  const entry=path.join(app,'dist/dashboard.js'),scripts=path.join(app,'scripts');
  mkdirSync(dash,{recursive:true});mkdirSync(logs,{recursive:true});
  // Opt in on a new extraction only. Reruns must leave the main tray and URI handler alone.
  const preview=path.join(data,'isolated-preview');
  const requested=process.env.UNION_MCP_PREVIEW_PORT;
  if(requested!==undefined&&!existsSync(config)){
    if(!/^\d{4,5}$/.test(requested)||Number(requested)<1024||Number(requested)>65535||Number(requested)===28330)
      throw Error('Invalid preview port');
    create(preview,requested);
  }
  const isolated=previewPort(data);
  create(config,{artifacts_root:data,port:isolated??28330});
  validatePreview(data,isolated,config,startup);
  const {port=28330}=JSON.parse(readFileSync(config,'utf8'));
  if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid dashboard port');
  const url='http://127.0.0.1:'+port;
  const quote=s=>"'"+s.replaceAll("'","''")+"'";
  create(profile,"$env:UNION_MCP_DASHBOARD_CONFIG = "+quote(config)+"\r\n& "+quote(node)+" "+quote(entry)+"\r\n");
  parseProfile(readFileSync(profile,'utf8'));
  const common=name=>({name,working_directory:app,stdout:path.join(logs,name+'.out.log'),stderr:path.join(logs,name+'.err.log')});
  const services=[
    {...common('union-dashboard'),executable:node,arguments:[path.join(scripts,'profile.mjs'),profile,entry],identity_arguments:[profile,entry],ready_port:port},
    {...common('union-tray'),executable:path.join(app,'dist/union-tray.exe'),arguments:['--status-file',status,'--config-path',managed,'--dashboard-url',url,'--scripts-dir',scripts,'--service-name','union-dashboard'],identity_arguments:['--status-file',status]},
  ].filter(service=>!isolated||service.name!=='union-tray');
  create(startup,{services});
  create(managed,{services});
  create(path.join(data,'union-update.json'),{portable_root:root,startup_config:startup,targets:[],node_executable:node});
  return {config,auth,startup,url};
}


export async function withStartupLock(startup,run){
  const file=startup+'.update.lock';
  let fd;
  try{fd=openSync(file,'wx',0o600);}
  catch(error){if(error.code==='EEXIST')throw Error('busy');throw error;}
  try{
    writeFileSync(fd,JSON.stringify({pid:process.pid,at:new Date().toISOString()}));
    return await run();
  }finally{closeSync(fd);unlinkSync(file);}
}

export async function launcherLanguage(auth){
  const {dashboardLanguage,systemLanguage}=await import('../dist/dashboard-preferences.js');
  try{return (await dashboardLanguage(auth)).resolved;}
  catch(error){if(error.code==='LANGUAGE_READ_FAILED')return systemLanguage();throw error;}
}

export async function ensureTray(startup,app=runtime,start=startServices){
  return withStartupLock(startup,()=>{
    const entries=load(startup).services.filter(s=>s.name==='union-tray');
    if(!entries.length)return;
    const [tray]=entries;
    if(entries.length!==1||!same(tray.executable,path.join(app,'dist/union-tray.exe'))||
       tray.identity_arguments?.[0]!=='--status-file'||!same(tray.identity_arguments[1],
          path.join(path.dirname(startup),'dashboard/tray-status.json')))throw Error('changed');
    // The single-service starter holds the per-user mutex and skips a running tray.
    start(['-ConfigPath',startup,'-ServiceName','union-tray']);
  });
}

export function installShortcuts(root,app=runtime){
  if(!existsSync(path.join(root,'data/union-update.json'))||previewPort(path.join(root,'data')))return;
  const menu=path.join(app,'scripts/start-menu.ps1');
  if(!existsSync(menu))return;
  const standard=path.join(process.env.LOCALAPPDATA??'','Union MCP');
  if(!same(root,standard)&&!existsSync(path.join(root,'Union-Maintenance.ps1')))return;
  powershell(['-File',menu,'-InstallRoot',root]);
}

export async function recover({startup,inspect,approve,repair,autoStart=false}){
  const file=startup+'.update.lock';
  const check=async()=>{
    if(existsSync(file))throw Error('busy');
    const state=await inspect();
    if(state.owner && state.owner!==state.pid)throw Error('port');
    return state;
  };
  const first=await check();
  if(first.healthy)return true;
  if((!autoStart||first.pid)&&!await approve())return false;
  return withStartupLock(startup,async()=>{
    const next=await inspect();
    if(next.owner&&next.owner!==next.pid)throw Error('port');
    if(next.healthy)return true;
    if(first.pid!==next.pid||first.created!==next.created)throw Error('changed');
    await repair(next);
    for(let attempt=0;attempt<2;attempt++){
      const current=await inspect();
      if(current.pid&&current.owner&&current.owner!==current.pid)throw Error('port');
      if(current.healthy&&current.pid&&current.owner===current.pid)return true;
      if(attempt===0)await delay(300);
    }
    throw Error('failed');
  });
}

export async function repairDashboard({startup,url},approve,autoStart=false){
  const name='union-dashboard',port=Number(new URL(url).port);
  const service=load(startup).services.filter(s=>s.name===name);
  const [dash]=service;
  const entry=path.join(runtime,'dist/dashboard.js');
  if(service.length!==1||dash.ready_port!==port||!same(dash.executable,process.execPath)||
    dash.arguments.length!==3||!same(dash.arguments[0],path.join(runtime,'scripts/profile.mjs'))||
    !same(dash.arguments[2],entry)||JSON.stringify(dash.identity_arguments)!==JSON.stringify(dash.arguments.slice(1)))
    throw Error('changed');
  const {verify}=await import('./update-dashboard.mjs');
  const args=['-ConfigPath',startup,'-ServiceName',name];
  const probe=(pid,created)=>JSON.parse(powershell(['-File','scripts/repair-dashboard.ps1','-Port',String(port),
    '-ExpectedPid',String(pid??0),...(created?['-Created',created]:[])]));
  const inspect=async()=>{
    const {services}=JSON.parse(powershell(['-File','scripts/manage-service.ps1','-Mode','Status',...args]));
    if(services.length!==1||services[0].ambiguous)throw Error('changed');
    const pid=services[0].pid;
    const state=probe(pid);
    let healthy=false;
    if(pid&&state.owner===pid){
      try{await verify(dash,entry);healthy=true;}catch{/* Retry after local confirmation. */}
    }
    return {...state,pid,healthy};
  };
  return recover({
    startup,inspect,autoStart,
    approve,
    repair:({pid,created})=>{
      if(JSON.stringify(load(startup).services.filter(s=>s.name===name))!==JSON.stringify(service))throw Error('changed');
      if(pid)probe(pid,created);
      startServices(args);
    }
  });
}

function dialog(message,confirm=false){
  const script=confirm
    ? '[Windows.Forms.MessageBox]::Show($env:UNION_MESSAGE,"Union MCP","YesNo","Question","Button2")'
    : '[Windows.Forms.MessageBox]::Show($env:UNION_MESSAGE,"Union MCP","OK","Information")';
  return powershell(['-Command','Add-Type -AssemblyName System.Windows.Forms; '+script],{UNION_MESSAGE:message}).trim()==='Yes';
}

async function credentials(auth,first,t,url){
  if(!process.stdin.isTTY)throw Error('An interactive terminal is required');
  const {writeAuthFile}=await import('../dist/dashboard-auth.js');
  console.log('\n  Union MCP   /   Windows x64\n');
  console.log(t('Set your dashboard account. Passwords stay on this PC.','設定控制台帳號。密碼只保留在這台電腦。','设置控制台账号。密码只保存在此电脑上。','ダッシュボードのアカウントを設定します。パスワードはこの PC 内に保存されます。'));
  const previousTitle=process.title;
  if(first){
    process.title=t('Union MCP — Set up your account','Union MCP — 建立本機帳號','Union MCP — 创建本地账号','Union MCP — アカウント設定');
    console.log(t('After setup, sign in with this account in your browser. If it does not open, visit',
      '完成後請在瀏覽器用這組帳密登入。若未自動開啟，請前往',
      '完成后请在浏览器中用此账号登录。若未自动打开，请前往',
      '設定後、このアカウントでブラウザーからログインします。自動で開かない場合はこちらを開いてください。'),url);
  }
  let hidden=false;
  const output=new Writable({write(chunk,encoding,done){if(!hidden)process.stdout.write(chunk);done();}});
  const input=createInterface({input:process.stdin,output,terminal:true,historySize:0});
  // Closing readline alone leaves a pending question unresolved (Node exit 13).
  const cancel=new AbortController();
  input.once('close',()=>cancel.abort());
  input.on('SIGINT',()=>input.close());
  const ask=prompt=>input.question(prompt,{signal:cancel.signal});
  const secret=async prompt=>{
    process.stdout.write(prompt);
    hidden=true;
    try{return await ask('');}
    finally{hidden=false;console.log();}
  };
  try{
    for(;;){
      const username=await ask(t('Username','帳號','账号','ユーザー名')+' (2-64, A-Z a-z 0-9 . _ -): ');
      const password=await secret(t('Password','密碼','密码','パスワード')+' (8-256): ');
      const confirm=await secret(t('Confirm password: ','確認密碼：','确认密码：','パスワードを再入力：'));
      if(confirm!==password){console.log(t('Passwords do not match.','兩次密碼不同。','两次密码不同。','パスワードが一致しません。'));continue;}
      try{writeAuthFile(auth,username,password,Date.now(),first);return true;}
      catch(error){
        if(error.code!=='INVALID_ARGUMENT')throw error;
        console.log(t('Check username and password requirements.','請檢查帳號與密碼格式。','请检查账号和密码格式。','ユーザー名とパスワードの形式を確認してください。'));
      }
    }
  }catch(error){
    if(cancel.signal.aborted&&error.code==='ABORT_ERR')return false;
    throw error;
  }finally{input.close();if(first)process.title=previousTitle;}
}

async function launch(){
  const root=process.env.UNION_INSTALL_ROOT;
  const action=process.argv[2]??'open';
  if(!root||!path.isAbsolute(root)||!['open','control','dashboard','repair','init-auth'].includes(action))throw Error('Invalid launch');
  const info=action==='open'?initialize(root,runtime):installed(root);
  const {auth,startup,url}=info;
  const resolved=await launcherLanguage(auth);
  const t=(en,tw,cn,ja)=>({'en':en,'zh-TW':tw,'zh-CN':cn,ja})[resolved];
  try{
    const first=(action==='open'||action==='control')&&!existsSync(auth);
    if(action==='init-auth'||first){
      if(!await credentials(auth,action!=='init-auth',t,url))return;
      if(first)console.log(t('Account saved. Starting the dashboard…','已建立帳號，正在啟動控制台…',
        '账号已创建，正在启动控制台…','アカウントを作成しました。ダッシュボードを起動しています…'));
      if(action==='init-auth'){
        dialog(t('Account saved.','已儲存帳號。','已保存账号。','アカウントを保存しました。'));
        return;
      }
    }
    const local=action==='open'||action==='control';
    if(first){
      await withStartupLock(startup,()=>startServices(['-ConfigPath',startup,'-ServiceName','union-dashboard']));
    }
    {
      const approve=()=>dialog(t('Dashboard unavailable. Restart only the dashboard?','控制台沒有回應。只重新啟動控制台嗎？','控制台没有响应。仅重新启动控制台吗？','ダッシュボードが応答しません。ダッシュボードのみ再起動しますか？'),true);
      if(!await repairDashboard(info,approve,local))return;
    }
    if(local){
      try{await ensureTray(startup);}
      catch{dialog(t('Dashboard ready. The tray could not start.','控制台已就緒，但系統匣啟動失敗。','控制台已就绪，但托盘启动失败。','トレイを起動できません。ダッシュボードは利用できます。'));}
      if(action==='open'||first){
        try{registerProtocol(root);installShortcuts(root);}
        catch{dialog(t('Check the Start menu with Union MCP maintenance.','請使用 Union MCP 維護檢查開始選單捷徑。','请使用 Union MCP 维护检查开始菜单快捷方式。','メンテナンスでスタートメニューを確認してください。'));}
      }
    }
    spawn('C:/Windows/explorer.exe',[url],{detached:true,stdio:'ignore',windowsHide:true}).unref();
  }catch(error){
    const messages={
      busy:t('An update or restart is in progress. Try again later.','正在更新或重新啟動，請稍後再試。','正在更新或重启，请稍后再试。','更新または再起動中です。後でもう一度お試しください。'),
      port:t('Another program is using the dashboard port.','其他程式正在使用控制台連接埠。','其他程序正在使用控制台端口。','別のプログラムがダッシュボードのポートを使用中です。'),
      changed:t('Dashboard identity changed. Check your installation.','無法確認控制台身分，請檢查安裝。','无法确认控制台身份，请检查安装。','ダッシュボードを識別できません。インストールを確認してください。')
    };
    dialog(messages[error.message]??t('Check the installation folder, port and permissions.','請檢查安裝目錄、連接埠及權限。','请检查安装目录、端口及权限。','インストール先、ポート、アクセス権を確認してください。'));
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv[2]==='--check'){
    for(const name of ['node.exe','dist/dashboard.js','dist/dashboard-public/index.html','dist/union-tray.exe','dist/UnionServiceIdentity.dll','dist/UnionServiceIdentity.sha256','dist/UnionServiceNative.dll','dist/UnionServiceNative.sha256','dist/server.js','harness','scripts/repair-dashboard.ps1','scripts/start-menu.ps1','scripts/install.ps1','scripts/maintenance.mjs','scripts/uninstall.ps1','scripts/load-service-native.ps1','scripts/ServiceIdentity.cs','scripts/ServiceNative.cs'])accessSync(path.join(runtime,name));
    await import('../dist/dashboard-server.js');
    await import('../dist/server-runtime.js');
    await import('../dist/dashboard-preferences.js');
  }else await launch();
}
