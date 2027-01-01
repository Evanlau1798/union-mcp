import { useId, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError, type CfRedirectPayload } from '@/api';
import { GlassButton } from '@/components/liquid-glass';
import { FieldLink } from '@/components/ChannelSetup';
import type { ChannelView } from '@/types';
import { callbackHostname, isCfKeyAuthError } from './CloudflareRedirect';
import { geminiClientLabel as say } from './geminiClientWords';

type Credentials = { client_id: string; client_secret: string };
type AuthReason = NonNullable<ReturnType<typeof isCfKeyAuthError>>;
type Outcome = { kind: 'pending' | 'busy' | 'uncertain' | 'previous' | 'callback' | 'unavailable' } |
  { kind: 'key'; reason: AuthReason } | { kind: 'ready'; credentials: Credentials };
export type GeminiClientSession = { ready?: { key: string; credentials: Credentials } };
export type GeminiClientAttempts = Map<string, 'pending' | 'uncertain' | 'created'>;

export function isGeminiCallback(uri: string): boolean {
  return /^https:\/\/oauth-redirect\.googleusercontent\.com\/r\/user_bound_custom-mcp-[A-Za-z0-9_-]{1,128}$/.test(uri);
}

function registrationPayload(channel: ChannelView, uri: string, token?: string): CfRedirectPayload | undefined {
  const hostname = callbackHostname(channel.config.public_url);
  if (channel.kind !== 'http_cloudflare' || !channel.managed || !hostname || !isGeminiCallback(uri)) return undefined;
  return {
    channel_id: channel.channel_id, created_at: channel.created_at, hostname, redirect_uri: uri,
    ...(typeof channel.config.cf_account_id === 'string' ? { account_id: channel.config.cf_account_id } : {}),
    ...(typeof channel.config.cf_access_app_id === 'string' ? { app_id: channel.config.cf_access_app_id } : {}),
    ...(token ? { api_token: token } : {}),
  };
}

function registrationError(error: unknown): Outcome {
  const reason = isCfKeyAuthError(error);
  if (reason) return { kind: 'key', reason };
  if (error instanceof ApiError) {
    if (error.code === 'CHANNEL_BUSY') return { kind: 'busy' };
    if (error.code === 'CF_NOT_FOUND' || error.code === 'GEMINI_CALLBACK_REQUIRED') return { kind: 'callback' };
    if (error.code === 'GEMINI_DCR_UNAVAILABLE') return { kind: 'unavailable' };
  }
  return { kind: 'uncertain' };
}

export function useGeminiClient(key: string | undefined, attempts: GeminiClientAttempts, session: GeminiClientSession) {
  const active = useRef<{ key: string } | undefined>(undefined);
  const [saved, save] = useState<{ key: string; outcome: Outcome }>();
  useLayoutEffect(() => {
    if (session.ready?.key !== key) delete session.ready;
    const ready = session.ready;
    save(ready && { key: ready.key, outcome: { kind: 'ready', credentials: ready.credentials } });
    const scope = key ? { key } : undefined;
    active.current = scope;
    return () => {
      active.current = undefined;
      if (scope && attempts.get(scope.key) === 'pending') attempts.set(scope.key, 'uncertain');
    };
  }, [key, attempts, session]);

  const previous = key && attempts.get(key);
  const outcome: Outcome | undefined = saved?.key === key ? saved?.outcome :
    previous === 'created' ? { kind: 'previous' } : previous === 'pending' || previous === 'uncertain' ? { kind: 'uncertain' } : undefined;

  async function register(channel: ChannelView, uri: string, token?: string) {
    const scope = active.current;
    if (!scope || scope.key !== key || attempts.has(scope.key)) return;
    const payload = registrationPayload(channel, uri, token);
    if (!payload) return;
    attempts.set(scope.key, 'pending');
    save({ key: scope.key, outcome: { kind: 'pending' } });
    try {
      const response = await api.cfGeminiClient(payload);
      if (active.current !== scope) return;
      const { client_id, client_secret } = response ?? {};
      if (typeof client_id !== 'string' || !client_id.trim() || typeof client_secret !== 'string' || !client_secret.trim()) throw new Error();
      attempts.set(scope.key, 'created');
      const credentials = { client_id, client_secret };
      session.ready = { key: scope.key, credentials };
      save({ key: scope.key, outcome: { kind: 'ready', credentials } });
    } catch (error) {
      if (active.current !== scope) return;
      const outcome = registrationError(error);
      if (outcome.kind === 'uncertain') attempts.set(scope.key, 'uncertain');
      else attempts.delete(scope.key);
      save({ key: scope.key, outcome });
    }
  }
  return { outcome, register };
}

