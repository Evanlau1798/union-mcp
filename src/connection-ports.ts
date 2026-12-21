import { hostname, networkInterfaces } from 'node:os';
import { createServer } from 'node:net';
import type { CreateChannelInput } from './dashboard-channel-contracts.js';
import type { TelemetryStore } from './telemetry-store.js';
import { UnionError } from './errors.js';

// Bind briefly to the address we would use. Never send a probe to another local service.
function available(port: number) {
  if (port < 1024 || port > 65535 || port === 28330) return false;
  return new Promise<boolean>(resolve => {
    const server = createServer(socket => socket.destroy());
    server.once('error', () => resolve(false));
    server.listen({host:'127.0.0.1',port,exclusive:true}, () => server.close(() => resolve(true)));
  });
}

const conflict = () => new UnionError('PORT_CONFLICT', 'Local port unavailable.');

export async function setupPort(store: TelemetryStore, managed: boolean, requested?: number) {
  const reserved = new Set(store.listChannels().flatMap(c =>
    [c.config.port, c.config.wake_port, c.config.cloudflared_metrics_port]));
  const free = (p: number) => !reserved.has(p) && available(p);
  // The managed Tunnel client also needs a metrics port.
  for (let i = 0; i < (requested === undefined ? 64 : 1); i++) {
    const port = requested ?? (28331 + 2 * i);
    if (await free(port) && (!managed || await free(port + 1))) return port;
  }
  throw conflict();
}

export async function checkNewPorts(input: Extract<CreateChannelInput,{kind:'http_cloudflare'}>) {
  const metrics = input.cloudflared_executable ? input.cloudflared_metrics_port ?? input.port + 1 : undefined;
  for (const port of [input.port,input.wake_port,metrics]) {
    if (port !== undefined && !await available(port)) throw conflict();
  }
}

// Match the Windows connector in Cloudflare without returning MACs or public addresses.
export function connectorComputer() {
  const addresses = Object.values(networkInterfaces()).flatMap(entries => entries ?? [])
    .filter(item => !item.internal && item.family === 'IPv4' &&
      /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(item.address))
    .map(item => item.address);
  return {name: hostname(), addresses: [...new Set(addresses)]};
}
