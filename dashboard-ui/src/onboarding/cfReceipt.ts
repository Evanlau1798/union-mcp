export type ProvisionReceipt={started:boolean;uris:string[]};
export function callbackMode(uris:readonly string[]|undefined) {
  return !uris?'unknown':!uris.length?'none':uris.includes('https://chatgpt.com/connector/oauth/*')?'wildcard':'exact';
}
export async function verifiedClientForProvision(manual:string,found:string|null|undefined,install:()=>Promise<string|null|undefined>) {
  return manual.trim().replace(/^"([^"]+)"$/,'$1') || found?.trim() || (await install())?.trim() || undefined;
}
