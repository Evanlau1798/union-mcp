import { useState } from 'react';
import { t, useLanguage } from '@/i18n';
import { label } from './words';

const examples = {
  'openai-workspace': ['workspaces',632,127],
  'chatgpt-add': ['pluginMenu',202,128],
  'chatgpt-tunnel': ['pluginTab',580,87],
  'cf-application': ['hostPhoto',712,69],
  'cf-name': ['cfName',600,84],
} as const;

const media = import.meta.glob<string>('./demos/*.mp4', {eager:true,query:'?url',import:'default'});
const steps = {
  tunnel: ['pickWorkspace','copyTunnelId','runtimeKey'],
  plugin: ['customServer','selectTunnel','connectPlugin'],
  access: ['setHostname','onlyOwner','addRedirect'],
} as const;
const guides:Partial<Record<keyof typeof examples,keyof typeof steps>> = {
  'openai-workspace': 'tunnel', 'chatgpt-tunnel': 'plugin', 'cf-application': 'access',
};

function Tutorial({src, guide}: {src:string; guide:keyof typeof steps}) {
  const [open, show] = useState(false);
  const [failed, fail] = useState(false);
  return <details className="setup-demo" onToggle={e => {
    show(e.currentTarget.open);
    if (!e.currentTarget.open) fail(false);
  }}>
    <summary>{label('demo')}</summary>
    {open && (failed ? <p role="status">{label('demoError')}</p> :
      <video controls muted playsInline src={src} aria-label={label('demo')}
        className="mt-1 aspect-video w-full rounded-xl bg-black" onError={()=>fail(true)} />)}
    {open && <ol className="mt-2 list-decimal space-y-1 ps-5 text-[15px] leading-normal text-(--text)">
      {steps[guide].map(key => <li key={key}>{label(key)}</li>)}
    </ol>}
  </details>;
}

export function StepExample({ name }: { name:keyof typeof examples }) {
  const [large, zoom] = useState(false);
  const [state, setState] = useState<'loading'|'ready'|'failed'>('loading');
  const [description,width,height] = examples[name];
  const { resolved } = useLanguage();
  const guide = guides[name];
  const src = guide && media['./demos/' + guide + '-' + resolved + '.mp4'];
  return <figure className="setup-example">
    {state === 'failed' ? <p className="flex flex-wrap items-center gap-x-3" role="status">
      {label('photoFailed')}
      <button type="button" className="setup-link" onClick={() => setState('loading')}>{t('重試')}</button>
    </p> : <div className="setup-picture relative" tabIndex={large ? 0 : undefined}>
      {state === 'loading' && <div className="absolute inset-0 grid place-items-center bg-(--wash) muted" role="status">{t('載入中…')}</div>}
      <button type="button" disabled={state !== 'ready'} aria-label={label(large ? 'shrink' : 'photo')} aria-expanded={large}
        onClick={()=>zoom(v=>!v)} style={{width:large ? Math.round(width * 1.4) : width}}>
        <img src={'/setup/' + name + '.png'} width={width} height={height} alt={label(description)}
          onLoad={()=>setState('ready')} onError={()=>setState('failed')} />
      </button>
    </div>}
    <figcaption className="muted">
      {large && <span className="block font-medium text-(--text)" role="status">{label('panImage')}</span>}
      {label(description)}
      {guide && src && <Tutorial key={src} guide={guide} src={src} />}
    </figcaption>
  </figure>;
}
