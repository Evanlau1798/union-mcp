// Shared by telemetry ingestion and the dashboard: no browser/Node-specific imports.
const sensitive=/token|secret|password|passwd|authorization|cookie|api[_-]?key|jwt|assertion|credential|private[_-]?key|passphrase/i;
const flag=/^(?:--?|\/)([\w.-]+)(?:[=:]([\s\S]*))?$/;
export function redactCliArgs(values:readonly unknown[]):unknown[]{
 let hide=false;
 return values.slice(0,64).map(value=>{
  if(hide){hide=false;return '[REDACTED]';}
  if(typeof value!=='string')return value;
  if(value.length>65536)return '[OMITTED_OVERSIZED_PREVIEW]';
  const match=flag.exec(value);
  if(match&&sensitive.test(match[1]!)){
   if(match[2]!==undefined)return value.slice(0,value.length-match[2].length)+'[REDACTED]';
   hide=true;return value;
  }
  return redactCliString(value);
 });
}
export function redactCliString(value:string):string{
 // Unparsed command/prose cannot safely identify the end of a secret; omit the whole text.
 for(const match of value.matchAll(/(?:^|[\s"'])(--?[\w.-]+|\/[\w.-]+)(?=[=:\s"'\\\],}]|$)/g)){
  if(!sensitive.test(match[1]!))continue;
  const standalone=flag.exec(value.trim());
  return standalone&&standalone[2]===undefined&&standalone[0]===value.trim()?value:'[REDACTED_SENSITIVE_COMMAND]';
 }
 if(/-----BEGIN (?:[A-Z ]* )?PRIVATE KEY-----/.test(value))return '[REDACTED_KEY]';
 return value.replace(/(?:uwake|upair)_[a-f0-9]{64}|UBOT(?:-[a-f0-9]{4}){3}/gi,'[REDACTED_KEY]');
}
function clean(value:unknown,depth=0):unknown{
 if(depth>=8)return '[MAX_DEPTH]';
 if(typeof value==='string'){
  if(value.length>65536)return '[OMITTED_OVERSIZED_PREVIEW]';
  if(/^\[(?:REDACTED(?:_[A-Z]+)*|INCOMPLETE_PREVIEW|TRUNCATED|OMITTED_OVERSIZED_PREVIEW|MAX_DEPTH)\]$/.test(value))return value;
  const trimmed=value.trim();
  if(/^[{["]/.test(trimmed)){
   try{return JSON.stringify(clean(JSON.parse(trimmed),depth+1));}catch{if(/^[{[]/.test(trimmed))return trimmed.endsWith(' ...[TRUNCATED]')?'[TRUNCATED]':'[INCOMPLETE_PREVIEW]';}
  }
  // Mixed prose/JSON cannot be parsed safely; omit it when any (also escaped) key is sensitive.
  const keys=value.replace(/\\+u([0-9a-f]{4})/gi,(_match,hex:string)=>String.fromCharCode(parseInt(hex,16)));
  for(const match of keys.matchAll(/["']([^"'\\\r\n]{1,128})\\*["']\s*:/g))if(sensitive.test(match[1]!))return '[REDACTED_SENSITIVE_TEXT]';
  return redactCliString(value).replace(/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,'Bearer [REDACTED]')
   .replace(/(?:uw|uevt)_[a-f0-9]{64}/gi,'[REDACTED_KEY]')
   .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,'[REDACTED_JWT]')
   .replace(/\b(?:sk|pk|rk|ghp|gho|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{12,}\b/g,'[REDACTED_KEY]');
 }
 if(Array.isArray(value)){
  return redactCliArgs(value).map(v=>clean(v,depth+1));
 }
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).slice(0,64).map(([key,item])=>[key,sensitive.test(key)?'[REDACTED]':clean(item,depth+1)]));
 return value;
}
export function redactStoredPreview(value:string|null):string|null{
 if(value===null)return null;
 if(value.length>65536)return '[OMITTED_OVERSIZED_PREVIEW]';
 try{return JSON.stringify(clean(JSON.parse(value)));}catch{return String(clean(value));}
}
export function sanitizeRequestPreviews<T extends {args_preview:string;result_preview:string|null;target_summary:string|null}>(request:T):T{
 return {...request,args_preview:redactStoredPreview(request.args_preview)!,result_preview:redactStoredPreview(request.result_preview),target_summary:request.target_summary===null?null:String(clean(request.target_summary))};
}
