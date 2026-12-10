import {redactStoredPreview,sanitizeRequestPreviews} from './telemetry-display-redact.js';
export type SummaryField={label:string;value:string};
const labels:Record<string,string>={execution:'執行',kind:'方式',executable:'程式',args:'參數',command:'指令',cwd:'工作目錄',path:'路徑',source:'來源',action:'動作',status:'狀態',exit_code:'結束代碼',stdout:'標準輸出',stderr:'錯誤輸出',message:'訊息',text:'內容',count:'數量',closed:'已關閉',isError:'工具錯誤',result:'結果',results:'結果',content:'內容',limit:'筆數',query:'查詢',pattern:'搜尋條件',bytes:'位元組',data:'資料'};
const identifier=/(?:^id$|(?:context|job|operation|request|session|thread|instance|project)[_-]?id$|^backend_instance$|cursor|revision$)/i;
function fields(raw:string|null):SummaryField[]{
  if(!raw)return [];
  if(raw.length>65536)return [{label:'內容',value:'預覽資料過長，請展開詳細資訊。'}];
  const out:SummaryField[]=[];
  const seen=new Set<string>();
  const add=(label:string,value:unknown)=>{const text=String(value).slice(0,1200),key=label+'\0'+text;if(out.length<24&&!seen.has(key)){seen.add(key);out.push({label,value:text});}};
  const walk=(value:unknown,key:string,depth:number)=>{
    if(identifier.test(key)||out.length>=24||value===null||value===undefined)return;
    const label=labels[key]??key.replaceAll('_',' ');
    if(typeof value==='string'){
      const trimmed=value.trim();
      if(/^[{[]/.test(trimmed)){
        try{walk(JSON.parse(trimmed),key,depth+1);return;}catch{add(label,'預覽資料不完整，請展開詳細資訊。');return;}
      }
      add(label,value);return;
    }
    if(typeof value==='number'||typeof value==='boolean'){add(label,value);return;}
    if(depth>=5){add(label,'較深層內容請展開詳細資訊。');return;}
    if(Array.isArray(value)){
      if(value.every(v=>typeof v==='string'||typeof v==='number'))add(label,value.slice(0,12).join(' · '));
      else for(const item of value.slice(0,12))walk(item,key,depth+1);
      return;
    }
    if(typeof value==='object')for(const [name,item] of Object.entries(value)){
      if(name==='type'&&('text' in value))continue;
      walk(item,name,depth+1);
    }
  };
  let value:unknown;
  try{value=JSON.parse(raw);}catch{value=raw;}
  walk(value,'content',0);return out;
}
export function summarizeRequest(argumentsPreview:string|null,resultPreview:string|null):{parameters:SummaryField[];results:SummaryField[]} {
  return {parameters:fields(redactStoredPreview(argumentsPreview)),results:fields(redactStoredPreview(resultPreview))};
}

export type RequestDescriptionInput={tool:string;action:string|null;args_preview:string;result_preview:string|null;target_summary:string|null;status:string;error_code?:string|null};
const actionNames:Record<string,string>={task_close:'結束工作階段',context:'建立工作階段',read:'讀取檔案',search:'搜尋',write:'寫入檔案',edit:'編輯檔案',discover:'查詢工具與文件',codex_list:'列出 Codex 對話',codex_status:'查詢 Codex 狀態'};
export function describeRequest(request:RequestDescriptionInput):{command:string;response:string}{
  request=sanitizeRequestPreviews(request);
  const summary=summarizeRequest(request.args_preview,request.result_preview);
  let args:Record<string,unknown>={};
  try{if(request.args_preview.length<=65536){const value=JSON.parse(request.args_preview);if(value&&typeof value==='object'&&!Array.isArray(value))args=value;}}catch{}
  const execution=args.execution&&typeof args.execution==='object'?args.execution as Record<string,unknown>:args;
  const executable=typeof execution.executable==='string'?execution.executable:'';
  const argv=Array.isArray(execution.args)?execution.args.filter((a):a is string=>typeof a==='string').slice(0,24):[];
  const direct=typeof execution.command==='string'?execution.command:'';
  const target=request.target_summary&&!/^[{[]/.test(request.target_summary.trim())?request.target_summary:'';
  const parameters=summary.parameters.filter(f=>!['方式','狀態','工具錯誤','tool','timeout ms','yield time ms'].includes(f.label));
  const command=request.tool==='task_close'?actionNames.task_close:
    executable?[executable,...argv.map(a=>/\s/.test(a)?JSON.stringify(a):a)].join(' '):
    direct||target||parameters.slice(0,4).map(f=>`${f.label}：${f.value}`).join(' · ')||actionNames[request.tool]||request.action||request.tool;
  const meaningful=summary.results.filter(f=>['標準輸出','錯誤輸出','訊息','內容','結果','summary','answer'].includes(f.label)&&f.value.trim());
  const unique=[...new Set(meaningful.map(f=>f.value))];
  let response=unique.join('\n');
  if(!response&&request.tool==='task_close'&&summary.results.some(f=>f.label==='已關閉'&&f.value==='true'))response='工作階段已結束';
  if(!response){const useful=summary.results.filter(f=>!['tool','方式','狀態','工具錯誤','action'].includes(f.label));response=useful.slice(0,4).map(f=>`${f.label}：${f.value}`).join(' · ');}
  if(!response)response=request.status==='running'?'執行中':request.status==='completed'?'已完成':request.error_code||'尚無回傳';
  return {command:command.slice(0,1200),response:response.slice(0,2400)};
}
