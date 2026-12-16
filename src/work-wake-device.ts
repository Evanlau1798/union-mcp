import {createPublicKey,randomBytes,verify} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {WebSocket} from 'ws';
import {check,hash} from './work-data.js';

export function deviceSocket(db:DatabaseSync,ws:WebSocket,id:string,url:string,
  attach:(digest:string,renew:()=>boolean)=>void){
  const origin=new URL(url).origin;
  const find=db.prepare(`SELECT d.actor,d.public_key,d.code,d.deadline FROM work_wake_devices d
    JOIN work_wake w ON w.actor=d.actor JOIN work_connections c ON c.actor=d.actor
    WHERE d.id=? AND w.origin=? AND c.paired_at IS NOT NULL`);
  const device=find.get(id,origin);
  if(!device||(!device.public_key&&Number(device.deadline)<=Date.now())){ws.close(1008);return}
  // The short-lived session identifier is internal. Only this socket can use it.
  const digest=randomBytes(32).toString('hex');
  let expires=0,challenge='',deadline=0;
  let timeout:NodeJS.Timeout;
  function requestProof(){
    challenge=randomBytes(32).toString('hex');
    deadline=Date.now()+15000;
    timeout=setTimeout(()=>ws.close(1008),15000).unref();
    ws.send(JSON.stringify({challenge,pair:!expires&&!device!.public_key}));
  }
  function renew(){
    if(Date.now()<expires-600000)return false;
    if(!challenge)requestProof();
    return true;
  }
  ws.once('close',()=>clearTimeout(timeout));
  ws.on('message',(bytes,binary)=>{
    try{
      check(ws.readyState===ws.OPEN&&!binary&&challenge&&Date.now()<deadline);
      const {key,signature,code}=JSON.parse(bytes.toString());
      check(typeof key==='string'&&/^[\w-]{43}$/.test(key)&&typeof signature==='string'&&/^[\w-]{86}$/.test(signature));
      const pub=createPublicKey({format:'jwk',key:{kty:'OKP',crv:'Ed25519',x:key}});
      const data=Buffer.from(['union-wake-v1',url,id,challenge].join('\n'));
      check(verify(null,data,pub,Buffer.from(signature,'base64url')));
      challenge='';
      clearTimeout(timeout);
      db.exec('BEGIN IMMEDIATE');
      try{
        const current=find.get(id,origin),now=Date.now();
        check(current&&now<deadline&&(!expires||now<expires));
        if(current.public_key)check(key===current.public_key&&code===undefined);
        else {
          check(typeof code==='string'&&hash(code)===current.code&&now<Number(current.deadline));
          db.prepare('UPDATE work_wake_devices SET public_key=?,paired_at=?,code=NULL,deadline=NULL WHERE id=?')
            .run(key,now,id);
        }
        check(db.prepare(`UPDATE work_wake SET digest=?,expires=?,live=? WHERE actor=?
          AND (?=0 OR digest=?)`).run(digest,now+3600000,now+10000,current.actor,expires,digest).changes);
        db.prepare('DELETE FROM work_wake_pending WHERE actor=? AND created<=?').run(current.actor,now-86400000);
        db.exec('COMMIT');
        const first=!expires;
        expires=now+3600000;
        ws.send(JSON.stringify({expires_at:expires}));
        if(first)attach(digest,renew);
      }finally{if(db.isTransaction)db.exec('ROLLBACK')}
    }catch{ws.close(1008)}
  });
  requestProof();
}
