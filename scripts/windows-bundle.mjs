import { createHash,createPublicKey,verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFile,readFile } from 'node:fs/promises';
import path from 'node:path';

export const archive='Union-MCP-win-x64.zip';
export const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const key=createPublicKey({format:'jwk',key:{kty:'RSA',e:'AQAB',n:Buffer.from('o+5IklAcBODAhIu/tKToQANBk5z4EcRa87NMDVe6mu/3xsL93e0ms75j8ht14xUchxE6+s2KBacpRwFeY2ISKXblVO+K6fRxcscEfDg9DDtykDlHs4psniIN7wSGEPsxfI8oRlC0jrEpyjGlf1DM9G1yRjK7pfytpVSDsvc5Fty6gkK2fAzVLt6inkkeLanpQ/3w5LyYFD9VnfbePz8J7/Xt5UErQItWvd0N6rFC+XtIyoRFn3gN5C/PpWAiXKDxHmMeaYblu4NjVKHuXgtVQ5J2T2//wyJCBH9e9ieayU2nLx/Liw50xM4xGn+iUsyvrvtFp8EifZ5LCQ3PY+JhTzotJUXhp8MtwtZaNp7reP2ApPfWw1Z2WkrCuSpu/QVaLdErBeL5yKFHDp9EZLYEj0TWxkdZAGQBKDJur8q+oUUeYLVlPPU7RTPy8v524jKCbJolOQxZkH3G+j2JFA7YEWKqXuFGCQL5I70mOQ02J9RFCc0iUVVrJOfXWYbg2DHR','base64').toString('base64url')}});

export function verifyBundle(release,zip,data,signature,trustedKey=key){
  if(!verify('sha256',data,trustedKey,signature))throw Error('Invalid package signature');
  const item=JSON.parse(data);
  if(!/^v\d+\.\d+\.\d+$/.test(item.tag)||item.tag!==release.tag||!/^[a-f0-9]{40}$/.test(item.commit)||item.commit!==release.commit||
     item.file!==archive||item.size!==zip.length||item.sha256!==sha256(zip))throw Error('Release identity or digest mismatch');
}

export async function downloadBundle(release,dir){
  const get=async(name,max)=>{
    const uri='https://github.com/Evanlau1798/union-mcp/releases/download/'+encodeURIComponent(release.tag)+'/'+name;
    const response=await fetch(uri,{signal:AbortSignal.timeout(120000)});
    if(!response.ok||!response.body)throw Error('Release asset unavailable');
    const chunks=[];
    let bytes=0;
    for await(const chunk of response.body){
      if((bytes+=chunk.length)>max)throw Error('Release asset too large');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  };
  const [data,signature,zip]=await Promise.all([get('manifest.json',4096),get('manifest.sig',512),get(archive,150*1024*1024)]);
  verifyBundle(release,zip,data,signature);
  await writeFile(path.join(dir,archive),zip,{flag:'wx'});
  execFileSync('C:/Windows/System32/tar.exe',['-xf',archive],{cwd:dir,windowsHide:true,timeout:120000});
  const source=path.join(dir,'runtime');
  const stamp=JSON.parse(await readFile(path.join(source,'dist/build-info.json'),'utf8'));
  const pkg=JSON.parse(await readFile(path.join(source,'package.json'),'utf8'));
  if(stamp.dirty!==false||stamp.commit!==release.commit||'v'+pkg.version!==release.tag)throw Error('Package stamp mismatch');
  return source;
}
