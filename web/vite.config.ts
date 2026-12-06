import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

function mailliteEditionHtmlPlugin(isLite: boolean): Plugin {
  return {
    name: 'maillite-edition-html',
    transformIndexHtml(html) {
      if (!isLite) return html;
      return html
        .replace('var isLiteBuild = false;', 'var isLiteBuild = true;')
        .replace(
          /<title>.*?<\/title>/,
          '<title>MailLite · 多邮箱聚合收件台</title>'
        )
        .replace(
          'TeleMail · Telegram 对话看信台',
          'TeleMail · 多邮箱对话看信台'
        );
    },
  };
}

export default defineConfig(() => {
  const isLite = process.env.VITE_EDITION === 'lite';
  return {
    publicDir: 'public',
    plugins: [react(), tailwindcss(), mailliteEditionHtmlPlugin(isLite)],
    build: {
      outDir: path.resolve(
        rootDir,
        isLite ? '../internal/server/dist_lite' : '../internal/server/dist'
      ),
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
