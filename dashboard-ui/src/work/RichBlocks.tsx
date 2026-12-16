import { useEffect, useRef, useState, type ReactNode } from 'react';
import './rich-blocks.css';

export function Formula({ tex, display = false, fenced, children }: {
  tex: string; display?: boolean; fenced?: boolean; children: ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [rendered, setRendered] = useState<string>();
  useEffect(() => {
    if (!tex.trim() || tex.length > 2048) return;
    let active = true;
    void import('katex').then(({ default: katex }) => {
      if (!active || !ref.current) return;
      katex.render(tex, ref.current, {
        displayMode:display, output:'mathml', maxExpand:200, maxSize:10,
        strict:code => code === 'unicodeTextInMathMode' ? 'ignore' : 'error',
        trust:() => { throw new Error('Untrusted TeX command'); },
      });
      setRendered(tex);
    }).catch(() => { /* Keep the original notation on parse or loading errors. */ });
    return () => { active = false; };
  }, [tex, display]);
  const Tag = display ? 'div' : 'span';
  return <Tag className={display ? 'wk-equation' : 'wk-formula'}>
    {rendered !== tex && children}<span ref={ref} hidden={rendered !== tex}/>
    {rendered === tex && fenced && <details><summary>LaTeX</summary>{children}</details>}
  </Tag>;
}

// Serialize diagrams so a message with many fences cannot spawn a worker per fence at once.
let queue = Promise.resolve();
export function Mermaid({ source, children }: { source: string; children: ReactNode }) {
  const [image, setImage] = useState<{ source: string; url: string }>();
  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | undefined;
    queue = queue.then(() => new Promise<void>(resolve => {
      if (cancelled) return resolve();
      const worker = new Worker(new URL('./mermaid.worker.ts',import.meta.url), { type:'module' });
      const timeout = window.setTimeout(() => stop?.(), 2500);
      stop = () => {
        clearTimeout(timeout);
        worker.terminate();
        resolve();
      };
      worker.onerror = stop;
      worker.onmessage = ({ data }) => {
        if (!cancelled && data) setImage({ source, url:data });
        stop?.();
      };
      worker.postMessage(source);
    })).catch(() => { /* Worker creation may be blocked. Retain the source. */ });
    return () => { cancelled = true; stop?.(); };
  }, [source]);
  if (!image || image.source !== source) return children;
  return <div className="wk-diagram">
    <div tabIndex={0}>
      <img src={image.url} alt={source} onError={() => setImage(undefined)}/>
    </div>
    <details><summary>Mermaid</summary>{children}</details>
  </div>;
}
