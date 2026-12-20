import {redactStoredPreview,sanitizeRequestPreviews} from './telemetry-display-redact.js';
export type SummaryField={label:string;value:string; custom?:boolean; notice?:boolean};
const labels:Record<string,string>={execution:'執行',kind:'方式',executable:'程式',args:'參數',command:'指令',cwd:'工作目錄',path:'路徑',source:'來源',action:'動作',status:'狀態',exit_code:'結束代碼',stdout:'標準輸出',stderr:'錯誤輸出',message:'訊息',text:'內容',count:'數量',closed:'已關閉',isError:'工具錯誤',result:'結果',results:'結果',content:'內容',limit:'筆數',query:'查詢',pattern:'搜尋條件',bytes:'位元組',data:'資料'};
const identifier=/(?:^|[_-]|context|job|operation|request|session|thread|instance|project|snapshot|server|window|space|conversation|doc)ids?$|^backend_instance$|^process_generation$|sha256$|cursor|revision$/i;
function fields(raw:string|null):SummaryField[]{
  if(!raw)return [];
  if(raw.length>65536)return [{label:'內容',value:'預覽資料過長，請展開詳細資訊。',notice:true}];
  const out:SummaryField[]=[];
  const seen=new Set<string>();

  const walk=(value:unknown,key:string,depth:number)=>{
    if(key==='__truncated__'||identifier.test(key)||out.length>=24||value===null||value===undefined)return;
    const custom=!Object.hasOwn(labels,key);
    const label=custom?key.replaceAll('_',' '):labels[key];
    const add=(value:unknown, notice=false)=>{
      const text=String(value).slice(0,1200),id=label+'\0'+text;
      if(out.length<24&&!seen.has(id)){
        seen.add(id);
        out.push({label,value:text,...(custom?{custom:true}:{}),...(notice?{notice:true}:{})});
      }
    };
    if(typeof value==='string'){
      const trimmed=value.trim();
      if(/^\[(?:INCOMPLETE_PREVIEW|TRUNCATED|REDACTED(?:_[A-Z]+)*|OMITTED_[^\]]+|MAX_DEPTH|BUFFER:[^\]]+|CIRCULAR|UNSERIALIZABLE)\]$/.test(trimmed))return;
      if(/^[{[]/.test(trimmed)){
        try{walk(JSON.parse(trimmed),key,depth+1);return;}catch{return;}
      }
      add(value);return;
    }
    if(typeof value==='number'||typeof value==='boolean'){add(value);return;}
    if(depth>=5){add('較深層內容請展開詳細資訊。',true);return;}
    if(Array.isArray(value)){
      if(value.every(v=>typeof v==='string'||typeof v==='number'))add(value.slice(0,12).join(' · '));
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

export type RequestDescriptionInput={tool:string;action:string|null;args_preview:string;result_preview:string|null;target_summary:string|null;status:string;error_code?:string|null;response_bytes?:number};
const actionNames:Record<string,string>={task_close:'結束工作階段',context:'建立工作階段',read:'讀取檔案',search:'搜尋',write:'寫入檔案',edit:'編輯檔案',discover:'查詢工具與文件',codex_list:'列出 Codex 對話',codex_status:'查詢 Codex 狀態'};
export function previewNote(value: string | null) {
  if (!value) return '';
  if (value === '[TRUNCATED]' || value === '[OMITTED_OVERSIZED_PREVIEW]') return '預覽已截短';
  if (value === '[INCOMPLETE_PREVIEW]') return '無法解析預覽';
  if (/^\[REDACTED(?:_[A-Z]+)*\]$/.test(value)) return '敏感內容已隱藏';
  if (value.includes('"__truncated__"')) {
    try { if (JSON.parse(value)?.__truncated__ === true) return '預覽已截短'; } catch {}
  }
  return '';
}

type Fragment = string | {label:string};

function commandParts(request:RequestDescriptionInput, fields:SummaryField[]):Fragment[] {
  let args:Record<string,unknown>={};
  try{if(request.args_preview.length<=65536){const value=JSON.parse(request.args_preview);if(value&&typeof value==='object'&&!Array.isArray(value))args=value;}}catch{}
  const execution=args.execution&&typeof args.execution==='object'?args.execution as Record<string,unknown>:args;
  const executable=typeof execution.executable==='string'?execution.executable:'';
  const argv=Array.isArray(execution.args)?execution.args.filter((a):a is string=>typeof a==='string').slice(0,24):[];
  const direct=typeof execution.command==='string'?execution.command:'';
  // Only these telemetry targets contain plain paths or search terms. Other targets can embed routing IDs.
  let target:string | null | {label:string}=['search','write','edit'].includes(request.tool)?request.target_summary:'';
  if(request.tool==='read'){
    const source=args.source as {kind?:unknown;path?:unknown}|undefined;
    target=source?.kind==='file'&&typeof source.path==='string'?source.path:{label:'讀取文件'};
  }else if(request.tool==='discover'){
    target=typeof args.query==='string'?args.query:{label:actionNames.discover};
  }else if(request.tool==='mcp'){
    target=[args.tool_name,args.uri,args.name].find((v):v is string=>typeof v==='string'&&!!v)||request.action||'MCP';
  }else if(request.tool==='browser_use'||request.tool==='browser_use.run'){
    const page=args.target as {kind?:unknown;name?:unknown}|undefined;
    target=page?.kind==='new'&&typeof page.name==='string'?page.name:request.action||{label:'瀏覽器'};
    // Browser source may contain private form values. Only name recognised operations.
    if(typeof args.source==='string'){
      const methods=args.source.match(/\bpage\.(?:goto|snapshot|screenshot|click|fill|press|evaluate|reload|fetch|waitForSelector|waitForFunction|close|keyboard\.(?:type|press|paste|insertText))(?=\s*\()/g);
      target=methods?.slice(0,8).map(m=>m+'(…)').join(' → ')||{label:'瀏覽器操作'};
    }
  }else if(request.tool==='computer_use'){
    target=[typeof args.provider==='string'&&args.provider,request.action].filter(Boolean).join(' ')||{label:'桌面操作'};
  }
  const poll=request.tool==='job'&&request.action==='status';
  if(poll)return [{label:'查詢背景工作'}];
  if(request.tool==='task_close')return [{label:actionNames.task_close}];
  if(executable)return [[executable,...argv.map(a=>/\s/.test(a)?JSON.stringify(a):a)].join(' ')];
  if(direct)return [direct];
  if(target)return [target];
  const parameters=fields.filter(f=>!['方式','狀態','工具錯誤','tool','timeout ms','yield time ms'].includes(f.label));
  if(parameters.length)return parameters.slice(0,4).flatMap(({label,value,custom,notice},i):Fragment[]=>[
    i?' · ':'', custom?label:{label}, '：', notice?{label:value}:value,
  ]);
  return Object.hasOwn(actionNames,request.tool)?[{label:actionNames[request.tool]}]:[request.action||request.tool];
}

// Only mark generated UI labels, never commands, paths or tool output.
export function timelineSummary(input: RequestDescriptionInput) {
  const request=sanitizeRequestPreviews(input);
  const parts=commandParts(request,fields(redactStoredPreview(request.args_preview)));
  const offsets:[number,number][]=[];
  let text='';
  for(const part of parts){
    if(typeof part==='string')text+=part;
    else {
      const start=text.replace(/\s+/g,' ').trimStart().length;
      if(start+part.label.length<=320)offsets.push([start,start+part.label.length]);
      text+=part.label;
    }
  }
  return {command_summary:text.replace(/\s+/g,' ').trim().slice(0,320),command_labels:offsets.length?offsets:undefined};
}

export function describeRequest(request:RequestDescriptionInput,
  tr:(label:string, value?:number)=>string = (label, value) => value === undefined ? label : label.replace('{0}', String(value))):{command:string;response:string}{
  request=sanitizeRequestPreviews(request);
  const summary=summarizeRequest(request.args_preview,request.result_preview);
  const poll=request.tool==='job'&&request.action==='status';
  const command=commandParts(request,summary.parameters).map(part=>typeof part==='string'?part:tr(part.label)).join('');
  const meaningful=summary.results.filter(f=>['標準輸出','錯誤輸出','訊息','內容','結果','summary','answer'].includes(f.label)&&f.value.trim());
  const unique=[...new Set(meaningful.map(f=>f.notice?tr(f.value):f.value))];
  let response=unique.join('\n');
  if (request.error_code === 'WORK_DELIVERY_UNAVAILABLE') response=tr('請在查收訊息的同一個工作階段回覆。若已關閉，請先查閱原對話，確認尚未回覆再依訊息編號查收。');
  if(poll&&request.status==='completed'){
    const state=summary.results.find(f=>f.label==='狀態')?.value;
    const code=summary.results.find(f=>f.label==='結束代碼')?.value;
    const labels:Record<string,string>={queued:'排隊中',running:'執行中',completed:'已完成',failed:'失敗',cancelled:'已取消',aborted:'已中止',timed_out:'已逾時',orphaned:'失去連線',unknown:'狀態不明'};
    if(state)response=[Object.hasOwn(labels,state) ? tr(labels[state]) : state,code&&`${tr('結束代碼')} ${code}`,response].filter(Boolean).join(' · ');
  }
  if(!response&&request.tool==='read'&&request.status==='completed'){
    const start=summary.results.find(f=>f.label==='byte start')?.value;
    const end=summary.results.find(f=>f.label==='byte end')?.value;
    if(start!==undefined&&end!==undefined&&Number(end)>=Number(start))response=tr('讀取 {0} B',Number(end)-Number(start));
  }
  if(!response&&request.tool==='task_close'&&summary.results.some(f=>f.label==='已關閉'&&f.value==='true'))response=tr('工作階段已結束');
  if(!response){const useful=summary.results.filter(f=>!['tool','方式','狀態','工具錯誤','action'].includes(f.label));response=useful.slice(0,4).map(f=>`${f.custom?f.label:tr(f.label)}：${f.notice?tr(f.value):f.value}`).join(' · ');}
  if(!response)response=request.status==='running'?tr('執行中'):request.status==='completed'?tr('已完成'):request.error_code||tr('尚無回傳');
  const note=previewNote(request.result_preview);
  if(note){
    const bytes=request.response_bytes ?? 0;
    const size=bytes>=1024 ? Number((bytes/1024).toFixed(1))+' KiB' : bytes+' B';
    const suffix = bytes > 0 ? ` · ${tr('回傳')} ${size} · ${tr(note)}` : ` · ${tr(note)}`;
    response = response.slice(0, 2400 - suffix.length) + suffix;
  }
  return {command:command.slice(0,1200),response:response.slice(0,2400)};
}
