import { strToU8, zipSync } from 'fflate';

const schema = 'https://agent-plugins.org/schemas/1.0.0/';

// ChatGPT's archive importer accepts a narrower ID format than the Tunnel Client.
export function canExport(id: unknown): id is string {
  return typeof id === 'string' && /^tunnel_[a-z0-9]{32}$/.test(id);
}

// Accept only the tunnel ID and the bundled icon. A channel also contains local
// paths and provider preferences, none of which belong in a portable plugin.
export function pluginArchive(id: string, icon: string) {
  if (!canExport(id)) throw new Error('Unsupported plugin tunnel ID');
  const logo = './assets/union.svg';
  const plugin = {
    $schema: schema + 'plugin.schema.json',
    name: 'union-mcp',
    version: '1.0.0',
    description: 'Connect ChatGPT to files, commands and tools on your Windows PC through its OpenAI Tunnel.',
    homepage: 'https://union-mcp.evanlau1798.com/',
    extensions: {
      'com.openai': {
        interface: {
          displayName: 'Union MCP',
          shortDescription: 'Use tools on your Windows PC',
          logo, composerIcon: logo,
        },
      },
    },
  };
  const mcp = {
    $schema: schema + 'mcp.schema.json',
    mcpServers: {
      'union-mcp': {
        type: 'streamable-http',
        extensions: { 'com.openai': { tunnelId: id, auth: { type: 'none' } } },
      },
    },
  };
  return zipSync({
    'plugin.json': strToU8(JSON.stringify(plugin, null, 2)),
    'mcp.json': strToU8(JSON.stringify(mcp, null, 2)),
    'assets/union.svg': strToU8(icon),
  }, { level: 0 });
}
