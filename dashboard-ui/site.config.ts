import dashboard from './vite.config';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { slugs } from './site-guide';

const guides = [
  { suffix: '', name: 'English', all: 'Complete guide', chapters: 'Chapters' },
  { suffix: '.zh-TW', name: '繁體中文', all: '完整指南', chapters: '章節' },
  { suffix: '.zh-CN', name: '简体中文', all: '完整指南', chapters: '章节' },
  { suffix: '.ja', name: '日本語', all: 'ガイド全文', chapters: '目次' },
];

export default defineConfig({
  root: 'site',
  resolve: dashboard.resolve,
  plugins: [dashboard.plugins, {
    name: 'union-pages',
    writeBundle({ dir: out }) {
      if (!out) throw Error('Pages requires an output directory');
      for (const route of ['guide','docs','dashboard']) {
        mkdirSync(resolve(out,route),{recursive:true});
        copyFileSync(resolve(out,'index.html'),resolve(out,route,'index.html'));
      }
      copyFileSync('public/union.svg',resolve(out,'union.svg'));
      // Pages serves /install as octet-stream. Windows PowerShell 5.1 decodes that as Latin-1.
      const installer=readFileSync('../scripts/install.ps1','utf8').replace(/^\uFEFF/,'')
        .replace(/'[^'\r\n]*[^\x00-\x7F][^'\r\n]*'/g, literal=>{
          const escaped=literal.replaceAll('\\','\\\\').replace(/[^\x00-\x7F]/g,
            ch=>'\\u'+ch.charCodeAt(0).toString(16).padStart(4,'0'));
          return '([regex]::Unescape('+escaped+'))';
        });
      if(/[^\x00-\x7F]/.test(installer))throw Error('Non-ASCII installer text outside a string');
      writeFileSync(resolve(out,'install'),installer);
      const host='https://union-mcp.evanlau1798.com';
      const alternatives = guides.map(({ suffix, name }) => '- ['+name+']('+host+'/docs'+suffix+'.md)');
      for (const {suffix: language, all, chapters} of guides) {
        const full=readFileSync('../docs/connect'+language+'.md','utf8').replaceAll('\r\n','\n');
        const sections=full.split(/^## /m);
        if (!full.startsWith('# ') || sections.length !== slugs.length) {
          throw Error('Expected '+slugs.length+' chapters in docs/connect'+language+'.md');
        }
        const summary = sections[0].split('\n').slice(1).find(line => line.trim());
        const links=sections.map((section,i)=>{
          const file='/docs/'+slugs[i]+language+'.md';
          const [heading, ...body] = section.split('\n');
          const title = heading.replace(/^# /,'').trim();
          if (!title || !body.some(line => line.trim())) throw Error('Missing title or body for '+file);
          writeFileSync(out+file,(i?'# ':'')+section.trim()+'\n');
          return '['+title+']('+host+file+')';
        });
        writeFileSync(resolve(out,'docs'+language+'.md'),full);
        writeFileSync(resolve(out,'llms-full'+language+'.txt'),full);
        writeFileSync(resolve(out,'llms'+language+'.txt'),[
          '# Union MCP','','> '+summary,'','## '+chapters,'',
          '- ['+all+']('+host+'/llms-full'+language+'.txt)',
          ...links.map(link=>'- '+link),'','## Optional','',...alternatives,''
        ].join('\n'));
      }
    }
  }],
  build: { outDir: resolve('../dist/site'), emptyOutDir:true }
});
