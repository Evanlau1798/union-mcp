import { useCallback, useState } from 'react';
import { ApiError } from '../api';
import { w } from '../work/words';
import { useResource, type ErrorHandler, type Model } from './data';
import { d } from './labels';

type Catalog = {status:'ready'|'signed_out'|'unavailable'; models:Model[]};

export function useLocalModels(enabled:boolean, error:ErrorHandler) {
  const onError=useCallback((err:unknown)=>{
    if (err instanceof ApiError && err.status===401) error(err);
  },[error]);
  const [revision,retry]=useState(0);
  const result=useResource<Catalog>(enabled?'/api/work/models':undefined,onError,revision);
  const status=result ? result.data?.status??'unavailable' : 'loading';
  const login=status==='signed_out';
  const notice=!enabled || status==='ready'?null:<div role="status" className="dev-notice">
    {status==='loading'?w('載入中'):<>
      <p>{d(login?'登入提示':'連線提示')}</p>
      <a className="wk-link" target="_blank" rel="noopener noreferrer"
        href={login?'https://developers.openai.com/codex/auth/':'https://developers.openai.com/codex/cli/'}>
        {w(login?'登入指南':'安裝指南')} ↗
      </a>
      <button type="button" className="wk-link" onClick={()=>retry(n=>n+1)}>{d('重試')}</button>
    </>}
  </div>;
  return {status,models:result?.data?.models,notice} as const;
}
