import { useRef, useState } from 'react';
import { channelScope,platformIds } from '../../../src/channel-impact';
import type { ChannelView } from '@/types';
import { languageState,t } from '@/i18n';
import { onboardingPreview } from '@/features';
import { label } from '@/onboarding/words';
import {platformNames,title,type Platform} from '@/onboarding/flow';
import {
  createConfirm, GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogDescription, GlassDialogFooter, GlassDialogTitle,
} from './liquid-glass/glass-dialog';

type Action='restart'|'stop'|'start'|'resume'|'pause'|'delete';
const text={
  'zh-TW':['也可能影響其他使用這條連線的用戶端。','受影響的平台','連線已變更，請取消後重新確認。','啟動後，使用這條連線的 AI 將可再次連入。','重新啟動時，這條連線的服務會暫時中斷。','恢復後，將再次接受這條連線的工具請求。'],
  'zh-CN':['也可能影响使用此连接的其他客户端。','受影响的平台','连接已更改，请取消后重新确认。','启动后，使用此连接的 AI 将能重新连接。','重启时，此连接的服务将暂时中断。','恢复后，将再次接受此连接的工具请求。'],
  en:['Other clients using this connection may also be affected.','Affected platforms','Connection changed. Cancel and review it again.','AI clients can reconnect when the service starts.','Restarting briefly disconnects clients on this connection.','This connection will accept tool requests again.'],
  ja:['同じ接続を使う他のクライアントにも影響する可能性があります。','影響を受けるサービス','接続が変更されました。キャンセルして再確認してください。','起動すると、この接続を使う AI が再接続できるようになります。','再起動中、この接続は一時的に中断します。','この接続からのツールのリクエストを再び受け付けます。'],
} as const;

export function namesFor(ch:ChannelView){
  return platformIds(ch).filter(p=>Object.hasOwn(platformNames,p)).map(p=>title(p as Platform));
}

export function useChannelImpact(channels?:ChannelView[]){
  const [confirm]=useState(()=>createConfirm());
  const [pending,set]=useState<{ch:ChannelView;action:Action}>();
  const waiting=useRef(false);
  const ask=async(id:string,action:Action)=>{
    const ch=channels?.find(c=>c.channel_id===id);
    if(!ch||waiting.current)return;
    waiting.current=true;
    set({ch,action});
    try{if(await confirm())return channelScope(ch);}
    finally{waiting.current=false;}
  };
  const {ch,action='stop'}=pending??{};
  const latest=ch&&channels?.find(c=>c.channel_id===ch.channel_id);
  const stale=!latest||!ch||channelScope(ch)!==channelScope(latest);
  const [others,affects,changed,start,restart,resume]=text[languageState().resolved];
  const impact={start,restart,resume,
    pause:t('熔斷後將持久阻擋該通道所有新工具呼叫，並立即取消進行中的背景工作，直到您手動恢復。'),
    stop:t('停止後，連接此通道的 AI 客戶端將中斷連線，直到您重新啟動服務。'),
    delete:onboardingPreview?label('previewRemove'):t('此操作會停止該通道對應的背景服務（如有）、將其移出開機自啟動設定，並從控制台清單刪除。'),
  }[action];
  const name={start:t('啟動服務'),stop:t('停止服務'),restart:t('重啟服務'),resume:t('恢復通道'),pause:t('暫停通道'),delete:t('移除通道')}[action];
  const platforms=ch?namesFor(ch).join(' · '):'';
  return {ask,dialog:<GlassDialog alert controller={confirm.controller}>
    <GlassDialogContent>
      <GlassDialogTitle>{name} · <bdi className="break-all">{ch?.name}</bdi></GlassDialogTitle>
      <GlassDialogDescription>{impact}
        {platforms&&<span className="mt-3 block font-medium">{affects} · {platforms}</span>}
        <span className="mt-2 block">{others}</span>
        {stale&&<span role="alert" className="block text-red-600 dark:text-red-300">{changed}</span>}
      </GlassDialogDescription>
      <GlassDialogFooter>
        <GlassDialogClose>{t('取消')}</GlassDialogClose>
        <GlassDialogClose disabled={stale} variant={action==='start'||action==='resume'?'solid':'destructive'} value="confirm">{name}</GlassDialogClose>
      </GlassDialogFooter>
    </GlassDialogContent>
  </GlassDialog>};
}
