export type SummaryField={label:string;value:string};
const labels:Record<string,string>={execution:'執行',kind:'方式',executable:'程式',args:'參數',command:'指令',cwd:'工作目錄',path:'路徑',source:'來源',action:'動作',status:'狀態',exit_code:'結束代碼',stdout:'標準輸出',stderr:'錯誤輸出',message:'訊息',text:'內容',count:'數量',closed:'已關閉',isError:'工具錯誤',result:'結果',results:'結果',content:'內容',limit:'筆數',query:'查詢',pattern:'搜尋條件',bytes:'位元組',data:'資料'};
const identifier=/(?:^id$|(?:context|job|operation|request|session|thread|instance|project)[_-]?id$|^backend_instance$|cursor|revision$)/i;
function fields(raw:string|null):SummaryField[]{
  if(!raw)return [];
  if(raw.length>65536)return [{label:'內容',value:'預覽資料過長，請展開詳細資訊。'}];
  const out:SummaryField[]=[];
  const add=(label:string,value:unknown)=>{if(out.length<24)out.push({label,value:String(value).slice(0,1200)});};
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
  return {parameters:fields(argumentsPreview),results:fields(resultPreview)};
}