function CredentialField({ value, secret = false, copied, onCopied }: {
  value: string; secret?: boolean; copied: boolean; onCopied: () => void;
}) {
  const id = useId();
  const [shown, show] = useState(false);
  const [failed, setFailed] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const name = say(secret ? 'secret' : 'id');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setFailed(false);
      onCopied();
    } catch {
      setFailed(true);
      if (!secret || shown) { field.current?.focus(); field.current?.select(); }
    }
  }
  return <div className="grid min-w-0 gap-1">
    <label htmlFor={id} className="flex justify-between gap-1 text-xs font-medium">{name}
      <span role="status" className="muted">{copied && !failed ? say('copied') : ''}</span>
    </label>
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <input id={id} ref={field} type={secret && !shown ? 'password' : 'text'} value={value} readOnly
        autoComplete="off" spellCheck={false} className="min-w-0 flex-1 rounded-xl bg-(--wash) px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-(--accent)"
        onFocus={event => { if (!secret || shown) event.currentTarget.select(); }} />
      <GlassButton size="sm" type="button" pull={false} material="tinted" aria-label={say(secret ? 'copySecret' : 'copyId')}
        className="min-h-11!" onClick={() => void copy()}>
        {say('copy')}
      </GlassButton>
    </div>
    {secret && <button type="button" className="setup-link text-xs" aria-controls={id} aria-pressed={shown}
      onClick={() => show(v => !v)}>{say(shown ? 'hide' : 'show')}</button>}
    {failed && <p role="alert" className="text-xs">{say(secret ? 'manualCopySecret' : 'manualCopyId')}</p>}
  </div>;
}

export function GeminiClientPanel({ outcome, disabled, canRegister, onRegister, onRecheck, onNeedKey }: {
  outcome?: Outcome; disabled?: boolean; canRegister: boolean; onRegister: () => void;
  onRecheck: () => void; onNeedKey: (reason: AuthReason) => void;
}) {
  const [copied, setCopied] = useState<'id' | 'secret'>();
  const section = useRef<HTMLElement>(null);
  const ready = outcome?.kind === 'ready';
  const error = outcome && outcome.kind !== 'ready' && outcome.kind !== 'pending' ? outcome.kind : undefined;
  const action = error === 'key' || error === 'callback' || !canRegister;
  return <section ref={section} tabIndex={-1} className={ready ? 'grid min-w-0 gap-2 rounded-xl bg-(--wash) p-3' : 'grid min-w-0 gap-1'}
    aria-label={say(ready ? 'ready' : 'section')}>
    {outcome?.kind === 'ready' ? <>
      <strong role="status">{say('ready')}</strong>
      <p>{say('paste')}</p>
      <CredentialField value={outcome.credentials.client_id} copied={copied === 'id'} onCopied={() => setCopied('id')} />
      <CredentialField value={outcome.credentials.client_secret} secret copied={copied === 'secret'} onCopied={() => setCopied('secret')} />
      <p>{say('continue')}</p>
    </> : outcome?.kind === 'pending' ? <p role="status">{say('creating')}</p> : <>
      {error && <p role="alert">{say(error)}</p>}
      {outcome?.kind === 'key' && <button className="setup-link" type="button" disabled={disabled}
        onClick={() => onNeedKey(outcome.reason)}>{say('updateKey')}</button>}
      {(error === 'callback' || (!canRegister && !error)) && <button className="setup-link" type="button" disabled={disabled} onClick={onRecheck}>
        {say(error === 'callback' ? 'recheck' : 'confirmFirst')}
      </button>}
      {!action && (!error || error === 'unavailable' || error === 'busy') && <button className="setup-link" type="button" disabled={disabled}
        onClick={() => { section.current?.focus(); onRegister(); }}>{say('create')}</button>}
      {error && error !== 'key' && error !== 'callback' && error !== 'busy' && <>
        <p className="muted text-xs">{say('manual')}</p>
        <div><FieldLink field="audience" /></div>
      </>}
    </>}
  </section>;
}
