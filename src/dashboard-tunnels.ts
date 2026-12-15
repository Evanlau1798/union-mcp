import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile, link, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { hashFileStreaming } from './spool.js';

const releases = {
  cloudflared: {
    file:'cloudflared.exe', version:'2026.12.0', size:55584112,
    url:'https://github.com/cloudflare/cloudflared/releases/download/2026.12.0/cloudflared-windows-amd64.exe',
    digest:'d0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba',
  },
  openai: {
    file:'openai-tunnel-client.exe',version:'0.0.23',size:29739647,
    url:'https://github.com/openai/tunnel-client/releases/download/v0.0.23/tunnel-client-v0.0.23-windows-amd64.zip',
    digest:'9a6916c05318ec1eca4caeb2b1706e6f888560476633784aa93b887519bc5e36',
  },
};
type Client = keyof typeof releases;
const installed = (root:string, client:Client) => path.join(root,'clients',releases[client].version,releases[client].file);
const binaryDigest = (client:Client) => client === 'openai'
  ? 'c1a06b0ee0f6f5c50eef66069d97a1936188420717f20f9461e39d5f127932a4' : releases.cloudflared.digest;

function local(file:string) {
  if (!/^[a-z]:[\\/]/i.test(file)) return false;
  for (let part=file;;part=path.dirname(part)){
    if(existsSync(part) && lstatSync(part).isSymbolicLink())return false;
    if(path.dirname(part)===part)return true;
  }
}

export function findTunnel(root:string, client:Client, known:string[]) {
  const file=installed(root,client);
  const names=client==='openai' ? [releases.openai.file,'tunnel-client.exe'] : [releases.cloudflared.file];
  const defaults=['C:/Program Files','C:/Program Files (x86)'].map(dir=>path.join(dir,'cloudflared',names[0]));
  for (const candidate of [file,...known,...(client==='cloudflared'?defaults:[]),...(process.env.PATH??'').split(';').flatMap(dir=>names.map(name=>path.join(dir,name)))]) {
    try {
      if(!names.includes(path.basename(candidate).toLowerCase()) || !local(candidate) || !lstatSync(candidate).isFile())continue;
      if (candidate === file || (!known.includes(candidate) && !defaults.includes(candidate))) {
        if (hashFileStreaming(candidate)!==binaryDigest(client)) continue;
      }
      return candidate;
    } catch { /* Continue looking for a usable local copy. */ }
  }
  return null;
}

export async function installTunnel(root:string, client:Client, request:typeof fetch=fetch) {
  if (!Object.hasOwn(releases,client)) throw Error('Unsupported client');
  const spec=releases[client], target=installed(root,client);
  if(!local(target))throw Error('Invalid installation directory');
  if(existsSync(target)){
    if(hashFileStreaming(target)!==binaryDigest(client))throw Error('Client integrity check failed');
    return target;
  }
  const response=await request(spec.url,{signal:AbortSignal.timeout(120000)});
  if (!response.ok || !response.body) throw Error('Client download failed');
  const chunks:Uint8Array[]=[];
  let length=0;
  const reader=response.body.getReader();
  try {
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      if((length+=value.length)>spec.size)throw Error('Client integrity check failed');
      chunks.push(value);
    }
  } finally {await reader.cancel().catch(()=>{});}
  const bytes=Buffer.concat(chunks);
  if(length!==spec.size || createHash('sha256').update(bytes).digest('hex')!==spec.digest)throw Error('Client integrity check failed');
  await mkdir(path.dirname(target),{recursive:true});
  const dir=await mkdtemp(path.join(path.dirname(target),'download-'));
  try {
    const file=path.join(dir,'tunnel-client.exe');
    if(client==='openai'){
      await writeFile(path.join(dir,'client.zip'),bytes,{flag:'wx'});
      await promisify(execFile)('C:/Windows/System32/tar.exe',['-xf','client.zip','tunnel-client.exe'],{cwd:dir,windowsHide:true,timeout:30000});
    } else await writeFile(file,bytes,{flag:'wx'});
    if(hashFileStreaming(file)!==binaryDigest(client))throw Error('Client integrity check failed');
    await link(file,target);
    return target;
  } finally {await rm(dir,{recursive:true,force:true});}
}
