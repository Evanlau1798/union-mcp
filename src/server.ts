import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { accessOwner, readHttpConfig } from './http-access.js';
import { serveHttp } from './http-server.js';
import { createHost, createServer } from './server-runtime.js';

try {
  const configPath = process.env.UNION_MCP_HTTP_CONFIG;
  const config = configPath === undefined ? undefined : await readHttpConfig(configPath);
  const host = createHost(config ? { owner: accessOwner(config), stateDirectory: config.state_directory } : {});
  const handle = config ? await serveHttp(host, config) : serveStdio(() => createServer(host));
  let closing: Promise<void> | undefined;
  const closeAll = () => {
    closing ??= Promise.resolve(handle.close()).finally(() => host.shutdown());
    void closing.catch(() => { console.error('union-mcp: could not release every connection.'); process.exitCode = 1; });
  };
  process.once('SIGINT', closeAll);
  process.once('SIGTERM', closeAll);
  if (!config) process.stdin.once('end', closeAll);
} catch {
  console.error('union-mcp: startup failed; check the local configuration and state.');
  process.exitCode = 1;
}
