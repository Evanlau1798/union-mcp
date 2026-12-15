import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createHttpServer, type RequestListener } from 'node:http';
import { BlockList, createServer, isIPv4, type Server, type Socket } from 'node:net';
import { promisify } from 'node:util';
import { UnionError } from './errors.js';

export type LanInterface = { address: string; prefix: number; name: string; profile: string };
const shell = promisify(execFile);
const exe = 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
export const lanDurations = [30, 60, 120, 240, 480, 1440, 'never'] as const;
type LanDuration = (typeof lanDurations)[number];
const day = 86400000;
async function powershell(command: string) {
  const { stdout } = await shell(
    exe,
    ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;" + command],
    { windowsHide: true, timeout: 15000 },
  );
  return JSON.parse(stdout.replace(/^\uFEFF/, ''));
}

const privateV4 = new BlockList();
privateV4.addSubnet('10.0.0.0', 8);
privateV4.addSubnet('172.16.0.0', 12);
privateV4.addSubnet('192.168.0.0', 16);

export async function privateInterfaces(): Promise<LanInterface[]> {
  if (process.platform !== 'win32') return [];
  const rows: LanInterface[] = await powershell(`
    $profiles = @{}
    Get-NetConnectionProfile | Where-Object NetworkCategory -eq Private | ForEach-Object {
      $profiles[[int]$_.InterfaceIndex] = [string]$_.InstanceID
    }
    $items = @(Get-NetIPAddress -AddressFamily IPv4 -AddressState Preferred | Where-Object { $profiles[[int]$_.InterfaceIndex] } |
      ForEach-Object { @{ address=$_.IPAddress; prefix=[int]$_.PrefixLength; name=$_.InterfaceAlias; profile=$profiles[[int]$_.InterfaceIndex] } })
    ConvertTo-Json -InputObject $items -Compress`);
  return rows.filter(
    ({ address, prefix }) =>
      isIPv4(address) &&
      privateV4.check(address) &&
      prefix >= (address.startsWith('10.') ? 8 : address.startsWith('172.') ? 12 : 16) &&
      prefix <= 31,
  );
}

export function sameSubnet({ address, prefix }: LanInterface, peer: string) {
  if (!isIPv4(peer)) return false;
  const number = (ip: string) => ip.split('.').reduce((v, octet) => v * 256 + Number(octet), 0);
  return number(address) >>> (32 - prefix) === number(peer) >>> (32 - prefix);
}

async function certificate(ip: string, indefinite: boolean) {
  if (!isIPv4(ip)) throw Error('Invalid interface');
  // No trust store or certificate files. The private key lives only for this listener.
  const result = await powershell(`
    $rsa = [Security.Cryptography.RSACng]::new(2048)
    $req = [Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=Union MCP Dashboard', $rsa,
      [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $san = [Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
    $san.AddIpAddress([ipaddress]::Parse('${ip}'))
    $req.CertificateExtensions.Add($san.Build())
    $now = [DateTimeOffset]::UtcNow
    $cert = $req.CreateSelfSigned($now.AddMinutes(-5),$now.AddDays(${indefinite ? 30 : 2}))
    $hash = [Security.Cryptography.SHA256]::Create().ComputeHash($cert.RawData)
    @{ pfx=[Convert]::ToBase64String($cert.Export('Pfx','')); fingerprint=[BitConverter]::ToString($hash).Replace('-',':') } | ConvertTo-Json -Compress`);
  return { pfx: Buffer.from(result.pfx, 'base64'), fingerprint: String(result.fingerprint) };
}

// Revoke on the first network event or watcher failure, even if discovery is still pending.
function watchNetwork(revoke: () => void): Promise<() => void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      exe,
      [
        '-Mta',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference='Stop'; Add-Type -Path ./DashboardNetworkWatch.cs; [DashboardNetworkWatch]::Run()",
      ],
      { cwd: fileURLToPath(new URL('../scripts/', import.meta.url)), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
    );
    let ready = false,
      stopped = false;
    const close = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timeout);
      child.stdin.destroy();
      if (!child.killed) child.kill();
    };
    const fail = () => {
      if (stopped) return;
      close();
      if (ready) revoke();
      else reject(Error('Network monitor unavailable'));
    };
    const timeout = setTimeout(fail, 15000);
    child.once('error', fail);
    child.once('exit', fail);
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (line !== 'ready' || ready) {
        fail();
        return;
      }
      clearTimeout(timeout);
      ready = true;
      resolve(close);
    });
  });
}

