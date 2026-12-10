import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeRequest,describeRequest} from '../dist/dashboard-request-summary.js';
import {sanitizeRequestPreviews} from '../dist/telemetry-display-redact.js';

test('request summaries preserve command and result information while separating generated identifiers',()=>{
 const summary=summarizeRequest(JSON.stringify({context_id:'private-context',operation_id:'private-operation',execution:{kind:'program',executable:'node',args:['worker.mjs','--check']},cwd:'C:/project'}),JSON.stringify({job_id:'private-job',status:'completed',exit_code:0,stdout:'All checks passed',nested:{request_id:'private-request'}}));
 assert.match(JSON.stringify(summary.parameters),/node/);assert.match(JSON.stringify(summary.parameters),/worker.mjs/);
 assert.match(JSON.stringify(summary.results),/All checks passed/);assert.ok(!JSON.stringify(summary).includes('private-'));
});
test('mixed text and structured content get readable summaries without raw JSON or duplicate identifiers',()=>{
 const summary=summarizeRequest('{}',JSON.stringify({content:[{type:'text',text:JSON.stringify({context_id:'hidden-id',message:'Finished',count:3})}],isError:false}));
 assert.match(JSON.stringify(summary.results),/Finished/);assert.ok(!JSON.stringify(summary).includes('hidden-id'));
 assert.ok(summary.results.every(row=>row.value.length<=1200));
});
test('partial JSON and pathological nested previews remain bounded and do not leak partial identifier blocks',()=>{
 const partial=summarizeRequest('{"context_id":"hidden-id",','plain output');
 assert.ok(!JSON.stringify(partial).includes('hidden-id'));assert.match(JSON.stringify(partial),/plain output/);
 const large=summarizeRequest(JSON.stringify({data:Array(1000).fill('x'.repeat(2000))}),JSON.stringify({nested:{a:{b:{c:{d:'value'}}}}}));
 assert.ok(large.parameters.length<=24);assert.ok(JSON.stringify(large).length<40000);
});

test('mixed MCP text and structured receipts deliver each semantic result only once',()=>{
 const receipt={closed:true,message:'工作階段已結束',tool:'task_close',context_id:'private-context'};
 const summary=summarizeRequest('{}',JSON.stringify({content:[{type:'text',text:JSON.stringify(receipt)}],structuredContent:receipt}));
 const matches=summary.results.filter(field=>field.value==='工作階段已結束');
 assert.equal(matches.length,1);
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
