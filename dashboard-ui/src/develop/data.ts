import { useEffect, useState } from 'react';
import { request } from '../api';
import type { Feed, Task } from '../work/data';

export type Conversation = {
  compactable?:number;
  access?:'project'|'full';
  id:string; name:string; task_id:string; cwd:string; room_id:string; public_room_id?:string;
  pinned:number; archived:number; model?:string; effort?:string;
};
export type Turn = Task & {
  compact?:number;
  model?:string; effort?:string;
  access?:'project'|'full'; session_id?:string; started?:number; ended?:number; parent_id?:string; stop_requested?:boolean;
  delegation?:{ members:string[]; limit:number };
};
export type Pending = { id:number; session_id:string; text:string };
export type Approval = { id:string; task_id:string; summary:string };
export type Snapshot = Omit<NonNullable<Feed['data']>,'tasks'> & {
  tasks:Turn[]; sessions?:Conversation[]; queue?:Pending[]; nativeApprovals?:Approval[];
};
export type Project = {id:string;name:string;root:string;archived:boolean;registered?:boolean};
export type Projects = {projects:Project[];local:boolean;home:Project|null;default_access?:'project'|'full'};
export type Model = {model:string;efforts:string[];defaultEffort:string;isDefault:boolean};
export type ErrorHandler = (err:unknown)=>void;
export function active(task:Turn) {
  return !task.stop_requested && ['running','waiting','queued'].includes(task.status);
}

export function useResource<T>(url:string | undefined, error:ErrorHandler, revision=0) {
  const [result, set] = useState<{url:string;data?:T;error?:unknown}>();
  useEffect(() => {
    if (!url) { set(undefined); return; }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
    void request<T>(url,{signal}).then(data => {
      if (!controller.signal.aborted) set({url,data});
    }).catch(err => {
      if (controller.signal.aborted) return;
      set({url,error:err});
      error(err);
    });
    return () => controller.abort();
  },[url,error,revision]);
  return url && result?.url === url ? result : undefined;
}
