import { UnionError } from './errors.js';
import { cfErrorCodes, cfRequest, CloudflareDiagnostic, type FetchLike } from './dashboard-cloudflare-token.js';

const stages = {
  access_app:'Cloudflare Access application', oauth:'Cloudflare OAuth configuration',
  access_policy:'Cloudflare Access policy', tunnel:'Cloudflare Tunnel creation',
  tunnel_config:'Cloudflare Tunnel configuration', tunnel_token:'Cloudflare Tunnel credential retrieval',
  dns:'Cloudflare DNS record', local_channel:'local channel save',
};
export type ProvisionStage=keyof typeof stages;
const messages={
  access_identity_missing:'Cloudflare Access app missing ID or AUD tag.',
  oauth_rejected:'Cloudflare rejected all supported Managed OAuth redirect URI configurations.',
  tunnel_identity_missing:'Cloudflare Tunnel creation did not return an ID.',
  tunnel_token_invalid:'Cloudflare returned an invalid tunnel token.',
  dns_identity_missing:'Cloudflare DNS CNAME creation did not return an ID.',
};
type CfReason=keyof typeof messages;
export function cfProvisionError(reason:CfReason):UnionError {
  return new UnionError('CF_UPSTREAM',messages[reason],{cf_reason:reason});
}
const knownCodes=new Set(['CF_UPSTREAM','CF_FORBIDDEN','CF_UNAUTHORIZED','CF_LOCAL_SAVE_FAILED','INVALID_ARGUMENT',
  'INVALID_CONFIG','INVALID_PATH','CONFIG_ROLLBACK_FAILED','INTERNAL_ERROR','UNSUPPORTED_CAPABILITY',
  'PORT_CONFLICT','SLUG_IN_USE','HOST_IN_USE','CLIENT_REQUIRED','CHANNEL_BUSY','UNSAFE_PORT']);
function publicCause(err:unknown,stage:ProvisionStage){
  const typed=err instanceof UnionError?err:undefined;
  const original_code=typed&&knownCodes.has(typed.code)?typed.code:stage==='local_channel'?'CF_LOCAL_SAVE_FAILED':'CF_UPSTREAM';
  const raw=typed?.details??{}, reason=typeof raw.cf_reason==='string'?raw.cf_reason:'';
  const original_type=reason==='request_failed'?'request_failed':typed?'reported_error':stage==='local_channel'?'local_save_failed':'request_failed';
  const status=raw.http_status,original_http_status=typeof status==='number'&&Number.isInteger(status)&&status>=100&&status<=599?status:null;
  const codes=Array.isArray(raw.cf_error_codes)?cfErrorCodes(raw.cf_error_codes.slice(0,32).map(code=>({code}))):[];
  const detail={original_code,original_stage:stage,original_type,original_http_status,original_cf_error_codes:codes};
  // Never interpolate arbitrary UnionError.message/details or an exception's cause.
  const explanation=original_code==='CF_UNAUTHORIZED'?'API token was rejected':
    original_code==='CF_FORBIDDEN'?'API token lacks required permissions':
      Object.hasOwn(messages,reason)?messages[reason as CfReason]:
      original_type==='request_failed'?'request failed or timed out':'failed ('+original_code+')';
  const message=stages[stage]+': '+explanation+(original_http_status===null?'':' (HTTP '+original_http_status+')')+
    (codes.length?' Cloudflare error codes: '+codes.join(', '):'')+'.';
  return {detail,message};
}

/** Compensate only resources created by this call, in reverse order; never retry an uncertain mutation. */
export async function compensateCloudflare(fetchImpl:FetchLike, token:string, err:unknown, stage:ProvisionStage,
  resources: readonly {kind:string;id?:string;route:string}[]):Promise<never> {
  const {detail,message}=publicCause(err,stage);
  const statusCode=detail.original_http_status;
  const uncertain=statusCode===408||(statusCode!==null&&statusCode>=500)||detail.original_type==='request_failed'||(statusCode!==null&&statusCode>=200&&statusCode<300)||
    (err instanceof UnionError && String(err.details.cf_reason).endsWith('_identity_missing'));
  const cleanup: {resource:string;id:string|null;unknown?:boolean;status:number|null;removed:boolean}[]=[];
  for (const {kind:resource,id,route} of resources) {
    if (!id) {
      if(resource===stage&&uncertain)cleanup.push({resource,id:null,status:statusCode,removed:false,unknown:true});
      continue;
    }
    try {
      const {status,data}=await cfRequest(fetchImpl,token,'DELETE',route);
      cleanup.push({resource,id,status,removed:status===404 || status>=200&&status<300&&data.success===true});
    } catch {cleanup.push({resource,id,status:null,removed:false});}
  }
  const remaining=cleanup.filter(r=>!r.removed);
  if(!remaining.length)throw new CloudflareDiagnostic(detail.original_code,message,{...detail,cleanup});
  throw new CloudflareDiagnostic('CF_CLEANUP_INCOMPLETE',message+' Inspect '+remaining.map(r=>r.resource+' '+(r.id??'ID unknown')+' ('+(r.status??'unknown')+')').join(', ')+
    ' in the selected Cloudflare account before retrying. Do not recreate the channel until cleanup is confirmed.',{...detail,cleanup});
}
