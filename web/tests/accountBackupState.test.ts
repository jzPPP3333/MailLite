import assert from 'node:assert/strict';
import {
  evaluateBackupExportForm,
  resolvePreviewAccountEffectiveAction,
  toggleExportSelectedAccountIds,
} from '../src/utils/accountBackupState.ts';
import type { BackupGuardStatus } from '../src/api/client.ts';

const loopbackGuard: BackupGuardStatus = {
  is_loopback: true,
  export_allowed: true,
  import_allowed: true,
  reauth_required: false,
  need_pin: false,
  need_totp: false,
};

const stepUpGuard: BackupGuardStatus = {
  is_loopback: false,
  export_allowed: true,
  import_allowed: true,
  reauth_required: true,
  need_pin: true,
  need_totp: true,
};

const deniedGuard: BackupGuardStatus = {
  is_loopback: false,
  export_allowed: false,
  import_allowed: false,
  reauth_required: true,
  need_pin: false,
  need_totp: false,
  deny_reason: 'LAN passwordless export forbidden',
};

// 1. 本机回环：口令达标且二次确认一致即可提交
assert.deepEqual(
  evaluateBackupExportForm({
    exporting: false,
    accountCount: 3,
    guard: loopbackGuard,
    passphrase: 'Backup#2026',
    passphraseConfirm: 'Backup#2026',
    authPin: '',
    totpCode: '',
  }),
  { passTooShort: false, passMismatch: false, canSubmit: true }
);

// 2. 弱口令与口令不一致检测
assert.deepEqual(
  evaluateBackupExportForm({
    exporting: false,
    accountCount: 2,
    guard: loopbackGuard,
    passphrase: '12345',
    passphraseConfirm: '12345',
    authPin: '',
    totpCode: '',
  }),
  { passTooShort: true, passMismatch: false, canSubmit: false }
);

assert.deepEqual(
  evaluateBackupExportForm({
    exporting: false,
    accountCount: 2,
    guard: loopbackGuard,
    passphrase: 'Backup#2026',
    passphraseConfirm: 'Backup#9999',
    authPin: '',
    totpCode: '',
  }),
  { passTooShort: false, passMismatch: true, canSubmit: false }
);

// 3. 远程二次鉴权（PIN + 2FA）门控
assert.equal(
  evaluateBackupExportForm({
    exporting: false,
    accountCount: 2,
    guard: stepUpGuard,
    passphrase: 'Backup#2026',
    passphraseConfirm: 'Backup#2026',
    authPin: '889900',
    totpCode: '12345', // 不足 6 位
  }).canSubmit,
  false
);

assert.equal(
  evaluateBackupExportForm({
    exporting: false,
    accountCount: 2,
    guard: stepUpGuard,
    passphrase: 'Backup#2026',
    passphraseConfirm: 'Backup#2026',
    authPin: '889900',
    totpCode: '123456',
  }).canSubmit,
  true
);

// 4. 局域网免密模式必须拒绝导出
assert.equal(
  evaluateBackupExportForm({
    exporting: false,
    accountCount: 2,
    guard: deniedGuard,
    passphrase: 'Backup#2026',
    passphraseConfirm: 'Backup#2026',
    authPin: '',
    totpCode: '',
  }).canSubmit,
  false
);

// 5. 邮箱选择集合归一（空数组表示全选）
assert.deepEqual(toggleExportSelectedAccountIds([], [10, 20, 30], 20), [10, 30]);
assert.deepEqual(
  toggleExportSelectedAccountIds([10, 30], [10, 20, 30], 20),
  []
);
assert.deepEqual(toggleExportSelectedAccountIds([10], [10, 20, 30], 10), []);

// 6. 预览冲突动作随 skip / overwrite 实时切换
assert.equal(
  resolvePreviewAccountEffectiveAction({ conflict: false }, 'skip'),
  'create'
);
assert.equal(
  resolvePreviewAccountEffectiveAction({ conflict: true }, 'skip'),
  'skip'
);
assert.equal(
  resolvePreviewAccountEffectiveAction({ conflict: true }, 'overwrite'),
  'overwrite'
);

console.log('accountBackupState tests passed');
