import path from 'node:path';
import { execFileSync,spawnSync,spawn } from 'node:child_process';
import { existsSync,mkdirSync,readFileSync,writeFileSync,accessSync } from 'node:fs';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { parseProfile } from './profile.mjs';

export const runtime=fileURLToPath(new URL('../',import.meta.url));
const ps='C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
function create(file,content){
  if(!existsSync(file))writeFileSync(file,typeof content==='string'?content:JSON.stringify(content,null,2),{flag:'wx'});
}

export function initialize(root,app){
  const data=path.join(root,'data'),dash=path.join(data,'dashboard'),logs=path.join(data,'logs');
  const config=path.join(dash,'config.json'),auth=path.join(dash,'auth.json'),startup=path.join(data,'union-autostart.json');
  const managed=path.join(dash,'managed-services.json'),status=path.join(dash,'tray-status.json');
  const profile=path.join(dash,'start-dashboard.ps1'),node=path.join(app,'node.exe');
  const entry=path.join(app,'dist/dashboard.js'),scripts=path.join(app,'scripts');
  mkdirSync(dash,{recursive:true});mkdirSync(logs,{recursive:true});
  create(config,{artifacts_root:data,port:28330});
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
  ];
  create(startup,{services});
  create(managed,{services});
  create(path.join(data,'union-update.json'),{portable_root:root,startup_config:startup,targets:[],node_executable:node});
  return {config,auth,startup,url};
}

function launch(){
  const root=process.env.UNION_INSTALL_ROOT;
  if(!root||!path.isAbsolute(root))throw Error('Missing installation folder');
  const {config,auth,startup,url}=initialize(root,runtime);
  if(!existsSync(auth)){
    console.log('\n  Union MCP   /   Windows x64\n\n  Set up your local dashboard account. Passwords stay on this PC.\n');
    if(!process.stdin.isTTY)throw Error('An interactive terminal is required');
    do {
      const result=spawnSync(process.execPath,['dist/dashboard.js','init-auth','--create-only'],{
        env:{...process.env,UNION_MCP_DASHBOARD_CONFIG:config},stdio:'inherit',cwd:runtime
      });
      if(result.error || result.signal || result.status!==1 && result.status!==0)throw Error('Setup cancelled');
      if(result.status===1)console.log('Please try again. Close this window to cancel.');
    }while(!existsSync(auth));
  }
  const opts={stdio:'ignore',windowsHide:true,timeout:120000,cwd:runtime};
  const file=path.join(root,'Union MCP.exe');
  const reg=(sub,...args)=>execFileSync('C:/Windows/System32/reg.exe',['add','HKCU\\Software\\Classes\\union-mcp'+sub,...args,'/f'],opts);
  execFileSync(ps,['-NoProfile','-NonInteractive','-File','scripts/start-services.ps1','-ConfigPath',startup],opts);
  reg('','/ve','/d','URL:Union MCP');
  reg('','/v','URL Protocol','/d','');
  reg('\\shell\\open\\command','/ve','/d','"'+file+'" "%1"');
  spawn('C:/Windows/explorer.exe',[url],{detached:true,stdio:'ignore',windowsHide:true}).unref();
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv[2]==='--check'){
    for(const name of ['node.exe','dist/dashboard.js','dist/dashboard-public/index.html','dist/union-tray.exe','dist/server.js','harness'])accessSync(path.join(runtime,name));
    await import('../dist/dashboard-server.js');
    await import('../dist/server-runtime.js');
  }else launch();
}
