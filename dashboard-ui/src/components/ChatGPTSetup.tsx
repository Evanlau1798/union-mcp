import { useEffect, useState } from 'react';
import logo from '../../public/union.svg?raw';
import { canExport, pluginArchive } from './chatgptArchive';
import { connectText as say } from './connectionCopy';
import { Switch } from './liquid-glass';

export function HistoryAccess({ checked, onChange, disabled, repair }: {
  checked?: boolean; onChange: (checked: boolean) => void; disabled: boolean; repair?: boolean;
}) {
  if (repair) return (
    <fieldset className="min-w-0 text-sm" disabled={disabled}>
      <legend>{say('historyConflict')}</legend>
      <div className="flex flex-wrap gap-x-4">
        {[false, true].map(value => (
          <label key={String(value)} className="inline-flex min-h-11 cursor-pointer items-center gap-2">
            <input type="radio" name="antigravity-history" checked={checked === value} onChange={() => onChange(value)} />
            {say(value ? 'historyOn' : 'historyOff')}
          </label>
        ))}
      </div>
      <p className="muted text-xs leading-relaxed">{say('scope')}</p>
    </fieldset>
  );
  return (
    <div className="grid justify-items-start gap-1 py-1">
      <Switch size="sm" label={say('history')} checked={!!checked} onChange={onChange} disabled={disabled} />
      <span className="muted text-xs leading-relaxed">{say('scope')}</span>
    </div>
  );
}

export function ArchiveDownload({ id, prepare = false }: { id: unknown; prepare?: boolean }) {
  const [archive, setArchive] = useState<{ id: string; url: string }>();
  useEffect(() => {
    if (!canExport(id)) return;
    const zip = pluginArchive(id, logo);
    const url = URL.createObjectURL(new Blob([new Uint8Array(zip)], { type: 'application/zip' }));
    setArchive({ id, url });
    return () => URL.revokeObjectURL(url);
  }, [id]);
  if (!archive || archive.id !== id) return null;
  const download = <a className="inline-flex min-h-11 items-center rounded-full bg-[#0066cc] px-4 py-2 font-medium text-white"
    href={archive.url} download="union-mcp.zip">{say('download')}</a>;
  return <div className="grid min-w-0 justify-items-start gap-1">
    {prepare && <p>{say('prepare')}</p>}
    {download}
    <p className="muted text-xs leading-relaxed">{say('archiveContents')}</p>
  </div>;
}
