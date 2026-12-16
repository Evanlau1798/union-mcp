export const sessionPattern = /union:\/\/session\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(?![\w/-])/gi;

export function sessionLinks(text:string) {
  return [...new Set([...text.matchAll(sessionPattern)].map(match=>match[1].toLowerCase()))];
}
