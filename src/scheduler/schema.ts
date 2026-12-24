import * as z from 'zod/v4';
import {redactPreview} from '../telemetry-redact.js';
import {calendarSchema} from './calendar.js';

export const maxScheduleTime=253402300799999;
export const agentPermissionSchema=z.enum(['pause','resume','run','cancel','update','delete']);
export type AgentPermission=z.infer<typeof agentPermissionSchema>;
export const permissionsSchema=z.array(agentPermissionSchema).max(6)
  .refine(list=>new Set(list).size===list.length);

function safeText(s:string){
  if(s.includes('\0')||/union:\/\//i.test(s)||/(?:uw|uevt|uwake|upair)_[a-f0-9]{64}/i.test(s))return false;
  const prose=/^[0-9a-f]{12}$/i.test(s)||/^\[(?:running|failed|declined|unconfirmed|success)\b[^\]]*\] |^\[[^\]\n]+\]\(/.test(s);
  const out=String(JSON.parse(redactPreview(prose?'Work: '+s:s,128000).preview));
  return (prose?out.replace(/^Work: /,''):out)===s;
}

export const promptTextSchema=z.string().trim().min(1).max(2000).refine(safeText);
export const promptTitleSchema=z.string().trim().min(1).max(160).refine(safeText);

const proposal={
  title:promptTitleSchema,
  text:promptTextSchema,
  trigger:calendarSchema,
  limit:z.int().min(1).max(100),
  expires:z.int().positive().max(maxScheduleTime),
  misfire:z.enum(['latest','skip']).default('latest'),
};
const scoped={rule_id:z.uuid(),room_id:z.uuid().optional()};
const mutate={...scoped,operation_id:z.uuid(),expected_version:z.int().positive()};

export function buildScheduleSchema<T extends z.ZodRawShape>(extra:T){
  return z.union([
    z.strictObject({...extra,action:z.literal('preview'),room_id:z.uuid().optional(),trigger:calendarSchema,
      remaining:z.int().positive().optional(),expires:z.int().positive().max(maxScheduleTime).optional(),count:z.int().min(1).max(30).default(5)}),
    z.strictObject({...extra,action:z.literal('list'),room_id:z.uuid().optional(),limit:z.int().min(1).max(100).default(30),before:z.int().positive().optional()}),
    z.strictObject({...extra,action:z.literal('get'),...scoped}),
    z.strictObject({...extra,action:z.literal('history'),...scoped,limit:z.int().min(1).max(100).default(30),before:z.int().positive().optional()}),
    z.strictObject({...extra,action:z.literal('create'),operation_id:z.uuid(),room_id:z.uuid(),...proposal}),
    z.strictObject({...extra,action:z.literal('update'),...mutate,...proposal}),
    z.strictObject({...extra,action:z.literal('pause'),...mutate}),
    z.strictObject({...extra,action:z.literal('resume'),...mutate}),
    z.strictObject({...extra,action:z.literal('run'),...mutate}),
    z.strictObject({...extra,action:z.literal('cancel'),...mutate,run_id:z.uuid()}),
    z.strictObject({...extra,action:z.literal('delete'),...mutate}),
  ]);
}

export const scheduleInputSchema=buildScheduleSchema({});
