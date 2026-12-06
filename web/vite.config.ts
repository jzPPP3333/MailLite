import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

function litePureAssetsPlugin(isLite: boolean): Plugin {
  const outDir = path.resolve(
    rootDir,
    isLite ? '../internal/server/dist_lite' : '../internal/server/dist'
  );
  const publicDir = path.resolve(rootDir, 'public');

  return {
    name: 'maillite-edition-assets',
    transformIndexHtml(html) {
      if (!isLite) return html;
      return html
        .replace(
          /<title>.*?<\/title>/,
          '<title>MailLite Pure · 极简纯收件台</title>'
        )
        .replace(
          /var isTG =[\s\S]*?if \(isTG\) \{[\s\S]*?\}\s*/,
          ''
        );
    },
    closeBundle() {
      if (!isLite || !fs.existsSync(publicDir)) return;
      fs.mkdirSync(outDir, { recursive: true });
      for (const entry of fs.readdirSync(publicDir)) {
        if (entry.startsWith('tg-')) continue;
        const src = path.join(publicDir, entry);
        const dst = path.join(outDir, entry);
        if (fs.statSync(src).isFile()) {
          fs.copyFileSync(src, dst);
        }
      }
    },
  };
}

export default defineConfig(() => {
  const isLite = process.env.VITE_EDITION === 'lite';
  return {
    publicDir: isLite ? false : 'public',
    plugins: [react(), tailwindcss(), litePureAssetsPlugin(isLite)],
    build: {
      outDir: isLite ? '../internal/server/dist_lite' : '../internal/server/dist',
      emptyOutDir: true,
    },
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:18888',
          changeOrigin: true,
        },
      },
    },
  };
});
