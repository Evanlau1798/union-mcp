import test from 'node:test';
import assert from 'node:assert/strict';
import {publishRelease} from '../scripts/publish-release.mjs';
const commit='a'.repeat(40),other='b'.repeat(40);
const policy={ruleset_id:7,updated_at:'2026-12-11T00:00:50.048Z',bypass_actors:[]};
const input={tag:'v0.7.0',commit,version:'0.7.0',ref:'refs/heads/main',policy};
const rule={id:7,updated_at:policy.updated_at,name:'Union MCP release tags',target:'tag',enforcement:'active',bypass_actors:[],conditions:{ref_name:{include:['refs/tags/v*'],exclude:[]}},rules:[{type:'update'},{type:'deletion'}]};
function fixture({race=false,protectedTags=true,existingDraft=false,existingPublished=false,ruleOverride=rule}={}){
 let tag=existingDraft||existingPublished?commit:null,release=existingDraft||existingPublished?{id:8,tag_name:input.tag,draft:!existingPublished,prerelease:false}:null;
 const calls=[];
 const api=async(method,path,body)=>{
  calls.push({method,path,body});
  if(path==='/rulesets?per_page=100')return protectedTags?[{id:7,name:rule.name}]:[];
  if(path==='/rulesets/7')return ruleOverride;
  if(method==='POST'&&path==='/git/refs'){if(race)tag=other;if(tag)throw Object.assign(Error('exists'),{status:422});tag=body.sha;return {object:{type:'commit',sha:tag}};}
  if(path.startsWith('/git/ref/tags/')){if(!tag)throw Object.assign(Error('missing'),{status:404});return {object:{type:'commit',sha:tag}};}
  if(method==='GET'&&path.startsWith('/releases/tags/')){if(!release)throw Object.assign(Error('missing'),{status:404});return release;}
  if(method==='POST'&&path==='/releases'){assert.equal(body.draft,true,'never publish before protected exact tag validation');release={id:8,tag_name:body.tag_name,draft:true,prerelease:false};return release;}
  if(method==='PATCH'&&path==='/releases/8'){assert.equal(tag,commit);assert.equal(protectedTags,true);release={...release,draft:body.draft};return release;}
  assert.fail(`Unexpected API request ${method} ${path}`);
 };
 return {api,calls};
}
test('a concurrent wrong-SHA tag cannot publish any release',async()=>{
 const f=fixture({race:true});await assert.rejects(publishRelease(input,f.api));assert.equal(f.calls.some(c=>c.path==='/releases'||c.method==='PATCH'),false);
});
test('protected exact tag is created before draft creation and final publication',async()=>{
 const f=fixture();assert.equal((await publishRelease(input,f.api)).status,'published');
 assert.ok(f.calls.findIndex(c=>c.path==='/git/refs')<f.calls.findIndex(c=>c.path==='/releases'));
});
test('missing tag immutability refuses all mutations',async()=>{
 const f=fixture({protectedTags:false});await assert.rejects(publishRelease(input,f.api));assert.ok(f.calls.every(c=>c.method==='GET'));
});
test('disabled or bypassable tag protection cannot authorize publication',async()=>{
 for(const ruleOverride of [{...rule,enforcement:'disabled'},{...rule,bypass_actors:[{actor_id:5,actor_type:'RepositoryRole',bypass_mode:'always'}]},{...rule,conditions:{ref_name:{include:['refs/tags/v*'],exclude:['refs/tags/v0.7.0']}}}]){
  const f=fixture({ruleOverride});await assert.rejects(publishRelease(input,f.api));assert.ok(f.calls.every(c=>c.method==='GET'));
 }
});
test('contents-only workflow credentials use the admin-attested policy revision when bypass actors are hidden',async()=>{
 const hidden={...rule};delete hidden.bypass_actors;
 assert.equal((await publishRelease(input,fixture({ruleOverride:hidden}).api)).status,'published');
 const f=fixture({ruleOverride:{...hidden,updated_at:'2026-12-11T01:00:50.048Z'}});
 await assert.rejects(publishRelease(input,f.api));assert.ok(f.calls.every(c=>c.method==='GET'));
});
test('same-SHA interrupted drafts resume and published releases are not duplicated',async()=>{
 for(const existingPublished of [false,true]){const f=fixture({existingDraft:!existingPublished,existingPublished});const result=await publishRelease(input,f.api);assert.equal(result.status,existingPublished?'current':'published');assert.equal(f.calls.some(c=>c.path==='/releases'),false);}
});
test('non-main, mismatched, prerelease or unsafe inputs are rejected without API access',async()=>{
 for(const changes of [{ref:'refs/heads/dev'},{version:'0.8.0'},{tag:'v0.7.0-beta.1'},{tag:'v0.7.0;echo unsafe'},{commit:'not-sha'}]){let calls=0;await assert.rejects(publishRelease({...input,...changes},async()=>{calls++;return {};}));assert.equal(calls,0);}
});
test('an incomplete or changed package cannot publish the draft',async()=>{
 const f=fixture();
 await assert.rejects(publishRelease(input,f.api,async()=>{throw Error('asset mismatch');}),/asset mismatch/);
 assert.ok(!f.calls.some(c=>c.method==='PATCH'));
});
test('the attested ruleset time is identical across GitHub UTC offsets',async()=>{
 const updated_at='2026-12-11T00:00:50.048Z';
 const same=fixture({ruleOverride:{...rule,updated_at:'2026-12-11T08:00:50.048+08:00'}});
 assert.equal((await publishRelease({...input,policy:{...policy,updated_at}},same.api)).status,'published');
 const changed=fixture({ruleOverride:{...rule,updated_at:'2026-12-11T08:00:50.049+08:00'}});
 await assert.rejects(publishRelease({...input,policy:{...policy,updated_at}},changed.api));
});
