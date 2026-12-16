import { GlassTabs } from './components/liquid-glass';
import { WorkView } from './work/WorkView';
import { Develop } from './develop/Develop';
import { languageState } from './i18n';
import type { WorkLocation } from './navigation';
import type { Session } from './work/data';
import { w } from './work/words';

export const workLabels = () => ({
  en: ['Messages','Development'], 'zh-TW': ['訊息','開發'], 'zh-CN': ['消息','开发'], ja: ['メッセージ','開発'],
})[languageState().resolved];

export function Workspace({location, open, ...common}: {
  location?: WorkLocation; open: (loc?: WorkLocation)=>void; session: Session;
  revision: number|null; onUnauthorized: ()=>void;
}) {
  const labels=workLabels();
  const develop=(task?:string)=>open({room:'',develop:true,task});
  const chat=(room:string)=>open(room?{room}:undefined);
  const key=location?.develop?'develop':'messages';
  return <div className="flex flex-col h-full min-w-0">
    <div className="flex justify-center py-1 shrink-0">
      <GlassTabs size="sm" aria-label={w('工作區')} value={key}
        options={[{value:'messages',label:labels[0]},{value:'develop',label:labels[1]}]}
        onValueChange={next=>{if(next!==key)next==='develop'?develop(common.session.get('lastDev') as string|undefined):chat(String(common.session.get('lastRoom')??''))}}/>
    </div>
    <div className="min-h-0 flex-1">
      {location?.develop?<Develop {...common} projectId={location.project} taskId={location.task} open={develop} chat={chat}/>:
        <WorkView {...common} location={location} open={open} develop={develop}/>}
    </div>
  </div>;
}