export class DashboardLan {
  private active?: { server: Server; network: LanInterface; fingerprint: string; until: number | null; dispose: () => void };
  private readonly sockets = new Set<Socket>();
  private busy = false;
  private closed = false;

  constructor(
    private readonly port: () => number,
    private readonly handler: () => RequestListener,
    private readonly networks = privateInterfaces,
    private readonly watch = watchNetwork,
  ) {}

  private stop() {
    const current = this.active;
    this.active = undefined;
    if (!current) return;
    current.dispose();
    current.server.close();
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
  }

  close(updateFile?: string) {
    this.closed = true;
    const previous = this.active;
    this.stop();
    if (updateFile && previous?.until === null) {
      const resume = { network: previous.network, port: this.port(), at: Date.now() };
      try { writeFileSync(updateFile, JSON.stringify(resume), { flag: 'wx', mode: 0o600, flush: true }); }
      catch { console.warn('LAN access could not be handed over during update.'); }
    }
  }

  async resume(file: string) {
    try {
      const raw = readFileSync(file, 'utf8');
      unlinkSync(file);
      const { network, port, at } = JSON.parse(raw);
      if (port !== this.port() || !Number.isSafeInteger(at) || at > Date.now() || Date.now() - at > 120000) return;
      await this.change(network.address, 'never', network);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('LAN access remains disabled after update.');
    }
  }

  private pending?: Promise<LanInterface[]>;
  async status() {
    const current = this.active;
    let interfaces: LanInterface[];
    try {
      interfaces = await (this.pending ??= this.networks().finally(() => {
        this.pending = undefined;
      }));
    } catch {
      if (current === this.active) this.stop();
      throw new UnionError('INVALID_ARGUMENT', '無法確認 Windows 私人網路，區網連入已停用。');
    }
    if (
      current &&
      current === this.active &&
      ((current.until !== null && Date.now() >= current.until) ||
        !interfaces.some(
          (n) => n.address === current.network.address && n.prefix === current.network.prefix && n.profile === current.network.profile,
        ))
    )
      this.stop();
    return this.describe(interfaces);
  }

  private describe(interfaces: LanInterface[]) {
    const state = this.active;
    return {
      enabled: !!state,
      interfaces,
      port: this.port(),
      ...(state && { url: `https://${state.network.address}:${this.port()}`, fingerprint: state.fingerprint, until: state.until }),
    };
  }

