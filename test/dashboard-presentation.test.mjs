import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeRequest} from '../dist/dashboard-request-summary.js';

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
