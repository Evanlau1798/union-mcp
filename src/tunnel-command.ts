// Tunnel Client tokenizes command with shell escape rules even on Windows.
export function tunnelCommand(argv: string[]) {
  return argv.map(arg => {
    if (!arg || /["\r\n\0]/.test(arg)) throw Error('Invalid tunnel command path');
    return '"' + arg.replaceAll('\\', '/') + '"';
  }).join(' ');
}
