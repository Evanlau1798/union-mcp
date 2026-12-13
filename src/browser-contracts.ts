import * as z from 'zod/v4';

export const browserGuides = ['guide:browser', 'guide:native-exec'];
const id = z.string().min(1).max(512);
const context_id = id;
const target = z.union([
  z.object({ kind: z.literal('new'), name: z.string().min(1).max(128).refine(name => name === name.trim()) }).strict(),
  z.object({ kind: z.literal('existing'), space_id: z.number().int().positive(), access: z.enum(['continue', 'claim', 'resume']).default('continue'), origin_operation_id: id.optional() }).strict(),
]);
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('guide'), context_id, inline: z.boolean().optional() }).strict(),
  z.object({
    action: z.literal('run'), context_id, target, provider_instance_id: id,
    operation_id: id.describe('For a new round copy next_operation_id from the guide or preceding completed round. Keep the original ID for recovery.'),
    source: z.string().min(1).max(65536).refine(source => source.trim().length > 0 && Buffer.byteLength(source) <= 65536),
    timeout_ms: z.number().int().min(100).max(120000).default(30000),
    yield_time_ms: z.number().int().min(0).max(30000).default(5000),
  }).strict(),
]);

export const imageHandling = 'For screenshots inspect result.content_items (ChatGPT Web) and result.content (MCP). Pass each type=image block to image(block) when available, outside the Ego script. Never print base64.';

export const browserTool = {
  description: 'For Ego, open context with include_guides:["guide:browser"], then request action="guide" with inline:true and read the complete installed guide returned in inline_documents. Use read for pending_document_ids. Run to execute user-authorized JavaScript through the supported task/Page API on one explicit TaskSpace. Browser work can read signed-in pages, navigate, fill forms, click, upload/download files, capture images and submit changes to remote services. Requires the installed guide, exact provider identity and operation ID. Native programs use run; browser source is limited to the supported TaskSpace interface. ' + imageHandling,
  schema, readOnly: false, destructive: true,
};
export type BrowserRequest = z.infer<typeof schema>;
export type BrowserRunRequest = Extract<BrowserRequest, { action: 'run' }>;
