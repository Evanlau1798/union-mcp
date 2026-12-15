import dashboard from './vite.config';
import { copyFileSync, mkdirSync } from 'node:fs';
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
      copyFileSync('../docs/connect.md',resolve(out,'docs.md'));
    }
  }],
  build: { outDir: out, emptyOutDir:true }
});
