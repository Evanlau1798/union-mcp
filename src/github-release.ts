export const githubApi='https://api.github.com/repos/Evanlau1798/union-mcp';
export const releaseRepository='https://github.com/Evanlau1798/union-mcp';
const sha=/^[a-f0-9]{40}$/;
export type PublishedRelease={tag:string;commit:string;url:string;notes?:string};

export async function githubJson(url:string,signal:AbortSignal,request:typeof fetch=fetch):Promise<Record<string,unknown>>{
 const response=await request(url,{signal,redirect:'error',credentials:'omit',headers:{accept:'application/vnd.github+json','user-agent':'union-mcp-update-check'}});
 if(!response.ok||!response.body){await response.body?.cancel().catch(()=>{});throw Object.assign(new Error('GitHub check unavailable.'),{status:response.status});}
 const reader=response.body.getReader();const chunks:Uint8Array[]=[];let bytes=0;
 try{
  for(;;){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.length;if(bytes>65536)throw Error('Oversized GitHub response.');chunks.push(chunk.value);}
  const data:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Invalid GitHub response.');
  return data as Record<string,unknown>;
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}

export async function latestPublishedRelease(request:typeof fetch=fetch,signal:AbortSignal=AbortSignal.timeout(5000)):Promise<PublishedRelease>{
 let metadata:Record<string,unknown>;
 try{metadata=await githubJson(githubApi+'/releases/latest',signal,request);}
 catch(error){if((error as {status?:number}).status===404)throw Object.assign(Error('No published release.'),{code:'NO_PUBLISHED_RELEASE'});throw error;}
 const tag=metadata.tag_name;
 if(metadata.draft!==false||metadata.prerelease!==false||typeof tag!=='string'||tag.length>128||
   !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(tag)||tag.includes('..')||tag.includes('//')||tag.split('/').some(p=>p.endsWith('.')||p.endsWith('.lock'))||tag.endsWith('/'))throw Error('Invalid stable release.');
 let object:unknown=(await githubJson(githubApi+'/git/ref/tags/'+encodeURIComponent(tag),signal,request)).object;
 const seen=new Set<string>();
 for(let depth=0;depth<5;depth++){
  if(!object||typeof object!=='object'||!('sha' in object)||typeof object.sha!=='string'||!sha.test(object.sha)||!('type' in object))throw Error('Invalid release reference.');
  if(object.type==='commit')return {
    tag,commit:object.sha,url:releaseRepository+'/releases/tag/'+encodeURIComponent(tag),
    notes:typeof metadata.body==='string'?metadata.body.trim()||undefined:undefined,
  };
  if(object.type!=='tag'||seen.has(object.sha))throw Error('Invalid release tag chain.');
  seen.add(object.sha);object=(await githubJson(githubApi+'/git/tags/'+object.sha,signal,request)).object;
 }
 throw Error('Release tag chain exceeds its bound.');
}
