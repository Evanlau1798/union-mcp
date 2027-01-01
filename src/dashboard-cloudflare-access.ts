import {cfHttpError,cfRequest,type FetchLike} from './dashboard-cloudflare-token.js';
import {UnionError} from './errors.js';

const TEAM_DOMAIN = /^[a-z0-9-]+\.cloudflareaccess\.com$/i;
export async function lookupTeamDomain(fetchImpl: FetchLike, token: string, accountId: string): Promise<string | null> {
  const { status, data } = await cfRequest<{ auth_domain?: string }>(fetchImpl, token, 'GET', `/accounts/${accountId}/access/organizations`);
  if (status === 401 || status === 403) throw cfHttpError(status,data);
  if (status === 404) return null;
  if (status < 200 || status >= 300 || data.success !== true) throw cfHttpError(status,data,'Unable to inspect the Access organization');
  const domain = typeof data.result?.auth_domain === 'string' ? data.result.auth_domain.trim().toLowerCase() : '';
  return TEAM_DOMAIN.test(domain) ? domain : null;
}

type Row=Record<string,unknown>;
type Target={account:unknown;id:unknown;domain:string;issuer:string;aud:unknown};
const isAccount=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{32}$/i.test(v);
const isApp=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f-]{8,64}$/i.test(v);

// Manually configured channels do not necessarily carry Cloudflare IDs.
export async function accessAppRoute(target:Target,get:<T>(route:string)=>Promise<T>){
  const mismatch=():never=>{throw new UnionError('CF_NOT_FOUND','Recheck the selected Access application.')};
  let {account,id}=target;
  if(!account&&!id){
    const zones=await get<Array<{name:string;account:{id:string}}>>('/zones?status=active&per_page=50');
    const accounts=new Set(zones.filter(z=>target.domain.endsWith('.'+z.name)||target.domain===z.name).map(z=>z.account?.id));
    if(accounts.size!==1)return mismatch();
    account=[...accounts][0];
  }
  if(!isAccount(account))return mismatch();
  const root='/accounts/'+account+'/access';
  const org=await get<Row>(root+'/organizations');
  if(org.auth_domain!==target.issuer)return mismatch();
  if(!id){
    const matches=(await get<Row[]>(root+'/apps?per_page=100')).filter(a=>a.domain===target.domain&&a.aud===target.aud);
    if(matches.length!==1)return mismatch();
    id=matches[0].id;
  }
  if(!isApp(id))return mismatch();
  const route=root+'/apps/'+id;
  return {id,route};
}
