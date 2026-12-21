import { useEffect, useState } from 'react';
import { ApiError } from '@/api';
import { check, type Values } from './flow';
import { label } from './words';

export function usePortCheck(active: boolean, {port, external}: Values) {
  const [attempt, retry] = useState(0);
  const mode = external ? 'external' : 'managed';
  const key = active ? [mode, port, attempt].join(':') : '';
  const [result, setResult] = useState<{key: string; port?: number; error?: 'portBusy' | 'portFail'}>();
  const invalid = !!port && (!Number.isInteger(Number(port)) || Number(port)<1024 || Number(port)>(external ? 65535 : 65534));

  useEffect(() => {
    setResult(undefined);
    if (!key || invalid) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void check<{port: number}>({action:'port', mode, ...(port ? {port: Number(port)} : {})}, controller.signal)
        .then(value => { if (!controller.signal.aborted) setResult({key, port: value.port}); })
        .catch(error => {
          if (!controller.signal.aborted) setResult({key,
            error: error instanceof ApiError && error.code === 'PORT_CONFLICT' ? 'portBusy' : 'portFail'});
        });
    }, port ? 200 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, invalid, mode, port]);

  const matched = result?.key === key ? result : undefined;
  return {
    port: matched?.port, reset: () => retry(n => n + 1),
    error: invalid ? label('invalidPort') : matched?.error ? label(matched.error) : undefined,
  };
}
