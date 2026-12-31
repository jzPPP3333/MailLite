#!/usr/bin/env node
/**
 * MailLite OnlyIn 悬浮接码扩展构建脚本（纯 Node.js ESM，零外部依赖）
 * - 自动探测 extension/node_modules/.bin/esbuild 或 ../web/node_modules/.bin/esbuild
 * - background/content/popup 分别打包压缩为单文件（background: ESM；content/popup: IIFE）
 * - 复制 manifest.json / popup.html，并生成合规 icons/icon{16,48,128}.png
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const extDir = resolve(scriptDir, '..');
const rootDir = resolve(extDir, '..');
const distDir = join(extDir, 'dist');
const iconsDir = join(distDir, 'icons');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function log(msg) {
  process.stdout.write(`[extension] ${msg}\n`);
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

function findEsbuild() {
  const candidates = [
    join(extDir, 'node_modules', '.bin', 'esbuild'),
    join(rootDir, 'web', 'node_modules', '.bin', 'esbuild'),
  ];
  for (const bin of candidates) {
    if (existsSync(bin)) return bin;
  }
  throw new Error(
    'esbuild not found. Tried:\n  ' + candidates.join('\n  ') + '\nPlease run `cd web && npm install` first.'
  );
}

function bundle(esbuildBin, entry, outfile, format) {
  const args = [
    entry,
    '--bundle',
    '--minify',
    `--format=${format}`,
    '--target=chrome110',
    '--legal-comments=none',
    `--outfile=${outfile}`,
    '--log-level=error',
  ];
  const res = spawnSync(esbuildBin, args, { cwd: extDir, stdio: 'inherit' });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`esbuild failed for ${entry} (exit ${res.status})`);
  }
  if (!existsSync(outfile)) throw new Error(`esbuild did not produce ${outfile}`);
}

function isValidPng(file) {
  try {
    const buf = readFileSync(file);
    return buf.length > 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE);
  } catch {
    return false;
  }
}

// ---------------- 纯 Node 极简 PNG 生成（兜底） ----------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function writeFallbackIcon(file, size) {
  const width = size;
  const height = size;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  const radius = Math.max(2, Math.floor(size * 0.22));
  const inRounded = (x, y) => {
    const minX = radius;
    const maxX = width - 1 - radius;
    const minY = radius;
    const maxY = height - 1 - radius;
    if (x >= minX && x <= maxX) return y >= 0 && y <= height - 1;
    if (y >= minY && y <= maxY) return x >= 0 && x <= width - 1;
    const cx = x < minX ? minX : maxX;
    const cy = y < minY ? minY : maxY;
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= radius * radius;
  };
  const border = Math.max(1, Math.floor(size / 16));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter: None
    for (let x = 0; x < width; x += 1) {
      const off = rowStart + 1 + x * 4;
      const inside = inRounded(x, y);
      const inner = inRounded(x - border, y - border) && inRounded(x + border, y + border);
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      if (inside) {
        // 祖母绿底色 + 白色内描边，极简信封感
        if (!inner && y >= Math.floor(height * 0.3) && y <= Math.floor(height * 0.7)) {
          r = 255;
          g = 255;
          b = 255;
        } else {
          r = 5;
          g = 150;
          b = 105;
        }
        a = 255;
      }
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
      raw[off + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const png = Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  writeFileSync(file, png);
}

function findIconSource() {
  const candidates = [
    join(rootDir, 'desktop', 'build', 'icons', 'appicon.png'),
    join(rootDir, 'desktop', 'assets', 'icons', 'appicon.png'),
  ];
  for (const file of candidates) {
    if (existsSync(file) && isValidPng(file)) return file;
  }
  return null;
}

function buildIcons() {
  ensureDir(iconsDir);
  const source = findIconSource();
  let sipsAvailable = false;
  if (source) {
    const probe = spawnSync('sips', ['--version'], { stdio: 'ignore' });
    sipsAvailable = !probe.error && probe.status === 0;
  }
  for (const size of [16, 48, 128]) {
    const dest = join(iconsDir, `icon${size}.png`);
    let done = false;
    if (source && sipsAvailable) {
      const res = spawnSync('sips', ['-z', String(size), String(size), source, '--out', dest], {
        stdio: 'ignore',
      });
      if (!res.error && res.status === 0 && existsSync(dest) && isValidPng(dest)) {
        done = true;
      }
    }
    if (!done) {
      writeFallbackIcon(dest, size);
    }
    if (!isValidPng(dest)) {
      throw new Error(`Generated icon is not a valid PNG: ${dest}`);
    }
  }
  log(`icons ready (${source && sipsAvailable ? 'reused desktop appicon via sips' : 'builtin PNG fallback'})`);
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`;
}

function reportSizes(files) {
  let total = 0;
  for (const file of files) {
    if (!existsSync(file)) throw new Error(`Missing build output: ${file}`);
    const size = statSync(file).size;
    total += size;
    const rel = file.slice(distDir.length + 1);
    log(`${rel.padEnd(24)} ${formatKb(size).padStart(10)}`);
  }
  log(`total ${formatKb(total)}`);
}

function main() {
  const esbuildBin = findEsbuild();
  log(`esbuild: ${esbuildBin}`);
  ensureDir(distDir);
  ensureDir(iconsDir);

  const outputs = [
    [join(extDir, 'src', 'background', 'index.ts'), join(distDir, 'background.js'), 'esm'],
    [join(extDir, 'src', 'content', 'index.ts'), join(distDir, 'content.js'), 'iife'],
    [join(extDir, 'src', 'popup', 'popup.ts'), join(distDir, 'popup.js'), 'iife'],
  ];
  for (const [entry, outfile, format] of outputs) {
    bundle(esbuildBin, entry, outfile, format);
  }

  writeFileSync(join(distDir, 'manifest.json'), readFileSync(join(extDir, 'manifest.json')));
  writeFileSync(join(distDir, 'popup.html'), readFileSync(join(extDir, 'src', 'popup', 'popup.html')));

  buildIcons();

  // 基础产物完整性校验
  const manifest = JSON.parse(readFileSync(join(distDir, 'manifest.json'), 'utf8'));
  if (manifest.manifest_version !== 3) throw new Error('manifest_version must be 3');
  const mustExist = [
    join(distDir, 'background.js'),
    join(distDir, 'content.js'),
    join(distDir, 'popup.js'),
    join(distDir, 'popup.html'),
    ...Object.values(manifest.icons || {}).map((p) => join(distDir, p)),
  ];
  for (const file of mustExist) {
    if (!existsSync(file) || statSync(file).size === 0) {
      throw new Error(`Missing or empty artifact: ${file}`);
    }
  }
  for (const iconPath of Object.values(manifest.icons || {})) {
    if (!isValidPng(join(distDir, iconPath))) {
      throw new Error(`Invalid PNG icon: ${iconPath}`);
    }
  }

  log('build complete:');
  reportSizes([
    join(distDir, 'background.js'),
    join(distDir, 'content.js'),
    join(distDir, 'popup.js'),
    join(distDir, 'popup.html'),
    join(distDir, 'manifest.json'),
    join(distDir, 'icons', 'icon16.png'),
    join(distDir, 'icons', 'icon48.png'),
    join(distDir, 'icons', 'icon128.png'),
  ]);
}

main();