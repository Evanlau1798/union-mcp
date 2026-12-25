import path from 'node:path';

// Tunnel Client tokenizes command with shell escape rules even on Windows.
export function tunnelCommand(argv: string[]) {
  return argv.map(arg => {
    if (!arg || /["\r\n\0]/.test(arg)) throw Error('Invalid tunnel command path');
    return '"' + arg.replaceAll('\\', '/') + '"';
  }).join(' ');
}

function mainBinding(command: string, newline: string) {
  return ['mcp:', '  commands:', '    - channel: main', '      command: '+JSON.stringify(command)].join(newline);
}

const HEALTH_BINDING = ['health:', '  listen_addr: "127.0.0.1:0"'];

export function tunnelYaml(id: string, command: string, newline = '\r\n') {
  return ['control_plane:', '  tunnel_id: '+JSON.stringify(id), ...HEALTH_BINDING, mainBinding(command,newline), ''].join(newline);
}

// Rewrite only Union's own single-channel binding, never an arbitrary YAML command.
export function replaceTunnelBinding(text: string, profile: string, next: string) {
  const row = text.match(/^mcp:(\r?\n)(?:  commands:\1    - channel: main\1    )?  command: (".*")(?=\r?$)/m);
  if (!row || text.match(/^mcp:/gm)?.length !== 1 || text.match(/^[ \t]*(?:-[ \t]+)?command:/gm)?.length !== 1)
    return;
  let command: unknown;
  try { command=JSON.parse(row[2]); } catch { return; }
  if (typeof command !== 'string' || /[\r\n\0]/.test(command)) return;
  const same = (file: string) => path.win32.resolve(file).toLowerCase() === path.win32.resolve(profile).toLowerCase();
  const args = command.match(/^"([^"]+)" "([^"]+)" "([^"]+)" "([^"]+)"$/);
  if (args) {
    if (!/^node(?:\.exe)?$/i.test(path.win32.basename(args[1])) || path.win32.basename(args[2])!=='profile.mjs' ||
        !same(args[3]) || path.win32.basename(args[4])!=='server.js') return;
  } else {
    const old = command.match(/^"?(?:[^"]*[\\/])?powershell\.exe"? -NoProfile (?:-ExecutionPolicy RemoteSigned )?-File (.+)$/i);
    if (!old || !same(old[1].replace(/^"|"$/g,''))) return;
  }
  return text.replace(row[0],()=>mainBinding(next,row[1]));
}

export function repairTunnelYaml(text: string, id: string, profile: string, next: string) {
  // Only Union's own complete legacy templates (single-command or missing ephemeral health port) upgrade on Start.
  const match=text.match(/^control_plane:(\r?\n)  tunnel_id: (".*")\1(?:(?:health:\1  listen_addr: "127\.0\.0\.1:0"\1)?mcp:\1  command: ".*"|mcp:\1  commands:\1    - channel: main\1      command: ".*")\1$/);
  if (!match || match[2] !== JSON.stringify(id)) return;
  if (!replaceTunnelBinding(text,profile,next)) return;
  return tunnelYaml(id,next,match[1]);
}
