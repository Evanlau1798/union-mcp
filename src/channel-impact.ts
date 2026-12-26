import type {ChannelRecord} from './telemetry-types.js';

type Impact = Pick<ChannelRecord,'channel_id'|'created_at'|'updated_at'|'name'|'managed'|'paused'|'config'> &
  { service_names:string[]; setup_checks?:{platform:string}[] };

export function platformIds(ch:Impact) {
  const initial=ch.config.onboarding_platform;
  return [...new Set([...(typeof initial==='string'?[initial]:[]),...(ch.setup_checks??[]).map(p=>p.platform)])].sort();
}

// Optimistic concurrency for confirmation dialogs, never an authorization token.
export function channelScope(ch:Impact) {
  return encodeURIComponent(JSON.stringify([ch.channel_id,ch.created_at,ch.updated_at,ch.name,ch.paused,
    ch.managed,ch.service_names,platformIds(ch)]));
}
