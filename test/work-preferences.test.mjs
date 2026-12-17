import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {serveWork} from '../dist/dashboard-work.js';
import {WorkStore} from '../dist/work-store.js';

function preferences(t) {
  const store=new WorkStore(':memory:');
  t.after(()=>store.close());
  const url=new URL('http://localhost/api/work/preferences');
  return async (input,local=true)=>{
    const req=Readable.from(input ? [JSON.stringify(input)] : []);
    req.method=input ? 'PUT' : 'GET';
    let status,body;
    const res={writeHead(code){status=code},end(json){body=JSON.parse(json)}};
    const confirm=data=>{
      if(data.password==='test')return true;
      status=403;
      return false;
    };
    assert.ok(await serveWork(store,url,req,res,local,confirm));
    return {status,body};
  };
}

const base={default_access:'project',password:'test'};

test('Work preferences default to 10 and persist each reply limit including confirmed unlimited',async t=>{
  const call=preferences(t);
  assert.deepEqual((await call()).body,{local:true,default_access:'project',max_chain:10});
  for(const max_chain of [1,3,5,10,20,50,0,1]){
    const result=await call({...base,max_chain,...(max_chain===0 && {confirm_unlimited:true})});
    assert.deepEqual(result,{status:200,body:{local:true,default_access:'project',max_chain}});
    assert.deepEqual(await call(),result);
  }
});

test('Work preferences reject non-options and unconfirmed unlimited without changing access or limit',async t=>{
  const call=preferences(t);
  const before=await call();
  const input={...base,default_access:'full'};
  for(const max_chain of [2,4,9,51,100,101,-1,1.5,'5',null,undefined]){
    await assert.rejects(call({...input,max_chain,confirm_unlimited:true}),{code:'INVALID_ARGUMENT'});
  }
  for(const confirm_unlimited of [undefined,false,'true',1]){
    await assert.rejects(call({...input,max_chain:0,confirm_unlimited}),{code:'INVALID_ARGUMENT'});
  }
  assert.deepEqual(await call(),before);
});

test('Unlimited replies still require a local request and password verification',async t=>{
  const call=preferences(t);
  const input={...base,max_chain:0,confirm_unlimited:true};
  assert.equal((await call(input,false)).status,403);
  assert.equal((await call({...input,password:''})).status,403);
  assert.equal((await call()).body.max_chain,10);
});
