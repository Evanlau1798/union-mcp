import {useEffect,useId,useLayoutEffect,useRef,useState,type KeyboardEvent} from 'react';
import {HugeiconsIcon} from '@hugeicons/react';
import {Search01Icon} from '@hugeicons/core-free-icons';
import {workEnabled} from '@/features';
import {t} from '@/i18n';
import type {OverviewSnapshot} from '@/types';
import {BotDiagnostics} from '@/work-admin/BotDiagnostics';
import {GlassButton,GlassInput,GlassSelect} from '../liquid-glass';
import {clear,type Criteria,type Query} from './query';
import {a} from './labels';
import './search.css';

const optics={shadow:.25};
type Section='quick'|'filters'|'commands';
type Command={name:string;tool:string};

export function Search({q,snapshot,sources}:{q:Query;snapshot:OverviewSnapshot;sources:Map<string,string>}){
  const {filter:f,data,update}=q;
  const ref=useRef<HTMLDivElement>(null);
  const id=useId();
  const [open,show]=useState(false);
  const [section,switchTo]=useState<Section>('quick');
  const [active,highlight]=useState('');
  const [recent,remember]=useState<Command[]>([]);
  const [limit,fit]=useState(330);
  const channels=new Map(snapshot.channels.map(c=>[c.channel_id,c.name]));
  const commands=new Map<string,Command>();
  for(const item of [...snapshot.recent_requests??[],...data?.requests??[]]){
    if(!channels.has(item.channel_id))channels.set(item.channel_id,item.channel_name);
    if(!item.tool||item.tool.length>128)continue;
    commands.set(item.tool,{tool:item.tool,name:item.tool});
    if(item.action){
      const name=item.tool+'.'+item.action;
      if(name.length<=256)commands.set(name,{tool:item.tool,name});
    }
  }
  if(f.channelId&&!channels.has(f.channelId))channels.set(f.channelId,f.channelId);
  const term=f.search.trim().toLowerCase();
  const results=recent.filter(c=>c.name.toLowerCase().includes(term))
    .sort((l,r)=>Number(r.name.toLowerCase().startsWith(term))-Number(l.name.toLowerCase().startsWith(term)));
  const index=results.findIndex(c=>c.name===active);
  const choices=section==='commands';
  const all=!q.custom&&!q.span;
  const filters=[
    {name:t('執行中'),on:f.status==='running',click:()=>update({status:f.status==='running'?'':'running'})},
    {name:t('異常'),on:f.status==='errors',click:()=>update({status:f.status==='errors'?'':'errors'})},
    ...(workEnabled?[{name:'Bots',on:f.bots,click:()=>update({bots:!f.bots})}]:[]),
    {name:t('慢請求'),on:f.slow,click:()=>update({slow:!f.slow})},
    {name:t('包含圖片'),on:f.images,click:()=>update({images:!f.images})},
    {name:t('輪詢'),on:f.showPolls,click:()=>update({showPolls:!f.showPolls})},
  ];
  const selected=filters.filter(c=>c.on);
  if(f.tool)selected.unshift({name:f.tool,on:true,click:()=>update({tool:''})});
  const filterCount=selected.length;
  const tabs:[Section,string][]=[['quick',a('常用搜尋')],['filters',a('篩選條件')+(filterCount?' '+filterCount:'')],['commands',a('指令')]];
  const presets:[string,number,Partial<Criteria>][]=[
    [a('近 5 分鐘的異常'),5,{status:'errors'}],
    [a('近 1 小時的慢請求'),60,{slow:true}],
    [a('近 24 小時的圖片'),1440,{images:true}],
  ];
  function begin(){
    if(open)return;
    remember([...commands.values()]);
    switchTo(term?'commands':'quick');
    highlight('');show(true);
  }
  function close(){
    show(false);highlight('');
  }
  function finish(){
    ref.current?.querySelector('input')?.focus({preventScroll:true});
    close();
  }
  function pick(c:Command){
    update({tool:c.tool,search:c.name===c.tool?'':c.name});
    finish();
  }
  function key(e:KeyboardEvent<HTMLInputElement>){
    if(e.nativeEvent.isComposing||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return;
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();begin();switchTo('commands');
      const list=open?results:[...commands.values()].filter(c=>c.name.toLowerCase().includes(term));
      if(!list.length)return;
      const next=e.key==='ArrowDown'?index+1:index<=0?list.length-1:index-1;
      highlight(list[next%list.length]?.name??'');
    }else if(open&&choices&&results.length&&(e.key==='Tab'&&(term||index>=0)||e.key==='Enter'&&index>=0)){
      e.preventDefault();pick(results[Math.max(index,0)]);
    }else if(e.key==='Enter')close();
    else if(e.key==='Backspace'&&!f.search)selected.at(-1)?.click();
  }
  useLayoutEffect(()=>{
    if(!open)return;
    const adjust=()=>{
      const view=window.visualViewport;
      const bottom=view?view.height+view.offsetTop:innerHeight;
      const top=ref.current!.querySelector('.act-search-menu')!.getBoundingClientRect().top;
      fit(Math.min(330,Math.max(104,bottom-top-24)));
    };
    adjust();
    const observer=new ResizeObserver(adjust);
    observer.observe(ref.current!.parentElement!);
    window.addEventListener('resize',adjust);
    window.visualViewport?.addEventListener('resize',adjust);
    return ()=>{
      observer.disconnect();
      window.removeEventListener('resize',adjust);
      window.visualViewport?.removeEventListener('resize',adjust);
    };
  },[open]);
  useLayoutEffect(()=>{
    if(open&&choices&&index>=0)document.getElementById(id+'-'+index)?.scrollIntoView({block:'nearest'});
  },[open,choices,index,id]);
  useEffect(()=>{
    if(!open)return;
    const outside=(e:Event)=>{if(e.target instanceof Node&&!ref.current?.contains(e.target))close();};
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('focusin',outside);
    return ()=>{
      document.removeEventListener('pointerdown',outside,true);
      document.removeEventListener('focusin',outside);
    };
  },[open]);
  return <div className="activity-search">
    <div className="traffic-search" ref={ref} onKeyDown={e=>{
      if(open&&e.key==='Escape'&&!e.nativeEvent.isComposing){e.preventDefault();e.stopPropagation();finish();}
    }}>
      <GlassInput type="search" aria-label={a('搜尋活動')} className="act-input" clearLabel={t('清除搜尋')}
        maxLength={256} optics={optics} title={a('搜尋已去敏的摘要與預覽，不含完整輸出。')}
        start={<><HugeiconsIcon icon={Search01Icon} className="size-4 shrink-0"/>
          {!!selected.length&&<span className="act-tokens">{selected.map(c=>
            <button type="button" key={c.name} aria-label={a('移除條件')+' '+c.name}
              onClick={c.click} title={c.name}><span>{c.name}</span> ×</button>)}</span>}</>}
        value={f.search} placeholder={selected.length?a('搜尋活動'):a('搜尋工具、指令或錯誤代碼')}
        role="combobox" autoComplete="off" aria-autocomplete="list" aria-expanded={open&&choices}
        aria-controls={open&&choices?id:undefined} aria-activedescendant={open&&choices&&index>=0?id+'-'+index:undefined}
        onFocus={begin} onClick={begin} onKeyDown={key}
        onValueChange={search=>{begin();switchTo(search?'commands':'quick');highlight('');update({search});}}/>
      {open&&<div className="act-search-menu" style={{maxHeight:limit}}>
        <div className="act-search-tabs">{tabs.map(([value,label])=>
          <button key={value} type="button" aria-pressed={value===section}
            onClick={()=>{
              switchTo(value);highlight('');
              if(value==='commands')ref.current?.querySelector('input')?.focus({preventScroll:true});
            }}>{label}</button>)}</div>
        {section==='quick'&&presets.map(([label,minutes,filter])=>
          <button className="act-choice" key={label} onClick={()=>{
            q.range(minutes);update({...clear(q.defaults.polls),channelId:f.channelId,...filter});finish();
          }}>{label}</button>)}
        {section==='filters'&&<div className="act-search-filters">
          {filters.map(c=><button key={c.name} aria-pressed={c.on} onClick={c.click}>
            {c.name}{c.name===t('輪詢')&&data?.polls?' '+data.polls:''}</button>)}
        </div>}
        {choices&&<div className="act-hint-row"><span>{a('最近使用的指令')}</span><span>{a('按 Tab 補全')}</span></div>}
        <div id={id} role="listbox" aria-label={a('指令')} hidden={!choices}>
          {choices&&results.map((c,i)=><button type="button" key={c.name} role="option" id={id+'-'+i}
            tabIndex={-1} className="act-choice" aria-selected={i===index} onClick={()=>pick(c)}>{c.name}</button>)}
        </div>
        {choices&&!results.length&&<p role="status" className="muted">{a('目前沒有符合的指令')}</p>}
        <div className="act-search-actions">
          <button className="act-link" onClick={()=>{q.range(all?q.liveLength:0);finish();}}>{all?a('回到即時'):a('查全部紀錄')}</button>
          {(f.search||selected.length>0||f.channelId)&&<button className="act-link" onClick={()=>{update(clear(q.defaults.polls));finish();}}>{a('清除條件')}</button>}
        </div>
      </div>}
    </div>
    <GlassSelect label={t('篩選通道')} hideLabel tempo="quick" className="act-source" value={f.channelId}
      options={[{value:'',label:t('全部通道')},...[...channels].map(([value,label])=>({value,label}))]}
      onValueChange={v=>update({channelId:v??''})}/>
    {workEnabled&&f.bots&&<BotDiagnostics rows={data?.requests??[]} names={sources}/>}
  </div>;
}
