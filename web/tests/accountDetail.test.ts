import assert from 'node:assert/strict';
import {
  buildAccountSwitcherList,
  formatAccountExactDateTime,
  maskOAuthClientId,
  maskProxyEndpoint,
  resolveAccountAuthSummary,
  resolveAccountProxySummary,
  resolveAccountStatusBadge,
  resolveAccountSyncPolicySummary,
} from '../src/utils/accountDetail.ts';
import { OUTLOOK_PUBLIC_COMPAT_CLIENT_ID } from '../src/utils/outlookOAuthState.ts';
import type { Account } from '../src/api/client.ts';

const trZh = (zh: string) => zh;
const trEn = (_zh: string, en: string) => en;

function makeAccount(patch: Partial<Account>): Account {
  return {
    id: 1,
    email: 'alice@example.com',
    display_name: '',
    provider: 'gmail',
    imap_host: 'imap.gmail.com',
    imap_port: 993,
    smtp_host: '',
    smtp_port: 0,
    auth_type: 'password',
    proxy_mode: 'auto_proxy',
    custom_proxy: '',
    initial_fetch_limit: 50,
    sort_order: 1,
    enabled: true,
    uid_validity: 0,
    last_synced_uid: 0,
    status: 'listening',
    last_error: '',
    created_at: '2026-12-01T08:00:00Z',
    unread_count: 2,
    total_count: 42,
    has_password: true,
    ...patch,
  };
}

// 1. 代理地址脱敏（去除用户名密码，支持标准 URL 与 host:port:user:pass）
assert.equal(
  maskProxyEndpoint('socks5://secretuser:secretpass@10.0.0.8:1080'),
  'socks5://10.0.0.8:1080'
);
assert.equal(
  maskProxyEndpoint('http://127.0.0.1:7890'),
  'http://127.0.0.1:7890'
);
assert.equal(
  maskProxyEndpoint('203.0.113.5:8080:myuser:mypass'),
  '203.0.113.5:8080'
);
assert.equal(maskProxyEndpoint(''), '');

// 1b. 代理脱敏绕过回归（fail-closed：密码含 / 或 :、带协议四段格式、越界端口均绝不泄露凭据）
const slashPwdMasked = maskProxyEndpoint('socks5://secretuser:p/ass@10.0.0.8:1080');
assert.equal(slashPwdMasked, 'socks5://10.0.0.8:1080');
assert.ok(!slashPwdMasked.includes('secretuser') && !slashPwdMasked.includes('p/ass'));

const colonPwdMasked = maskProxyEndpoint('203.0.113.5:8080:myuser:my:pass');
assert.equal(colonPwdMasked, '203.0.113.5:8080');
assert.ok(!colonPwdMasked.includes('myuser') && !colonPwdMasked.includes('pass'));

const schemeFourPartMasked = maskProxyEndpoint('socks5://203.0.113.5:8080:myuser:mypass');
assert.equal(schemeFourPartMasked, 'socks5://203.0.113.5:8080');
assert.ok(!schemeFourPartMasked.includes('myuser') && !schemeFourPartMasked.includes('mypass'));

const badPortMasked = maskProxyEndpoint('secretuser:secretpass@10.0.0.8:99999');
assert.equal(badPortMasked, '[redacted proxy]');
assert.ok(!badPortMasked.includes('secretuser') && !badPortMasked.includes('secretpass'));

const ambiguousSlashPortMasked = maskProxyEndpoint('socks5://secretuser:80/ass@10.0.0.8:1080');
assert.equal(ambiguousSlashPortMasked, 'socks5://10.0.0.8:1080');
assert.ok(!ambiguousSlashPortMasked.includes('secretuser') && !ambiguousSlashPortMasked.includes('ass'));

const malformedMasked = maskProxyEndpoint('secretuser:secretpass');
assert.equal(malformedMasked, '[redacted proxy]');
assert.ok(!malformedMasked.includes('secretuser') && !malformedMasked.includes('secretpass'));

// 2. OAuth Client ID 脱敏
assert.equal(
  maskOAuthClientId('12345678-aaaa-bbbb-cccc-1234567890ab'),
  '12345678…90ab'
);
assert.equal(maskOAuthClientId('short-id'), 'short-id');

// 3. 多账号切换列表：单账号隐藏，多账号异常优先且其余保序
assert.deepEqual(buildAccountSwitcherList([]), []);
assert.deepEqual(buildAccountSwitcherList([makeAccount({ id: 1 })]), []);
const ordered = buildAccountSwitcherList([
  makeAccount({ id: 1, status: 'listening' }),
  makeAccount({ id: 2, status: 'error', last_error: 'auth failed' }),
  makeAccount({ id: 3, status: 'idle' }),
  makeAccount({ id: 4, status: 'error', last_error: 'timeout' }),
]);
assert.deepEqual(
  ordered.map((a) => a.id),
  [2, 4, 1, 3]
);

// 4. 运行状态标签
assert.equal(
  resolveAccountStatusBadge(makeAccount({ status: 'listening', enabled: true }), trZh).tone,
  'emerald'
);
assert.equal(
  resolveAccountStatusBadge(makeAccount({ status: 'listening', enabled: false }), trZh).tone,
  'slate'
);
assert.equal(
  resolveAccountStatusBadge(makeAccount({ status: 'error', last_error: 'boom' }), trEn).tone,
  'rose'
);

// 5. 认证方式摘要（OAuth2 Thunderbird 兼容 / 自定义 / 密码）
const now = Date.parse('2026-12-09T02:00:00Z');
const oauthCompat = resolveAccountAuthSummary(
  makeAccount({
    auth_type: 'oauth2',
    has_oauth_token: true,
    oauth_client_id: OUTLOOK_PUBLIC_COMPAT_CLIENT_ID,
    oauth_tenant: 'consumers',
    oauth_expires_at: '2026-12-09T02:45:00Z',
  }),
  trZh,
  now
);
assert.equal(oauthCompat.title, 'Microsoft OAuth2');
assert.match(oauthCompat.detail, /Thunderbird 公共兼容/);
assert.match(oauthCompat.detail, /consumers/);
assert.match(oauthCompat.detail, /45 分钟/);

const pwdAuth = resolveAccountAuthSummary(
  makeAccount({ auth_type: 'password', has_password: true }),
  trEn,
  now
);
assert.equal(pwdAuth.title, 'Password / App Code');
assert.match(pwdAuth.detail, /encrypted/i);

// 6. 代理与同步策略摘要
assert.equal(
  resolveAccountProxySummary(
    makeAccount({
      proxy_mode: 'custom',
      custom_proxy: 'socks5://u:p@1.2.3.4:1080',
    }),
    trZh
  ),
  '独立代理 (socks5://1.2.3.4:1080)'
);
assert.equal(
  resolveAccountSyncPolicySummary(
    makeAccount({ syncing_full: true, sync_synced: 120, sync_total: 500 }),
    trZh
  ),
  '全量回填中 120/500'
);
assert.equal(
  resolveAccountSyncPolicySummary(
    makeAccount({ full_sync_done: true }),
    trEn
  ),
  'Full history synced'
);

// 7. 精确时间格式化
assert.ok(formatAccountExactDateTime('2026-12-09T02:30:00Z', false).length > 0);
assert.equal(formatAccountExactDateTime('', false), '');
assert.equal(formatAccountExactDateTime('invalid-date', true), '');

console.log('accountDetail.test.ts passed');
