import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { HostObserver } from './host-observer.js';
import { accessOwner, readHttpConfig } from './http-access.js';
import { serveHttp } from './http-server.js';
import { createHost, createServer } from './server-runtime.js';
import { installedCommit, UpdateChecker } from './updates.js';

try {
  const configPath = process.env.UNION_MCP_HTTP_CONFIG;
  const config = configPath === undefined ? undefined : await readHttpConfig(configPath);
  const updateChecker = new UpdateChecker({ commit: installedCommit(), enabled: process.env.UNION_MCP_UPDATE_CHECK !== 'off' });
  const host = createHost({ updateChecker, ...(config ? { owner: accessOwner(config), stateDirectory: config.state_directory } : {}) });
  await host.checkForUpdates();
  const observer = HostObserver.tryCreate(host, {
    transport: config ? 'http' : 'stdio',
    ...(config ? { httpPort: config.port } : {}),
  });
  host.setObserver(observer);
  const handle = config ? await serveHttp(host, config, observer) : serveStdio(() => createServer(host));
  let closing: Promise<void> | undefined;
  const closeAll = () => {
    closing ??= Promise.resolve(handle.close()).finally(() => host.shutdown());
    void closing.catch(() => { console.error('union-mcp: could not release every connection.'); process.exitCode = 1; });
  };
  observer?.start(closeAll);
  process.once('SIGINT', closeAll);
  process.once('SIGTERM', closeAll);
  if (!config) process.stdin.once('end', closeAll);
} catch {
  console.error('union-mcp: startup failed; check the local configuration and state.');
  process.exitCode = 1;
}
