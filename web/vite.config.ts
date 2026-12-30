import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

function readBuildVersionMeta(isLite: boolean): {
  appVersion: string;
  releaseVersions: string[];
} {
  let appVersion = 'v0.0.0';
  const envVer = (process.env.VITE_APP_VERSION || '').trim();
  if (envVer) {
    const cleaned = envVer.replace(/^onlyin-/i, '');
    appVersion = /^[vV]/.test(cleaned) ? `v${cleaned.slice(1)}` : `v${cleaned}`;
  } else {
    try {
      const pkgPath = path.join(rootDir, 'package.json');
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        version?: string;
      };
      const raw = (pkg.version || '').trim();
      if (raw) {
        appVersion = /^[vV]/.test(raw) ? `v${raw.slice(1)}` : `v${raw}`;
      }
    } catch {
      // 忽略读取异常，交由运行时接口兜底
    }
  }

  const releaseVersions: string[] = [];
  const seen = new Set<string>();
  const addVer = (ver: string) => {
    const clean = ver.trim();
    if (!clean) return;
    const normalized = /^[vV]/.test(clean) ? `v${clean.slice(1)}` : `v${clean}`;
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    releaseVersions.push(normalized);
  };

  if (appVersion !== 'v0.0.0') {
    addVer(appVersion);
  }

  try {
    const onlyinChangelogPath = path.resolve(rootDir, '../CHANGELOG.onlyin.md');
    const defaultChangelogPath = path.resolve(rootDir, '../CHANGELOG.md');
    const changelogPath =
      isLite && fs.existsSync(onlyinChangelogPath)
        ? onlyinChangelogPath
        : defaultChangelogPath;
    if (fs.existsSync(changelogPath)) {
      const md = fs.readFileSync(changelogPath, 'utf8');
      const regex = /^##\s+\[(?:onlyin-)?(v[0-9][^\]]*)\]/gim;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(md)) !== null) {
        addVer(match[1]);
        if (releaseVersions.length >= 12) break;
      }
    }
  } catch {
    // Docker 等裁剪构建上下文不含 CHANGELOG.md 时安全回退
  }

  return { appVersion, releaseVersions };
}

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
      if (isLite) {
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
      }
      // 使用 Node.js 标准库 node:zlib 预压缩内嵌静态 JS/CSS 资产，降低单二进制嵌入体积与首屏传输开销
      const assetsDir = path.join(outDir, 'assets');
      if (fs.existsSync(assetsDir)) {
        for (const name of fs.readdirSync(assetsDir)) {
          if (!name.endsWith('.js') && !name.endsWith('.css')) continue;
          const fullPath = path.join(assetsDir, name);
          const stat = fs.statSync(fullPath);
          if (!stat.isFile() || stat.size < 1024) continue;
          const raw = fs.readFileSync(fullPath);
          const compressed = zlib.gzipSync(raw, {
            level: zlib.constants.Z_BEST_COMPRESSION,
          });
          fs.writeFileSync(`${fullPath}.gz`, compressed);
          fs.unlinkSync(fullPath);
        }
      }
      fs.writeFileSync(path.join(outDir, '.gitkeep'), '');
    },
  };
}

export default defineConfig(() => {
  const isLite = process.env.VITE_EDITION === 'lite';
  const buildVersionMeta = readBuildVersionMeta(isLite);
  const outDir = path.resolve(
    rootDir,
    isLite ? '../internal/server/dist_lite' : '../internal/server/dist'
  );
  return {
    publicDir: 'public',
    define: {
      __MAILLITE_APP_VERSION__: JSON.stringify(buildVersionMeta.appVersion),
      __MAILLITE_RELEASE_VERSIONS__: JSON.stringify(
        buildVersionMeta.releaseVersions
      ),
    },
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
