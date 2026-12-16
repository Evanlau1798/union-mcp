import test from 'node:test';
import assert from 'node:assert/strict';
import { extractRequestSummary, redactPreview } from '../dist/telemetry-redact.js';

test('ordinary previews and summaries redact embedded Work pairing tokens', () => {
  for (const prefix of ['uw_', 'uevt_', 'uwake_']) {
  const token = prefix + 'a'.repeat(64);
  assert(!redactPreview({ text: 'paste ' + token }).preview.includes(token));
  assert(!extractRequestSummary('search', { pattern: token }).targetSummary.includes(token));
  }
});

test('CLI credential flags redact paired and assigned values before telemetry persistence',()=>{
 const input={execution:{kind:'program',executable:'node',args:['worker.mjs','--password','SyntheticCredential#2026','--api-key=AssignedCredential#2026','-Token','PairedToken#2026','--path','safe.txt']}};
 const out=redactPreview(input).preview;
 for(const secret of ['SyntheticCredential#2026','AssignedCredential#2026','PairedToken#2026'])assert.ok(!out.includes(secret));
 assert.match(out,/safe\.txt/);assert.match(out,/REDACTED/);
 const embedded=redactPreview({text:JSON.stringify(input),command:'node --password "QuotedCredential#2026" --check',argv:['/api_key:WindowsCredential#2026']}).preview;
 for(const secret of ['SyntheticCredential#2026','AssignedCredential#2026','PairedToken#2026','QuotedCredential#2026','WindowsCredential#2026'])assert.ok(!embedded.includes(secret));
});

test('prefixed and repeatedly serialized JSON credentials are removed before ingestion',()=>{
 const payload={password:'PrefixedSecret#2026',api_key:'RepeatedSecret#2026'};
 for(const text of ['tool output: '+JSON.stringify(payload),JSON.stringify(JSON.stringify(payload)),'tool output: '+JSON.stringify(JSON.stringify(payload))]){
  const result=redactPreview({text}).preview;
  assert.doesNotMatch(result,/PrefixedSecret#2026|RepeatedSecret#2026/);
 }
});

test('escaped JSON keys and mixed legacy argv stay private',()=>{
 const text='tool output: {"p\\u0061ssword":"EscapedKeySecret#2026"}';
 const mixed={argv:['--password','MixedArraySecret#2026',{marker:true},'--safe','visible']};
 assert.doesNotMatch(redactPreview({text,...mixed}).preview,/EscapedKeySecret#2026|MixedArraySecret#2026/);
});
test('unparseable prefixed argv and inline private-key commands fail closed',()=>{
 const input={text:'tool output: {"args":["--password","PrefixedArgSecret#2026"]}',command:'node --private-key "PrivateKeySecret#2026"'};
 assert.doesNotMatch(redactPreview(input).preview,/PrefixedArgSecret#2026|PrivateKeySecret#2026/);
});
test('telemetry inspects only the bounded visible array prefix',()=>{
 let reads=0;const huge=new Proxy(Array(4096).fill('visible'),{get(target,key,receiver){if(/^\d+$/.test(String(key)))reads++;return Reflect.get(target,key,receiver);}});
 const result=redactPreview(huge);assert.ok(reads<=64,`only the visible array prefix may be read, got ${reads}`);assert.match(result.preview,/more items/);
});

test('redactPreview masks sensitive keys, bearer tokens, JWTs, API keys, and image blocks', () => {
  const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJlbWFpbCI6InVzZXJAZXhhbXBsZS5jb20ifQ.signaturePart123456';
  const payload = {
    token: 'plain-secret-token',
    nested: {
      api_key: 'should-hide',
      authorization: `Bearer superSecretValue123456`,
      note: `Header had Bearer abcDef123456 and ${jwt} and sk-proj_1234567890abcdef`,
    },
    content: [
      { type: 'image', mimeType: 'image/png', data: 'A'.repeat(4096) },
      { type: 'text', text: 'visible summary' },
    ],
  };

  const result = redactPreview(payload);
  assert.equal(result.hasImages, true);
  assert.equal(result.truncated, false);
  assert.doesNotMatch(result.preview, /plain-secret-token/);
  assert.doesNotMatch(result.preview, /should-hide/);
  assert.doesNotMatch(result.preview, /superSecretValue123456/);
  assert.doesNotMatch(result.preview, /abcDef123456/);
  assert.doesNotMatch(result.preview, /signaturePart123456/);
  assert.doesNotMatch(result.preview, /1234567890abcdef/);
  assert.match(result.preview, /\[REDACTED\]/);
  assert.match(result.preview, /\[REDACTED_JWT\]/);
  assert.match(result.preview, /\[REDACTED_KEY\]/);
  assert.match(result.preview, /"omitted":true/);
  assert.match(result.preview, /visible summary/);
});

test('redactPreview truncates multibyte UTF-8 cleanly within 4096 bytes', () => {
  const payload = { text: '繁體中文測試內容'.repeat(600) };
  const result = redactPreview(payload, 4096);
  assert.equal(result.truncated, true);
  assert.ok(Buffer.byteLength(result.preview, 'utf8') <= 4096);
  const compact=JSON.parse(result.preview);
  assert.ok(compact.text.startsWith('繁體中文測試內容'));
  assert.equal(compact.__truncated__,true);
  assert.equal(result.originalBytes,Buffer.byteLength(JSON.stringify(payload)));
  assert.equal(result.preview.includes('\uFFFD'), false);
});

test('extractRequestSummary extracts safe action, context, operation, and target summary', () => {
  const ctxSummary = extractRequestSummary('context', {
    action: 'open',
    cwd: 'C:\\repo\\demo',
    task: 'Inspect status',
  });
  assert.equal(ctxSummary.action, 'open');
  assert.equal(ctxSummary.targetSummary, 'C:\\repo\\demo | Inspect status');

  const mcpSummary = extractRequestSummary('mcp', {
    action: 'call',
    context_id: 'ctx_1',
    operation_id: 'op_1',
    server_id: 'unity',
    tool_name: 'get_scene',
  });
  assert.equal(mcpSummary.action, 'call');
  assert.equal(mcpSummary.contextId, 'ctx_1');
  assert.equal(mcpSummary.operationId, 'op_1');
  assert.equal(mcpSummary.targetSummary, 'unity / get_scene');

  const runSummary = extractRequestSummary('run', {
    context_id: 'ctx_2',
    operation_id: 'op_2',
    cwd: 'C:\\repo',
    execution: { kind: 'program', executable: 'node.exe', args: ['-v'] },
  });
  assert.equal(runSummary.targetSummary, 'node.exe @ C:\\repo');

  const searchSummary = extractRequestSummary('search', {
    context_id: 'ctx_2',
    path: 'C:\\repo\\src',
    pattern: 'UnionHost',
  });
  assert.equal(searchSummary.targetSummary, 'C:\\repo\\src /UnionHost/');
});

test('bounded receipts keep useful fields after long output and redact before shortening',()=>{
 const input={text:'結果 '.repeat(4000),password:'private-value',byte_start:10,byte_end:12010};
 const result=redactPreview(input);
 assert.doesNotMatch(result.preview,/private-value/);
 const parsed=JSON.parse(result.preview);
 assert.equal(parsed.byte_end,12010);
 assert.match(parsed.text,/結果/);
 const many=redactPreview({results:Array.from({length:60},()=>({message:"🪐".repeat(300)}))},512);
 assert.ok(Buffer.byteLength(many.preview)<=512);
 assert.ok(JSON.parse(many.preview).__truncated__);
});
