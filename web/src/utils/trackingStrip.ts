const TRACKING_PARAM_EXACT = new Set<string>([
  'fbclid', 'gclid', 'dclid', 'gbraid', 'wbraid',
  'msclkid', 'twclid', 'ttclid', 'li_fat_id', 'igshid', 'igs',
  'mc_cid', 'mc_eid', 'mkt_tok', '_hsenc', '_hsmi',
  'vero_id', 'vero_conv', 'oly_enc_id', 'oly_anon_id',
  'rb_clickid', 's_cid', 'wickedid', 'yclid', '_openstat',
  'spm', 'scm', 'algo_pvid', 'btsid',
]);

const TRACKING_PARAM_PREFIXES = ['utm_', 'hsa_', 'mtm_', 'pk_', 'matomo_', 'piwik_'];

const PRESIGNED_EXEMPT_EXACT = new Set<string>([
  'x-amz-signature', 'x-amz-credential', 'x-amz-algorithm', 'x-amz-date',
  'x-amz-expires', 'x-amz-signedheaders', 'x-amz-security-token',
  'x-goog-signature', 'x-goog-credential', 'x-goog-algorithm',
  'googleaccessid', 'ossaccesskeyid', 'q-sign-algorithm', 'q-signature',
  'signature', 'sig', 'se', 'sv', 'sp', 'sr', 'st',
  'policy', 'key-pair-id', 'jwt', 'token', 'authtoken',
  'access_token', 'id_token', 'code', 'state',
  'samlrequest', 'samlresponse',
]);

function normalizeQueryKey(seg: string): string {
  const eq = seg.indexOf('=');
  let key = eq >= 0 ? seg.slice(0, eq) : seg;
  try {
    key = decodeURIComponent(key.replace(/\+/g, ' '));
  } catch {
    // 保留原始 key 容错
  }
  return key.toLowerCase();
}

function isTrackingParamKey(keyLower: string): boolean {
  if (TRACKING_PARAM_EXACT.has(keyLower)) return true;
  return TRACKING_PARAM_PREFIXES.some((p) => keyLower.startsWith(p));
}

function isPresignedExemptKey(keyLower: string): boolean {
  return PRESIGNED_EXEMPT_EXACT.has(keyLower);
}

/**
 * 与后端 StripTrackingParamsPreservingOrder 同构：
 * 仅处理 http(s) 且含 ? 的 URL，按原始 & 分段保序剥离追踪参数；
 * 命中云预签名/一次性鉴权参数时整串原样豁免；不重排不改写原始百分号编码。
 */
export function stripTrackingParamsPreservingOrder(rawUrl: string): string {
  const lower = rawUrl.toLowerCase();
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) {
    return rawUrl;
  }
  if (rawUrl.indexOf('?') < 0) {
    return rawUrl;
  }
  const hashIdx = rawUrl.indexOf('#');
  const beforeFrag = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
  const fragment = hashIdx >= 0 ? rawUrl.slice(hashIdx) : '';
  const qIdx = beforeFrag.indexOf('?');
  if (qIdx < 0) {
    return rawUrl;
  }
  const base = beforeFrag.slice(0, qIdx);
  const rawQuery = beforeFrag.slice(qIdx + 1);
  const segments = rawQuery.split('&');

  for (const seg of segments) {
    if (isPresignedExemptKey(normalizeQueryKey(seg))) {
      return rawUrl;
    }
  }

  const kept: string[] = [];
  for (const seg of segments) {
    if (isTrackingParamKey(normalizeQueryKey(seg))) {
      continue;
    }
    kept.push(seg);
  }
  if (kept.length === 0) {
    return base + fragment;
  }
  return `${base}?${kept.join('&')}${fragment}`;
}
