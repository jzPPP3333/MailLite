import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const scriptPath = fileURLToPath(
  new URL('../../scripts/verify-ui-production-gate.mjs', import.meta.url)
);

function runGate(cwd: string) {
  return spawnSync(process.execPath, [scriptPath], {
    cwd,
    env: { ...process.env, CHROME_BIN: '/nonexistent/chrome-for-gate-test' },
    encoding: 'utf8',
    timeout: 15_000,
  });
}

// 1. 缺少生产构建 CSS 时必须直接失败，禁止以 cssChecked:false 静默放行
const emptyDir = await mkdtemp(join(tmpdir(), 'mh-gate-empty-'));
const missingCss = runGate(emptyDir);
assert.notEqual(missingCss.status, 0, '缺少 dist CSS 时门禁必须失败');
assert.match(
  `${missingCss.stdout}${missingCss.stderr}`,
  /CSS 完整性检查/,
  '失败信息应明确指出 CSS 完整性检查未执行'
);
assert.doesNotMatch(
  `${missingCss.stdout}${missingCss.stderr}`,
  /"status":\s*"PASS"/,
  '缺少 CSS 完整性检查时绝不能输出 PASS'
);

// 2. 存在被压缩器吞掉标准 backdrop-filter 的 CSS 时必须失败
const brokenDir = await mkdtemp(join(tmpdir(), 'mh-gate-broken-'));
const brokenAssets = join(brokenDir, 'internal', 'server', 'dist', 'assets');
await mkdir(brokenAssets, { recursive: true });
await writeFile(
  join(brokenAssets, 'index-test.css'),
  '.glass{-webkit-backdrop-filter:blur(12px)}'
);
const brokenCss = runGate(brokenDir);
assert.notEqual(brokenCss.status, 0, '缺失标准 backdrop-filter 时门禁必须失败');
assert.match(
  `${brokenCss.stdout}${brokenCss.stderr}`,
  /标准 backdrop-filter 被压缩器吞掉/,
  '应报告标准 backdrop-filter 丢失'
);

// 3. 生产构建产物通常只有预压缩的 .css.gz：完整 CSS 应能解压检查并通过，然后继续后续流程
const okDir = await mkdtemp(join(tmpdir(), 'mh-gate-ok-'));
const okAssets = join(okDir, 'internal', 'server', 'dist', 'assets');
await mkdir(okAssets, { recursive: true });
await writeFile(
  join(okAssets, 'index-test.css.gz'),
  gzipSync(
    Buffer.from('.glass{-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px)}')
  )
);
const okGate = runGate(okDir);
assert.notEqual(okGate.status, 0, '模拟 Chrome 不可用时应失败');
assert.match(
  `${okGate.stdout}${okGate.stderr}`,
  /Headless Chrome/,
  'CSS 完整性通过后应继续启动 Chrome 而不是停在 CSS 检查'
);
assert.doesNotMatch(
  `${okGate.stdout}${okGate.stderr}`,
  /CSS 完整性检查/,
  '有效 CSS 不应触发 CSS 完整性失败'
);

// 4. 只有 .css.gz 且标准 backdrop-filter 被吞掉时同样必须失败，不能因解压遗漏而跳过
const brokenGzDir = await mkdtemp(join(tmpdir(), 'mh-gate-broken-gz-'));
const brokenGzAssets = join(brokenGzDir, 'internal', 'server', 'dist', 'assets');
await mkdir(brokenGzAssets, { recursive: true });
await writeFile(
  join(brokenGzAssets, 'index-test.css.gz'),
  gzipSync(Buffer.from('.glass{-webkit-backdrop-filter:blur(12px)}'))
);
const brokenGzGate = runGate(brokenGzDir);
assert.notEqual(brokenGzGate.status, 0, '.css.gz 中缺失标准 backdrop-filter 时门禁必须失败');
assert.match(
  `${brokenGzGate.stdout}${brokenGzGate.stderr}`,
  /标准 backdrop-filter 被压缩器吞掉/,
  '应解压 .css.gz 并报告标准 backdrop-filter 丢失'
);

console.log('uiProductionGateCss tests passed');
