import {existsSync,lstatSync,readFileSync} from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { UnionError } from './errors.js';

// Shared request leases drain before the updater takes an exclusive lease across restart/recovery.
export function maintenanceLease(stateDirectory: string, exclusive = false): DatabaseSync {
  const database = new DatabaseSync(path.join(stateDirectory, 'maintenance.sqlite'));
  try {
    database.exec(exclusive ? 'BEGIN EXCLUSIVE' : 'BEGIN; SELECT count(*) FROM sqlite_schema;');
    return database;
  } catch (error) {
    database.close();
    if ([5, 6].includes((error as { errcode?: number }).errcode ?? 0)) {
      throw new UnionError('UPDATE_IN_PROGRESS', 'An update is draining or restarting this runtime; retry after maintenance finishes.');
    }
    throw error;
  }
}

export function requireIdleWork(data:string,checkJob=true){
  const dashboard=path.join(data,'dashboard');
  const configured=process.env.UNION_MCP_WORK_DB;
  const marker=path.join(dashboard,'custom-work.path');
  if(existsSync(dashboard)&&lstatSync(dashboard).isSymbolicLink())throw Error('Shared work directory');
  if(existsSync(marker)&&(lstatSync(marker).isSymbolicLink()||!configured||
    readFileSync(marker,'utf8')!==JSON.stringify({unionWork:path.resolve(configured)})))throw Error('Work database configuration differs.');
  if(configured){
    if(!path.isAbsolute(configured)||!existsSync(configured))throw Error('Work database not found.');
    checkDatabase(configured);
  }
  const job=path.join(dashboard,'update-job.json');
  if(checkJob&&existsSync(job)&&['running','unknown','rollback_failed'].includes(JSON.parse(readFileSync(job,'utf8')).status))
    throw Error('Previous maintenance requires attention');
  const file=path.join(dashboard,'work.sqlite');
  if(!existsSync(file))return;
  checkDatabase(file);
}
function checkDatabase(file:string){
  for(let p=path.resolve(file);;p=path.dirname(p)){
    if(lstatSync(p).isSymbolicLink())throw Error('Shared work directory');
    if(path.dirname(p)===p)break;
  }
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    if(db.prepare("SELECT 1 FROM tasks WHERE status IN ('running','queued','waiting') LIMIT 1").get())
      throw Error('Active work prevents maintenance.');
  }finally{db.close();}
}
