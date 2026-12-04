import {randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {UnionHost} from '../../dist/host.js';

export const harnessDirectory=fileURLToPath(new URL('../../harness/',import.meta.url));
export async function readDocs(host,context_id,ids){
  for(const doc_id of ids){let cursor;do{cursor=(await host.call('read',{context_id,source:{kind:'document',doc_id},...(cursor?{cursor}:{})})).next_cursor;}while(cursor);}
}
export async function queryFixture(t,respond,options={}){
  const root=await mkdtemp(path.join(tmpdir(),'union-query-')),cwd=path.join(root,'project');await mkdir(cwd);
  const pipe=process.platform==='win32'?'\\\\.\\pipe\\union-query-'+randomUUID():path.join(root,'ipc.sock');
  const requests=[],sockets=new Set();
  const server=createServer(socket=>{
    sockets.add(socket);socket.once('close',()=>sockets.delete(socket));let buffer=Buffer.alloc(0);
    socket.on('data',chunk=>{buffer=Buffer.concat([buffer,chunk]);while(buffer.length>=4&&buffer.length>=4+buffer.readUInt32LE()){
      const n=buffer.readUInt32LE(),request=JSON.parse(buffer.subarray(4,4+n));buffer=buffer.subarray(4+n);requests.push(request);
      let result;
      if(request.method==='tools/list')result={tools:['list_threads','read_thread'].map(name=>({name,namespace:'codex_app'}))};
      else {const value=respond(request.params.arguments,cwd,request.params.tool,socket,root);if(value===undefined)continue;result={success:true,contentItems:[{type:'inputText',text:JSON.stringify(value)}]};}
      const body=Buffer.from(JSON.stringify({jsonrpc:'2.0',id:request.id,result})),head=Buffer.alloc(4);head.writeUInt32LE(body.length);socket.write(Buffer.concat([head,body]));
    }});
  });
  await new Promise(resolve=>server.listen(pipe,resolve));
  const host=new UnionHost({harnessDirectory,stateDirectory:path.join(root,'state'),codexDesktop:{callerThreadId:randomUUID(),pipe,timeoutMs:1000},...options});
  t.after(async()=>{await host.shutdown();for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));
    if(!root.startsWith(path.join(tmpdir(),'union-query-')))throw Error('Unsafe fixture cleanup');await rm(root,{recursive:true,force:true,maxRetries:5});});
  const open=await host.call('context',{action:'open',cwd,task:'Disposable readonly query fixture'});
  await readDocs(host,open.context_id,[...open.required_documents.map(d=>d.doc_id),'guide:codex']);
  return {host,root,cwd,context_id:open.context_id,requests};
}
