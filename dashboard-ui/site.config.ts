import dashboard from './vite.config';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const out = resolve('../dist/site');
export default defineConfig({
  root: 'site',
  resolve: dashboard.resolve,
  plugins: [dashboard.plugins, {
    name: 'union-pages',
    closeBundle() {
      for (const route of ['guide','docs','dashboard']) {
        mkdirSync(resolve(out,route),{recursive:true});
        copyFileSync(resolve(out,'index.html'),resolve(out,route,'index.html'));
      }
      for (const file of ['dashboard-overview.png','dashboard-traffic.png','dashboard-mobile.png']) {
        copyFileSync(resolve('../docs/images',file),resolve(out,file));
      }
      copyFileSync('public/union.svg',resolve(out,'union.svg'));
      copyFileSync('../scripts/install.ps1',resolve(out,'install'));
      const host='https://union-mcp.evanlau1798.com';
      for (const language of ['', '.zh-TW']) {
        const full=readFileSync('../docs/connect'+language+'.md','utf8').replaceAll('\r\n','\n');
        const sections=full.split(/^## /m);
        const slugs=['introduction','install','stdio','chatgpt','cloudflare','gemini','verification'];
        if(sections.length!==slugs.length)throw Error('Check the connection guide section links');
        const links=sections.map((section,i)=>{
          const file='/docs/'+slugs[i]+language+'.md';
          const title=section.split('\n')[0].replace(/^# /,'');
          writeFileSync(out+file,(i?'# ':'')+section.trim()+'\n');
          return '['+title+']('+host+file+')';
        });
        writeFileSync(resolve(out,'docs'+language+'.md'),full);
        writeFileSync(resolve(out,'llms-full'+language+'.txt'),full);
        writeFileSync(resolve(out,'llms'+language+'.txt'),[
          '# Union MCP','','> One web harness for connecting AI services to a Windows PC. Never put passwords or tokens in chat.','','## Setup','',
          '- [All instructions]('+host+'/llms-full'+language+'.txt)',
          ...links.map(link=>'- '+link),'','## Optional','','- [English]('+host+'/docs.md)','- [繁體中文]('+host+'/docs.zh-TW.md)',''
        ].join('\n'));
      }
    }
  }],
  build: { outDir: out, emptyOutDir:true }
});