  async change(address?: string, duration: LanDuration = 480, expected?: LanInterface) {
    if (this.busy || this.closed) throw new UnionError('CHANNEL_BUSY', '區網設定正在更新。');
    this.busy = true;
    let cancelWatch: (() => void) | undefined;
    try {
      if (!address) {
        this.stop();
        return await this.status();
      }
      const { interfaces } = await this.status();
      const network = interfaces.find((n) => n.address === address);
      if (expected && (!network || network.prefix !== expected.prefix || network.profile !== expected.profile || !expected.profile || network.name !== expected.name)) return this.describe(interfaces);
      if (!network || !isIPv4(address)) throw new UnionError('INVALID_ARGUMENT', '請選擇目前可用的私人網路。');
      if (this.active) throw new UnionError('CHANNEL_BUSY', '請先關閉現有的區網連入。');
      let revoked = false;
      const revoke = () => {
        revoked = true;
        if (this.active?.network === network) this.stop();
      };
      cancelWatch = await this.watch(revoke);
      const lifetime = duration === 'never' ? null : duration * 60000;
      const { pfx, fingerprint } = await certificate(address, lifetime === null);
      const confirmed = await this.networks();
      if (!confirmed.some((n) => n.address === address && n.profile === network.profile && n.prefix === network.prefix)) revoke();
      if (this.closed || revoked) throw Error('Network changed');
      const handler = this.handler();
      const host = address + (this.port() === 443 ? '' : ':' + this.port());
      const active = () => this.active?.server === server && (this.active.until === null || Date.now() < this.active.until);
      const secure = createHttpsServer(
        { pfx, passphrase: '', minVersion: 'TLSv1.2', handshakeTimeout: 8000, requestTimeout: 60000, headersTimeout: 10000 },
        (req, res) => {
          if (
            !active() ||
            req.headers.host !== host ||
            (req.headers.origin !== undefined && req.headers.origin !== 'https://' + host)
          ) {
            res.writeHead(403).end();
            return;
          }
          handler(req, res);
        },
      );
      // A bare address typed on a phone can start as HTTP. Never give the
      // plaintext parser the dashboard handler or reflect a client-supplied URL.
      const redirect = createHttpServer({ maxHeaderSize: 8192 }, (req, res) => {
        res.setHeader('Connection', 'close');
        res.setHeader('Cache-Control', 'no-store');
        if (active() && req.headers.host === host && req.url === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
          res.writeHead(307, { Location: 'https://' + host + '/' }).end();
        } else res.writeHead(403).end();
      });
      const server = createServer((socket) => {
        if (!active() || !sameSubnet(network, socket.remoteAddress ?? '')) {
          socket.destroy();
          return;
        }
        this.sockets.add(socket);
        const deadline = setTimeout(() => socket.destroy(), 8000);
        socket.once('error', () => socket.destroy());
        socket.once('close', () => {
          clearTimeout(deadline);
          this.sockets.delete(socket);
        });
        socket.once('readable', () => {
          const first = socket.read(1) as Buffer | null;
          if (!first || !active()) return socket.destroy();
          socket.unshift(first);
          if (first[0] === 0x16) {
            clearTimeout(deadline);
            secure.emit('connection', socket);
          } else redirect.emit('connection', socket);
        });
      });
      server.maxConnections = 32;
      // Node starts HTTPS header/request deadline tracking on "listening".
      // Mirror the TCP listener lifecycle so that tracking is also torn down.
      server.once('listening', () => secure.emit('listening'));
      server.once('close', () => secure.close());
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(this.port(), address, () => {
          server.off('error', reject);
          resolve();
        });
      });
      server.on('error', () => {
        if (this.active?.server === server) this.stop();
      });
      if (this.closed || revoked) {
        server.close();
        throw Error('Dashboard closed');
      }
      // An untimed listener outlives the ephemeral certificate. Rotate the
      // in-memory key before expiry without interrupting existing connections.
      const renew = async () => {
        try {
          const next = await certificate(address, true);
          if (this.active?.server !== server) return;
          secure.setSecureContext({ pfx: next.pfx, passphrase: '', minVersion: 'TLSv1.2' });
          this.active.fingerprint = next.fingerprint;
          timer = setTimeout(renew, 20 * day);
        } catch {
          if (this.active?.server === server) this.stop();
        }
      };
      let timer = lifetime === null ? setTimeout(renew, 20 * day) : setTimeout(revoke, lifetime);
      const verify = setInterval(() => {
        void this.status().catch(() => {});
      }, 30000);
      const unwatch = cancelWatch;
      this.active = {
        server,
        network,
        fingerprint,
        until: lifetime === null ? null : Date.now() + lifetime,
        dispose: () => {
          clearTimeout(timer);
          clearInterval(verify);
          unwatch();
        },
      };
      cancelWatch = undefined;
      return this.describe(confirmed);
    } catch (error) {
      if (error instanceof UnionError) throw error;
      throw new UnionError('INVALID_ARGUMENT', '無法啟用區網 HTTPS，請檢查憑證支援與連接埠是否已被占用。');
    } finally {
      cancelWatch?.();
      this.busy = false;
    }
  }
}
