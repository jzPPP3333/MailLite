import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

function mailliteEditionHtmlPlugin(isLite: boolean, outDir: string): Plugin {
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
    closeBundle() {
      if (!isLite) return;
      // Lite 版物理裁剪 SMTP 发信能力，同步修正输出目录的 PWA Manifest 描述
      const tgManifestPath = path.join(outDir, 'tg-manifest.webmanifest');
      if (fs.existsSync(tgManifestPath)) {
        const raw = fs.readFileSync(tgManifestPath, 'utf8');
        const updated = raw.replace(
          '零 AI 读信 · Telegram 对话流多邮箱实时看信、接码与双向回信终端',
          '零 AI 读信 · 多邮箱聚合对话流实时看信与接码终端（纯收件版）'
        );
        if (updated !== raw) {
          fs.writeFileSync(tgManifestPath, updated, 'utf8');
        }
      }
    },
  };
}

export default defineConfig(() => {
  const isLite = process.env.VITE_EDITION === 'lite';
  const outDir = path.resolve(
    rootDir,
    isLite ? '../internal/server/dist_lite' : '../internal/server/dist'
  );
  return {
    publicDir: 'public',
    plugins: [react(), tailwindcss(), mailliteEditionHtmlPlugin(isLite, outDir)],
    build: {
      outDir,
      emptyOutDir: true,
    },
    server: {
      port: Number(process.env.VITE_DEV_PORT) || 5173,
      proxy: {
        '/api': {
          target: process.env.VITE_API_TARGET || 'http://127.0.0.1:18888',
          changeOrigin: true,
        },
      },
    },
  };
});
