import assert from 'node:assert/strict';
import type { AccountShare } from '../src/api/client.ts';
import {
  applyShareRevoked,
  buildShareLink,
  copyShareLink,
  resolveShareStatus,
} from '../src/utils/shareLinks.ts';

function makeShare(overrides: Partial<AccountShare> = {}): AccountShare {
  const now = Date.now();
  return {
    id: 11,
    token_prefix: 'mhs_abcdef...',
    label: '临时分享',
    account_id: 7,
    allowed_recipients: ['alias1@shop.test'],
    otp_only: true,
    min_message_id: 100,
    created_at: new Date(now - 60_000).toISOString(),
    expires_at: new Date(now + 3600_000).toISOString(),
    revoked_at: null,
    access_count: 2,
    last_accessed_at: null,
    status: 'active',
    ...overrides,
  };
}

const token = `mhs_${'a'.repeat(64)}`;
const fullLink = buildShareLink('https://mail.example.test/', `/s#${token}`);
assert.equal(fullLink, `https://mail.example.test/s#${token}`);
assert.equal(buildShareLink('', token), `/s#${token}`);

let copied = '';
const copiedOk = await copyShareLink(fullLink, async (text) => {
  copied = text;
  return true;
});
assert.equal(copiedOk, true);
assert.equal(copied, fullLink);

const active = makeShare();
assert.equal(resolveShareStatus(active), 'active');

const revoked = applyShareRevoked([active], active.id, Date.parse('2026-12-21T10:00:00Z'));
assert.equal(revoked[0].status, 'revoked');
assert.equal(revoked[0].revoked_at, '2026-12-21T10:00:00.000Z');
assert.equal(resolveShareStatus(revoked[0]), 'revoked');

const expired = makeShare({ expires_at: '2026-01-01T00:00:00.000Z', status: 'active' });
assert.equal(resolveShareStatus(expired, Date.parse('2026-01-02T00:00:00.000Z')), 'expired');

console.log('shareLinks tests passed');
