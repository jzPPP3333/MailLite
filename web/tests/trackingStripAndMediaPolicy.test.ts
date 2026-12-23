import assert from 'node:assert/strict';
import { stripTrackingParamsPreservingOrder } from '../src/utils/trackingStrip.ts';
import { resolveInitialMailRemoteMode } from '../src/mailPrefs.ts';
import { buildMailDOMPurifyConfig, resolveRemoteImageSource } from '../src/tg/mailCssSanitizer.ts';

// 1. 保序剥离追踪键且不重排业务参数与原始编码
{
  const raw =
    'https://merchant.example/pay?b=2&utm_source=edm&name=John%20Doe+1&fbclid=xyz&a=1&mc_eid=99#anchor';
  const cleaned = stripTrackingParamsPreservingOrder(raw);
  assert.equal(cleaned, 'https://merchant.example/pay?b=2&name=John%20Doe+1&a=1#anchor');
}

// 2. 云预签名与一次性验权链接整串豁免
{
  const s3Presigned =
    'https://bucket.s3.amazonaws.com/bill.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&utm_source=do_not_touch&X-Amz-Signature=abcdef';
  assert.equal(stripTrackingParamsPreservingOrder(s3Presigned), s3Presigned);

  const gcsSigned =
    'https://storage.googleapis.com/b/f.png?GoogleAccessId=test&Signature=sig123&gclid=keep';
  assert.equal(stripTrackingParamsPreservingOrder(gcsSigned), gcsSigned);
}

// 3. 独立代理账号（custom）无论全局策略如何均默认强制锁定 strict 防本机真实 IP 泄漏
{
  assert.equal(resolveInitialMailRemoteMode('always', 'custom'), 'strict');
  assert.equal(resolveInitialMailRemoteMode('smart', 'CUSTOM'), 'strict');
  assert.equal(resolveInitialMailRemoteMode('smart', 'auto_proxy'), 'smart');
  assert.equal(resolveInitialMailRemoteMode('always', 'direct'), 'always');
}

// 4. 富文本图片三级/代理策略：smart 拦截 1x1 像素并放行正常图片，proxy 改写为同源代理
{
  const pxRes = resolveRemoteImageSource(
    'https://trk.example/open.gif',
    88,
    'smart',
    { width: '1', height: '1', style: null },
    () => ''
  );
  assert.equal(pxRes.external, true);
  assert.equal(pxRes.trackingBlocked, true);
  assert.ok(pxRes.src.startsWith('data:image/gif;base64,'));

  const bannerRes = resolveRemoteImageSource(
    'https://cdn.example/banner.webp',
    88,
    'smart',
    { width: '600', height: '200', style: null },
    () => ''
  );
  assert.equal(bannerRes.external, true);
  assert.equal(bannerRes.trackingBlocked, false);
  assert.equal(bannerRes.src, 'https://cdn.example/banner.webp');

  const proxyRes = resolveRemoteImageSource(
    'https://cdn.example/banner.webp',
    88,
    'proxy',
    { width: '600', height: '200', style: null },
    () => ''
  );
  assert.equal(proxyRes.proxied, true);
  assert.equal(proxyRes.clearedSrcset, true);
  assert.equal(
    proxyRes.src,
    `/api/messages/88/proxy-image?url=${encodeURIComponent('https://cdn.example/banner.webp')}`
  );

  const trackedProxyRes = resolveRemoteImageSource(
    'https://cdn.example/banner.webp?utm_source=mail&w=600&fbclid=xyz#hero',
    88,
    'proxy',
    { width: '600', height: '200', style: null },
    () => ''
  );
  assert.equal(trackedProxyRes.proxied, true);
  assert.equal(
    trackedProxyRes.src,
    `/api/messages/88/proxy-image?url=${encodeURIComponent('https://cdn.example/banner.webp?w=600#hero')}`
  );

  const presignedProxyUrl =
    'https://bucket.s3.amazonaws.com/banner.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&utm_source=keep&X-Amz-Signature=abc';
  const presignedProxyRes = resolveRemoteImageSource(
    presignedProxyUrl,
    88,
    'proxy',
    { width: '600', height: '200', style: null },
    () => ''
  );
  assert.equal(presignedProxyRes.proxied, true);
  assert.equal(
    presignedProxyRes.src,
    `/api/messages/88/proxy-image?url=${encodeURIComponent(presignedProxyUrl)}`
  );
}

// 5. 富文本 DOMPurify 必须整文档净化，保留商业邮件 <head><style> 主样式表与根属性
{
  const cfg = buildMailDOMPurifyConfig();
  assert.equal(cfg.WHOLE_DOCUMENT, true);
  assert.ok(cfg.ADD_TAGS?.includes('style'));
  assert.ok(cfg.ADD_ATTR?.includes('bgcolor'));
}

console.log('trackingStripAndMediaPolicy tests passed');
