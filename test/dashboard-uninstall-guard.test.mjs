import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {once} from 'node:events';
import {createDashboardRoutes} from '../dist/dashboard-routes.js';

async function fixture(t,status='completed'){
  const calls=[];
  let available=true,fail=false;
  const api=createDashboardRoutes({
    auth:{getSession:()=>({csrfToken:'fixture'}),reauthenticate:()=>({ok:true})},
    port:()=>port,updates:{read:()=>({job:{status}})},shutdown(){},
    canSchedule:()=>available,
    uninstall:async remove=>{calls.push(remove);if(fail)throw Error('fixture');return {state:'accepted',uninstalling:true,remove_data:remove}},
  });
  const server=createServer((req,res)=>{
    api(req,res,new URL(req.url,origin)).catch(err=>{res.writeHead(err.code==='CHANNEL_BUSY'?409:500);res.end()});
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const port=server.address().port,origin='http://127.0.0.1:'+port;
  async function pending(remove_data){
    const arrived=once(server,'request');
    const req=request(origin+'/api/system/uninstall',{method:'POST',agent:false,headers:{origin,'x-union-csrf':'fixture','content-type':'application/json'}});
    const done=once(req,'response').then(([res])=>{res.resume();return res.statusCode});
    const body=JSON.stringify({password:'fixture',remove_data});
    req.write(body.slice(0,-1));
    await arrived;
    return ()=>{req.end('}');return done};
  }
  return {calls,pending,block:()=>{available=false},setFail:x=>{fail=x}};
}

test('overlapping remove and retain requests cannot both acquire the lifecycle lock',async t=>{
  const f=await fixture(t);
  const keep=await f.pending(false),remove=await f.pending(true);
  assert.equal(await keep(),202);
  assert.equal(await remove(),409);
  assert.deepEqual(f.calls,[false]);
});

test('a failed HTTP reply cannot unlock an accepted uninstall',async()=>{
  const {serveSystemUninstall}=await import('../dist/dashboard-uninstall.js');
  const {Readable}=await import('node:stream');
  let locked=false;
  await assert.rejects(serveSystemUninstall(Readable.from([Buffer.from('{"password":"fixture"}')]),
    {writeHead(){throw Error('broken response')}},{
      remote:false,busy:()=>locked,confirmPassword:()=>true,uninstall:async()=>({}),
      markLifecycleBusy:()=>{locked=true},clearLifecycleBusy:()=>{locked=false},shutdown(){},
    }),/broken response/);
  assert.equal(locked,true);
});
for(const status of ['running','unknown','rollback_failed']){
  test('uninstall refuses update state '+status,async t=>{
    const f=await fixture(t,status);
    assert.equal(await (await f.pending(true))(),409);
    assert.deepEqual(f.calls,[]);
  });
}
test('recheck maintenance after receiving the body',async t=>{
  const f=await fixture(t),finish=await f.pending(true);
  f.block();
  assert.equal(await finish(),409);
  assert.deepEqual(f.calls,[]);
});
test('omitted flag retains data, explicit delete after failed start still works',async t=>{
  const f=await fixture(t);
  f.setFail(true);
  assert.equal(await (await f.pending())(),500);
  f.setFail(false);
  assert.equal(await (await f.pending(true))(),202);
  assert.deepEqual(f.calls,[false,true]);
});
