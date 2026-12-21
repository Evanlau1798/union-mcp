import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { checkServerIdentity } from 'node:tls';
import https from 'node:https';
import type {ChannelRecord} from './telemetry-store.js';
import { verifiedOpenAIClient } from './dashboard-tunnels.js';
import { repairTunnelYaml, tunnelYaml } from './tunnel-command.js';
import { destination, resolveDestination } from './work-events-webhook.js';

type Profile='changed'|'unchecked'|'legacy'|'parsed'|'invalid'|'unavailable';
type Access='protected'|'redirect'|'refused'|'exposed'|'unavailable';

// Only validate the local profile. Do not decrypt a runtime key for the doctor,
// forward shell credentials or put raw CLI output in logs or API responses.
export async function openAIProfile(channel:ChannelRecord,owned:(file:string)=>string,command:(file:string)=>string):Promise<Profile>{
  const c=channel.config;
  if(!channel.managed||channel.kind!=='stdio_openai_tunnel'||typeof c.launcher_path!=='string'||
      typeof c.tunnel_id!=='string'||typeof c.tunnel_config_path!=='string')return 'unchecked';
  try{
    const file=owned(c.tunnel_config_path);
    const launcher=owned(c.launcher_path);
    if(statSync(file).size>16384)return 'changed';
    const raw=readFileSync(file,'utf8');
    const current=command(launcher);
    if(repairTunnelYaml(raw,c.tunnel_id,launcher,current))return 'legacy';
    if(raw!==tunnelYaml(c.tunnel_id,current)&&raw!==tunnelYaml(c.tunnel_id,current,'\n'))return 'changed';
    const exe=c.openai_tunnel_executable;
    if(typeof exe!=='string'||!verifiedOpenAIClient(exe))return 'unchecked';
    return await new Promise<Profile>(resolve=>{
      const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR};
      execFile(exe,['doctor','--config',file],
        {env,encoding:'utf8',timeout:7500,maxBuffer:64*1024,windowsHide:true},(_,out)=>{
          const match=(state:string)=>new RegExp('^CHECK\\s+profile_load\\s+'+state+'\\b','m').test(out);
          resolve(match('FAIL')?'invalid':match('PASS')?'parsed':'unavailable');
        });
    });
  }catch{return 'unavailable';}
}

// A bounded, anonymous discovery request. This never calls any listed tool,
// follows a redirect, sends cookies or accepts an arbitrary URL from a client.
export async function accessProbe(origin:string):Promise<Access> {
  const signal=AbortSignal.timeout(7500);
  try {
    const {url,host}=destination(origin);
    if(url.origin!==origin||url.port||isIP(host))return 'unavailable';
    const address=await resolveDestination(host,signal);
    signal.throwIfAborted();
    const id=randomUUID();
    const body=Buffer.from(JSON.stringify({jsonrpc:'2.0',id,method:'tools/list',params:{}}));
    return await new Promise<Access>((resolve,reject)=>{
      const req=https.request({
        method:'POST',hostname:address,port:443,path:'/mcp',servername:host,agent:false,signal,
        rejectUnauthorized:true,checkServerIdentity:(_,cert)=>checkServerIdentity(host,cert),
        headers:{Host:host,'Content-Type':'application/json',Accept:'application/json, text/event-stream','Content-Length':body.length},
      },res=>{
        const status=res.statusCode??0;
        res.on('error',reject);
        if(status!==200){
          resolve(status===401?'protected':status===403?'refused':status>=300&&status<400?'redirect':'unavailable');
          res.destroy();
          return;
        }
        let size=0;
        const chunks:Buffer[]=[];
        res.on('data',(chunk:Buffer)=>{
          if((size+=chunk.length)>256*1024){resolve('unavailable');res.destroy();}
          else chunks.push(chunk);
        });
        res.on('aborted',()=>resolve('unavailable'));
        res.on('end',()=>{
          try{
            const raw=Buffer.concat(chunks).toString('utf8');
            const data=raw.match(/^data:\s*(\{.*\})\s*$/m)?.[1]??raw;
            const response=JSON.parse(data);
            const tools=response?.result?.tools;
            resolve(response?.jsonrpc==='2.0'&&response.id===id&&Array.isArray(tools)&&tools.some(t=>t?.name==='context')
              ?'exposed':'unavailable');
          }catch{resolve('unavailable');}
        });
      });
      req.on('error',reject);
      req.end(body);
    });
  }catch{return 'unavailable';}
}
