import test from 'node:test';
import assert from 'node:assert/strict';
import { extractRequestSummary, redactPreview } from '../dist/telemetry-redact.js';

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
  assert.ok(result.preview.endsWith(' ...[TRUNCATED]'));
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
