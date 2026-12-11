import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeRequest,describeRequest} from '../dist/dashboard-request-summary.js';
import {sanitizeRequestPreviews} from '../dist/telemetry-display-redact.js';
import {extractRequestSummary,redactPreview} from '../dist/telemetry-redact.js';

test('provider actions retain their readable target and leave machine IDs in details',()=>{
 for(const [tool,args,command] of [
  ['discover',{kind:'servers',id:'server_internal-42'},'查詢工具與文件'],
  ['discover',{kind:'tools',query:'list_files'},'list_files'],
  ['read',{source:{kind:'document',doc_id:'project:deadbeef0123456789'}},'讀取文件'],
  ['read',{source:{kind:'file',path:'C:/report.txt'}},'C:/report.txt'],
  ['mcp',{action:'call',server_id:'server_internal-42',tool_name:'list_files'},'list_files'],
  ['mcp',{action:'disconnect',server_id:'server_internal-42',instance_id:'instance_internal'},'disconnect'],
  ['computer_use',{action:'click',provider:'desktop',window_id:198734},'desktop click'],
  ['browser_use',{action:'run',target:{kind:'existing',space_id:'browser_space_42'}},'run'],
  ['browser_use',{action:'run',target:{kind:'new',name:'驗收頁面'}},'驗收頁面'],
  ['codex_status',{thread_id:'1234-abcd'},'查詢 Codex 狀態'],
 ]){
  const {action,targetSummary}=extractRequestSummary(tool,args);
  const display=describeRequest({tool,action,target_summary:targetSummary,status:'completed',args_preview:JSON.stringify(args),result_preview:JSON.stringify({doc_id:'project:deadbeef0123456789',server_id:'server_internal-42',window_id:198734,space_id:'browser_space_42'})});
  assert.deepEqual(display,{command,response:'已完成'});
 }
});

test('job polls summarize the job outcome without showing generated targets or process metadata',()=>{
 const poll={tool:'job',action:'status',status:'completed',target_summary:'job_123456789abcdef',args_preview:'{"action":"status","job_id":"job_123456789abcdef"}',result_preview:JSON.stringify({process_generation:'gen_abcdef',lifetime:'task',status:'failed',exit_code:2})};
 assert.deepEqual(describeRequest(poll),{command:'查詢背景工作',response:'失敗 · 結束代碼 2'});
 assert.equal(describeRequest({...poll,status:'error',result_preview:null,error_code:'JOB_NOT_FOUND'}).response,'JOB_NOT_FOUND');
 assert.equal(describeRequest({...poll,tool:'read',action:null,target_summary:'C:/test.txt',result_preview:'{"path":"C:/test.txt","text":"","sha256":"digest","byte_start":0,"byte_end":0}'}).response,'讀取 0 B');
});

test('request summaries preserve command and result information while separating generated identifiers',()=>{
 const summary=summarizeRequest(JSON.stringify({context_id:'private-context',operation_id:'private-operation',execution:{kind:'program',executable:'node',args:['worker.mjs','--check']},cwd:'C:/project'}),JSON.stringify({job_id:'private-job',status:'completed',exit_code:0,stdout:'All checks passed',nested:{request_id:'private-request'}}));
 assert.match(JSON.stringify(summary.parameters),/node/);assert.match(JSON.stringify(summary.parameters),/worker.mjs/);
 assert.match(JSON.stringify(summary.results),/All checks passed/);assert.ok(!JSON.stringify(summary).includes('private-'));
});
test('partial JSON and pathological nested previews remain bounded and do not leak partial identifier blocks',()=>{
 const partial=summarizeRequest('{"context_id":"hidden-id",','plain output');
 assert.ok(!JSON.stringify(partial).includes('hidden-id'));assert.match(JSON.stringify(partial),/plain output/);
 const large=summarizeRequest(JSON.stringify({data:Array(1000).fill('x'.repeat(2000))}),JSON.stringify({nested:{a:{b:{c:{d:'value'}}}}}));
 assert.ok(large.parameters.length<=24 && large.parameters.every(row=>row.value.length<=1200));assert.ok(JSON.stringify(large).length<40000);
});

test('mixed MCP text and structured receipts deliver each semantic result only once',()=>{
 const receipt={closed:true,message:'工作階段已結束',tool:'task_close',context_id:'private-context'};
 const summary=summarizeRequest('{}',JSON.stringify({content:[{type:'text',text:JSON.stringify({...receipt,count:3})}],structuredContent:receipt}));
 assert.ok(summary.results.some(field=>field.value==='3'));
 assert.equal(summary.results.filter(field=>field.value==='工作階段已結束').length,1);
 assert.doesNotMatch(JSON.stringify(summary.results),/private-context/);
});

