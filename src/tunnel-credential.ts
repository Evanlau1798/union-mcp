// Reject common copy/paste mistakes without assuming a provider-specific key length.
export function validTunnelCredential(value: string) {
  const token = value.trim();
  return token.length > 0 && token.length <= 16384 && !/[\s\x00-\x1f\x7f"'`$]/.test(token)
    && !/^(?:sk-admin-|--|[a-z_][\w.-]*=.+)/i.test(token.replace(/=+$/, ''));
}

const CLOUDFLARE_CMD = /^(?:sudo\s+)?(?:(?:\.[\\/])?cloudflared(?:\.exe)?)\s+(?:service\s+install\s+|tunnel\s+(?:--no-autoupdate\s+)?run\s+--token(?:=|\s+))(?:"([^"\s]+)"|'([^'\s]+)'|([^\s"'`$]+))$/i;

// Extract only the token from a single-line official cloudflared install/run command.
export function extractCloudflareTunnelToken(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 16600 || /[\r\n]/.test(trimmed)) return null;
  const match = CLOUDFLARE_CMD.exec(trimmed);
  const candidate = match?.[1] ?? match?.[2] ?? match?.[3];
  return candidate && validTunnelCredential(candidate) ? candidate : null;
}

export function normalizeCloudflareTunnelToken(value: string): string {
  return extractCloudflareTunnelToken(value) ?? value.trim();
}
