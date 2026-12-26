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

const host='https://union-mcp.evanlau1798.com';
const pages = {
  '': ['Union MCP — Intelligence, United.',
    'Connect ChatGPT, Gemini and local AI clients to one Windows PC. Monitor requests and manage connections in one open-source dashboard.'],
  guide: ['Connect your first AI with Union MCP',
    'Install Union MCP on Windows, connect ChatGPT, Gemini or a desktop client, and check your first tool call.'],
  docs: ['Union MCP — Documentation',
    'Find setup instructions for local stdio and secure tunnels, dashboard features, updates and troubleshooting. Includes Markdown guides for AI agents.'],
  dashboard: ['Union MCP — Open Dashboard',
    'Open the Union MCP dashboard on this PC to check activity and manage channels, or troubleshoot a connection.'],
};

function pageHtml(html:string, route:string) {
  if (!Object.hasOwn(pages,route)) route='';
  const [title,description]=pages[route as keyof typeof pages];
  if (/[&"<>]/.test(title+description)) throw Error('Page metadata must be safe for HTML attributes');
  return html.replaceAll('__TITLE__',title).replaceAll('__DESCRIPTION__',description)
    .replaceAll('__URL__',host+'/'+(route?route+'/':''));
}

export default defineConfig({
  root: 'site',
  resolve: dashboard.resolve,
  plugins: [dashboard.plugins, {
    name: 'union-pages',
    transformIndexHtml(html,ctx) {
      if(ctx.server) return pageHtml(html,new URL(ctx.originalUrl ?? '/',host).pathname.split('/')[1]);
    },
    writeBundle({ dir: out }) {
      if (!out) throw Error('Pages requires an output directory');
      const html=readFileSync(resolve(out,'index.html'),'utf8');
      const card=readFileSync(resolve(out,'union-mcp-card.jpg'));
      if (!card.length || card.length > 300_000) throw Error('Expected a sharing image up to 300 KB');
      for (const route of Object.keys(pages)) {
        mkdirSync(resolve(out,route),{recursive:true});
        writeFileSync(resolve(out,route,'index.html'),pageHtml(html,route));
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
      const alternatives = guides.map(({ suffix, name }) => '- ['+name+']('+host+'/docs'+suffix+'.md)');
      for (const {suffix: language, all, chapters} of guides) {
        const full=readFileSync('../docs/connect'+language+'.md','utf8')
          .replaceAll('\r\n','\n').replace(/^<a id="[^"]+"><\/a>\n\n/gm,'');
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