test('compact request descriptions show commands and meaningful output rather than receipt scaffolding',()=>{
 const closed={closed:true,tool:'task_close',context_id:'private-context'};
 assert.deepEqual(describeRequest({tool:'task_close',action:null,status:'completed',target_summary:null,args_preview:JSON.stringify({context_id:'private-context'}),result_preview:JSON.stringify({content:[{type:'text',text:JSON.stringify(closed)}],structuredContent:closed})}),{command:'結束工作階段',response:'工作階段已結束'});
 const run=describeRequest({tool:'run',action:null,status:'completed',target_summary:null,args_preview:JSON.stringify({execution:{kind:'program',executable:'node',args:['worker.mjs','two words']}}),result_preview:JSON.stringify({stdout:'12 項通過',exit_code:0,job_id:'private-job'})});
 assert.equal(run.command,'node worker.mjs "two words"');assert.equal(run.response,'12 項通過');assert.ok(!JSON.stringify(run).includes('private-'));
});

test('legacy argv previews and shell targets cannot expose CLI credentials through humanized descriptions',()=>{
 const display=describeRequest({tool:'run',action:null,status:'completed',target_summary:'node --password "TargetCredential#2026"',args_preview:JSON.stringify({execution:{executable:'node',args:['--password','LegacyCredential#2026','--api-key=AssignedLegacy#2026','--path','safe.txt']}}),result_preview:'{}'});
 for(const secret of ['TargetCredential#2026','LegacyCredential#2026','AssignedLegacy#2026'])assert.ok(!JSON.stringify(display).includes(secret));
 assert.match(display.command,/safe\.txt/);
});

test('legacy prefixed and serialized sensitive JSON cannot leak through summaries, details or copies',()=>{
 const payload={password:'LegacyPrefixedSecret#2026',api_key:'LegacyRepeatedSecret#2026'};
 for(const text of ['tool output: '+JSON.stringify(payload),JSON.stringify(JSON.stringify(payload)),'tool output: '+JSON.stringify(JSON.stringify(payload))]){
  const request={tool:'run',action:null,status:'completed',target_summary:text,args_preview:JSON.stringify({text}),result_preview:JSON.stringify({stdout:text})};
  assert.doesNotMatch(JSON.stringify({display:describeRequest(request),detailAndCopy:sanitizeRequestPreviews(request)}),/LegacyPrefixedSecret#2026|LegacyRepeatedSecret#2026/);
 }
});

test('legacy escaped JSON keys and non-string argv elements do not bypass display redaction',()=>{
 const request={tool:'run',action:null,status:'completed',target_summary:'tool output: {"p\\u0061ssword":"LegacyEscapedSecret#2026"}',args_preview:JSON.stringify({argv:['--password','LegacyMixedSecret#2026',{marker:true},'--safe','visible']}),result_preview:null};
 const safe=sanitizeRequestPreviews(request);assert.doesNotMatch(JSON.stringify(safe),/LegacyEscapedSecret#2026|LegacyMixedSecret#2026/);assert.match(safe.args_preview,/visible/);
});
test('unparseable prefixed argument vectors are not exposed as legacy display text',()=>{
 const request={tool:'run',action:null,status:'completed',target_summary:'tool output: {"args":["--password","PrefixedArgSecret#2026"]}',args_preview:'{}',result_preview:null};
 assert.doesNotMatch(JSON.stringify(sanitizeRequestPreviews(request)),/PrefixedArgSecret#2026/);
});

test('incomplete receipts use size and outcome without exposing partial text or promising a full copy', () => {
 const item={tool:'read',action:null,status:'completed',target_summary:null,args_preview:'{}',response_bytes:8192,
   result_preview:'{"context_id":"hidden-id","text":"partial secret ...[TRUNCATED]'};
 const safe=sanitizeRequestPreviews(item);
 assert.doesNotMatch(JSON.stringify(safe),/hidden-id|partial secret/);
 assert.equal(describeRequest(safe).response,'已完成 · 回傳 8 KiB · 預覽已截短');
 assert.match(describeRequest({...item,status:'error',error_code:'NOT_FOUND'}).response,/NOT_FOUND/);
 assert.equal(describeRequest({...item,result_preview:JSON.stringify({message:'已讀取',text:'[INCOMPLETE_PREVIEW]'})}).response,'已讀取');
 assert.doesNotMatch(describeRequest({...item,result_preview:'[REDACTED]'}).response,/不完整|展開|REDACTED/);
});

test('bounded MCP text keeps nested JSON usable and leaves room for the truncation notice', () => {
 const item={tool:'mcp',action:'call',status:'completed',target_summary:null,args_preview:'{}'};
 const long='line '.repeat(2000);
 for(const data of [{content:[{type:'text',text:JSON.stringify({message:'ok '+long,password:'secret-value'})}]},
                    {stdout:'ok '+long,stderr:'err '+long}]){
  const result_preview=redactPreview(data).preview;
  const {response}=describeRequest({...item,result_preview});
  assert.ok(response.startsWith('ok '));
  assert.ok(response.length<=2400 && response.endsWith('預覽已截短'));
  assert.doesNotMatch(result_preview,/secret-value/);
 }
});
