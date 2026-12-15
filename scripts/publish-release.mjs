import {archive,verifyBundle,sha256} from './windows-bundle.mjs';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
export const releaseTagRuleset={name:'Union MCP release tags',target:'tag',enforcement:'active',bypass_actors:[],conditions:{ref_name:{include:['refs/tags/v*'],exclude:[]}},rules:[{type:'update'},{type:'deletion'}]};
const repository='Evanlau1798/union-mcp';
export async function publishRelease({tag,commit,version,ref,policy},api,upload,notes){
 if(ref!=='refs/heads/main'||!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)||tag!=='v'+version||!/^[a-f0-9]{40}$/.test(commit))throw Error('Require a verified main commit and a stable tag matching package.json.');
 if(!Number.isSafeInteger(policy?.ruleset_id)||policy.ruleset_id<=0||typeof policy.updated_at!=='string'||!Array.isArray(policy.bypass_actors)||policy.bypass_actors.length)throw Error('An admin-attested no-bypass ruleset revision is required.');
 const protectedTag=async()=>{
  const list=await api('GET','/rulesets?per_page=100');
  const summary=Array.isArray(list)?list.find(r=>r.name===releaseTagRuleset.name&&r.id===policy.ruleset_id):undefined;
  if(!summary)throw Error('Install the release tag protection ruleset before publishing.');
  const rule=await api('GET','/rulesets/'+summary.id);
  // GitHub hides bypass actors from contents-only tokens; pin the admin-verified public revision instead.
  if(typeof rule.updated_at!=='string'||Date.parse(rule.updated_at)!==Date.parse(policy.updated_at)||rule.target!=='tag'||rule.enforcement!=='active'||(rule.bypass_actors!==undefined&&(!Array.isArray(rule.bypass_actors)||rule.bypass_actors.length))||
    !Array.isArray(rule.conditions?.ref_name?.include)||!rule.conditions.ref_name.include.includes('refs/tags/v*')||!Array.isArray(rule.conditions?.ref_name?.exclude)||rule.conditions.ref_name.exclude.length!==0||
    !['update','deletion'].every(type=>rule.rules?.some(r=>r.type===type)))throw Error('Release tags must disallow updates/deletions without bypass.');
 };
 const exactTag=async()=>{const result=await api('GET','/git/ref/tags/'+encodeURIComponent(tag));if(result.object?.type!=='commit'||result.object.sha!==commit)throw Error('Release tag belongs to a different commit.');};
 await protectedTag();
 try{await api('POST','/git/refs',{ref:'refs/tags/'+tag,sha:commit});}catch(error){if(error.status!==422)throw error;}
 await exactTag();
 let release;
 try{release=await api('GET','/releases/tags/'+encodeURIComponent(tag));}catch(error){if(error.status!==404)throw error;}
 if(!release)release=await api('POST','/releases',{tag_name:tag,target_commitish:commit,name:'Union MCP '+tag,draft:true,prerelease:false,generate_release_notes:true});
 if(!Number.isSafeInteger(release.id)||release.id<=0||release.tag_name!==tag||release.prerelease!==false||typeof release.draft!=='boolean')throw Error('Unexpected release metadata.');
 if(!release.draft)return {status:'current',tag,commit};
 if(upload)await upload(release);
 await protectedTag();await exactTag();
 const published=await api('PATCH','/releases/'+release.id,{draft:false,make_latest:'true',...(notes?{body:notes}:{})});
 if(published.tag_name!==tag||published.draft!==false||published.prerelease!==false)throw Error('Publication outcome must be reconciled.');
 await exactTag();
 return {status:'published',tag,commit,url:'https://github.com/'+repository+'/releases/tag/'+tag};
}
async function githubRequest(token,method,route,body){
 const response=await fetch('https://api.github.com/repos/'+repository+route,{method,redirect:'error',signal:AbortSignal.timeout(15000),headers:{accept:'application/vnd.github+json',authorization:'Bearer '+token,'content-type':'application/json','user-agent':'union-mcp-publisher'},body:body===undefined?undefined:JSON.stringify(body)});
 if(!response.ok||!response.body){await response.body?.cancel().catch(()=>{});throw Object.assign(Error('GitHub publication request failed.'),{status:response.status});}
 const reader=response.body.getReader(),chunks=[];let bytes=0;
 try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.length;if(bytes>65536)throw Error('Oversized publication response.');chunks.push(part.value);}return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
async function uploadWindows(release){
 const token=process.env.GH_TOKEN;
 const dir=new URL('../.artifacts/windows-release/',import.meta.url);
 const assets=[archive,'manifest.json','manifest.sig'];
 const files=await Promise.all(assets.map(file=>readFile(new URL(file,dir))));
 verifyBundle({tag:release.tag_name,commit:process.env.RELEASE_SHA},...files);
 for(const [i,name] of assets.entries()){
   const data=files[i],expected='sha256:'+sha256(data);
   let asset=release.assets?.find(a=>a.name===name);
   if(!asset){
     const url='https://uploads.github.com/repos/'+repository+'/releases/'+release.id+'/assets?name='+encodeURIComponent(name);
     const response=await fetch(url,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/octet-stream','user-agent':'union-mcp-publisher'},body:data,redirect:'error',signal:AbortSignal.timeout(180000)});
     if(!response.ok)throw Error('Upload failed: '+name+' ('+response.status+')');
     asset=await response.json();
   }
   if(asset.name!==name||asset.state!=='uploaded'||asset.size!==data.length||asset.digest!==expected)throw Error('Asset identity mismatch: '+name);
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 if(process.env.GITHUB_REPOSITORY!==repository||!process.env.GH_TOKEN)throw Error('Run in the official repository manual release workflow.');
 const pkg=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
 const policy=JSON.parse(await readFile(new URL('../.github/release-policy.json',import.meta.url),'utf8'));
 const notes=await readFile(new URL('../docs/release-notes.md',import.meta.url),'utf8');
 const result=await publishRelease({tag:process.env.RELEASE_TAG,commit:process.env.RELEASE_SHA,version:pkg.version,ref:process.env.GITHUB_REF,policy},(method,route,body)=>githubRequest(process.env.GH_TOKEN,method,route,body),uploadWindows,notes);
 console.log(JSON.stringify(result));
}
