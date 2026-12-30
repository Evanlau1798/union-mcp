import { ProtocolError } from '@modelcontextprotocol/server';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import dns from 'node:dns/promises';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { checkServerIdentity } from 'node:tls';

const excluded = new BlockList();
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const cidr of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
  '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16',
  '198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3',
  '2001::/23','2001:db8::/32','2002::/16','3fff::/20']) {
  const [address, prefix] = cidr.split('/');
  excluded.addSubnet(address, Number(prefix), isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

function isPublic(address: string) {
  if (isIP(address) === 4) return !excluded.check(address);
  return isIP(address) === 6 && !address.includes('%') && globalV6.check(address, 'ipv6') && !excluded.check(address, 'ipv6');
}

function failure(reason: string) {
  return new ProtocolError(-32015, 'CallbackEndpointError', { reason });
}

export type Target = { id: string; url: string; secret: string; previous?: string; until?: number };
type Reply = { status: number; challenge?: string };

export function resolveDestination(host: string, signal: AbortSignal): Promise<string> {
  if (isIP(host)) return Promise.resolve(host);
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal.addEventListener('abort', aborted, { once: true });
    dns.lookup(host, { all: true }).then(addresses => {
      if (!addresses.length || !addresses.every(a => isPublic(a.address))) reject(failure('invalid_url'));
      else resolve(addresses[0].address);
    }, () => reject(failure('dns_failed'))).finally(() => signal.removeEventListener('abort', aborted));
  });
}

export function destination(raw: string) {
  if (!/^https:\/\/[^/?#@\\]+(?:[/?]|$)/i.test(raw) || /[\x00-\x20\\#]/.test(raw) || !URL.canParse(raw))
    throw failure('invalid_url');
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || url.username || url.password || /(^|\.)localhost\.?$/i.test(host) || (isIP(host) && !isPublic(host)))
    throw failure('invalid_url');
  return { url, host };
}

export const webhookTimeoutMs = 10000;

export async function post(target: Target, payload: object, eventId: string, verify: boolean,
  allowed: () => boolean, parent?: AbortSignal): Promise<Reply> {
  const timeout = AbortSignal.timeout(webhookTimeoutMs);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  try {
    const { url, host } = destination(target.url);
    signal.throwIfAborted();
    const address = await resolveDestination(host, signal);
    const body = Buffer.from(JSON.stringify(payload));
    if (body.length > 262144) throw failure('payload_too_large');
    if (!allowed()) throw failure('revoked');
    signal.throwIfAborted();
    const now = Date.now();
    const timestamp = String(Math.floor(now / 1000));
    const keys = [target.secret];
    if (target.previous && (target.until ?? 0) > now) keys.push(target.previous);
    const signatures = keys.map(key => 'v1,' + createHmac('sha256', Buffer.from(key.slice(6), 'base64'))
      .update(eventId + '.' + timestamp + '.').update(body).digest('base64'));
    const headers = {
      Host: url.host, 'Content-Type': 'application/json', 'Content-Length': body.length,
      'webhook-id': eventId, 'webhook-timestamp': timestamp, 'webhook-signature': signatures.join(' '),
      'X-MCP-Subscription-Id': target.id,
    };
    return await new Promise<Reply>((resolve, reject) => {
      // Dial the validated IP directly. Preserve the original HTTP and TLS identities.
      const req = https.request({
        method: 'POST', hostname: address, port: url.port || 443, path: url.pathname + url.search,
        servername: isIP(host) ? '' : host, agent: false, signal, headers, rejectUnauthorized: true,
        checkServerIdentity: (_, cert) => checkServerIdentity(host, cert),
      }, res => {
        const status = res.statusCode ?? 0;
        res.on('error', reject);
        if (!verify || status < 200 || status >= 300) {
          resolve({ status });
          res.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let length = 0;
        res.on('data', (chunk: Buffer) => {
          length += chunk.length;
          if (length <= 4096) chunks.push(chunk);
          else { reject(failure('challenge_failed')); res.destroy(); }
        });
        res.on('end', () => {
          try { resolve({ status, challenge: JSON.parse(Buffer.concat(chunks).toString()).challenge }); }
          catch { reject(failure('challenge_failed')); }
        });
        res.on('aborted', () => reject(failure('challenge_failed')));
      });
      req.on('error', reject);
      req.end(body);
    });
  } catch (error) {
    if (error instanceof ProtocolError) throw error;
    throw failure(timeout.aborted ? 'timeout' : 'connection_failed');
  }
}

export async function verifyCallback(target: Target, allowed: () => boolean, signal?: AbortSignal) {
  const challenge = randomBytes(32).toString('hex');
  const response = await post(target, { type: 'verification', challenge }, 'verify_' + randomUUID(), true, allowed, signal);
  const actual = typeof response.challenge === 'string' ? Buffer.from(response.challenge) : Buffer.alloc(0);
  if (response.status < 200 || response.status >= 300 || actual.length !== challenge.length ||
      !timingSafeEqual(actual, Buffer.from(challenge))) throw failure('challenge_failed');
}
