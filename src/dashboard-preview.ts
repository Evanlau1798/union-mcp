import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { DashboardServerOptions } from './dashboard-server.js';

export type Preview = 'work' | 'onboarding';

// Parse the persisted marker on each launch. Service processes do not inherit the
// environment of the shell that extracted or initialized the preview.
export function previewMode(options:DashboardServerOptions):Preview|undefined{
  const root=path.resolve(options.artifactsRoot), dash=path.join(root,'dashboard');
  const marker=path.join(root,'isolated-preview'), setup=path.join(root,'onboarding-preview');
  const automation=path.join(root,'automation-preview');
  const onboarding=existsSync(setup),schedule=existsSync(automation);
  if(!schedule&&!onboarding&&!existsSync(marker))return;
  const port=String(options.port);
  const matches=(file:string,expected:string)=>path.resolve(file)===expected;
  const work=process.env.UNION_MCP_WORK_DB;
  if(!existsSync(marker)||!Number.isInteger(options.port)||options.port<1024||options.port>65535||options.port===28330||
      readFileSync(marker,'utf8').trim()!==port||onboarding&&readFileSync(setup,'utf8').trim()!==port||
      schedule&&(onboarding||readFileSync(automation,'utf8').trim()!==port)||
      !matches(options.authPath,path.join(dash,'auth.json'))||!matches(options.dbPath,path.join(dash,'telemetry.sqlite'))||
      !matches(options.managedServicesPath,path.join(dash,'managed-services.json'))||
      !matches(options.autostartPath,path.join(root,'union-autostart.json'))||
      work&&!matches(work,path.join(dash,'work.sqlite'))||
      options.trayStatusPath&&!matches(options.trayStatusPath,path.join(dash,'tray-status.json'))){
    throw Error('Invalid isolated preview configuration');
  }
  return onboarding?'onboarding':'work';
}

const workActions=new Set([
  '/api/activity/query','/api/work','/api/work/projects','/api/work/directories','/api/work/attachments','/api/work/events',
  '/api/work/away','/api/work/connections','/api/work/preferences','/api/work/attachment-policy','/api/auth/logout','/api/language',
  '/api/site-theme','/api/monitoring','/api/monitoring/clear','/api/version/check',
]);
const setupActions=new Set([
  '/api/connection-check','/api/tunnel-clients','/api/channels','/api/control/freeze','/api/downstream/disconnect',
  '/api/cloudflare/token','/api/cloudflare/inspect','/api/cloudflare/provision','/api/cloudflare/redirect-uri',
  '/api/cloudflare/gemini-client',
]);

export function previewAllows(mode:Preview|undefined,pathname:string,method:string){
  if(process.env.UNION_MCP_WORK_PREVIEW==='1')return workActions.has(pathname);
  if(mode==='work'&&method==='POST'&&/^\/api\/work\/automations(?:\/preview|\/control|\/sources|\/[a-f0-9-]{36}(?:\/actions)?)?$/.test(pathname))return true;
  if(!mode||workActions.has(pathname))return true;
  if(method==='POST'&&pathname==='/api/system/shutdown')return true;
  // Only a dedicated onboarding package may create or manage its own test channels.
  if(mode!=='onboarding')return false;
  if(method==='POST')return setupActions.has(pathname)||
    /^\/api\/channels\/[^/]+\/(pause|service\/(start|stop|restart))$/.test(pathname)||
    /^\/api\/jobs\/[^/]+\/cancel$/.test(pathname)||/^\/api\/contexts\/[^/]+\/close$/.test(pathname);
  if(method==='DELETE'&&pathname==='/api/cloudflare/token')return true;
  return (method==='PATCH'||method==='DELETE')&&/^\/api\/channels\/[^/]+$/.test(pathname);
}
