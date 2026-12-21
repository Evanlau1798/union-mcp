// Reject common copy/paste mistakes without assuming a provider-specific key length.
export function validTunnelCredential(value: string) {
  const token = value.trim();
  return token.length > 0 && token.length <= 16384 && !/[\s\x00-\x1f\x7f"'`$]/.test(token)
    && !/^(?:sk-admin-|--|[a-z_][\w.-]*=.+)/i.test(token.replace(/=+$/, ''));
}
