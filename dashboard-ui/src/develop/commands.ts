import {d} from './labels';
import {w} from '../work/words';

export type Command = {label:string;value:string;run?:()=>void};
export function workCommands(context:{
  file:boolean; running:boolean; local:boolean; attached:boolean;
  model:boolean; effort:boolean; existing:boolean;
  select:(target:string)=>void; status:()=>void; stop:()=>void; compact:()=>void;
  start:()=>void; inspect?:(panel:'diff'|'agents')=>void;
}) {
  const list:Command[]=[];
  const add=(name:string,label:string,run?:()=>void,value='')=>list.push({label:name+' · '+label,value,run});
  add('/status',w('status'),context.status);
  if(!context.running&&!context.attached)add('/compact',d('壓縮對話上下文'),context.compact);
  if(!context.running&&context.model)add('/model',d('模型'),()=>context.select('model'));
  if(context.effort)add('/effort',d('思考程度'),()=>context.select('effort'));
  if(context.local&&!context.running)add('/permissions',d('權限'),()=>context.select('access'));
  if(context.running)add('/stop',w('停止工作'),context.stop);
  if(context.existing){
    if(!context.attached)add('/new',d('新對話'),context.start);
    if(context.file)add('/diff',d('變更'),()=>context.inspect?.('diff'));
    add('/agent',w('成員'),()=>context.inspect?.('agents'));
  }
  add('/plan',d('擬定計畫'),undefined,d('擬定計畫')+' ');
  add('/review',d('檢查變更'),undefined,d('檢查變更')+' ');
  if(context.file)add('/file',d('參照檔案'),undefined,'/file ');
  add('/help',d('工作指令'),undefined,'/');
  return list;
}
