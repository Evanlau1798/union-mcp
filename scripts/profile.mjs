import { readFileSync } from 'node:fs';
import { pathToFileURL,fileURLToPath } from 'node:url';
import path from 'node:path';

// Read the literal environment assignments produced by the existing channel editor.
// Do not evaluate PowerShell or use an executable selected by the profile.
export function parseProfile(text){
  const env={}, clear=[];
  let entry;
  for(const raw of text.split(/\r?\n/)){
    const line=raw.trim();
    if(!line || line.startsWith('#') || /^\$ErrorActionPreference\s*=\s*'Stop'$/.test(line) || line==='exit $LASTEXITCODE')continue;
    const set=line.match(/^\$env:(UNION_[A-Z0-9_]+)\s*=\s*'((?:[^']|'')*)'$/);
    const unset=line.match(/^Remove-Item Env:(UNION_[A-Z0-9_]+) -ErrorAction SilentlyContinue$/);
    const run=line.match(/^& '(?:[^']|'')+' '((?:[^']|'')+)'$/);
    if(set && !entry)env[set[1]]=set[2].replaceAll("''","'");
    else if(unset && !entry)clear.push(unset[1]);
    else if(run && !entry)entry=run[1].replaceAll("''","'");
    else throw Error('Custom launcher requires manual migration');
  }
  if(!entry || !path.win32.isAbsolute(entry) || !['server.js','dashboard.js'].includes(path.win32.basename(entry)))throw Error('Invalid profile');
  return {env,clear,entry};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const [file,entry]=process.argv.slice(2);
  const profile=parseProfile(readFileSync(file,'utf8'));
  const local=fileURLToPath(new URL('../dist/'+path.basename(entry),import.meta.url));
  if(!path.isAbsolute(file)||path.resolve(entry)!==local||path.basename(entry)!==path.basename(profile.entry))throw Error('Invalid runtime');
  for(const key of profile.clear)delete process.env[key];
  Object.assign(process.env,profile.env);
  process.argv=[process.execPath,entry];
  await import(pathToFileURL(entry).href);
}
