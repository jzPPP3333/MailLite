import type {
  BackupConflictMode,
  BackupGuardStatus,
  BackupImportAccountPreview,
} from '../api/client';

export const MIN_BACKUP_PASSPHRASE_RUNES = 6;

export interface EvaluateBackupExportStateInput {
  exporting: boolean;
  accountCount: number;
  guard: BackupGuardStatus | null;
  passphrase: string;
  passphraseConfirm: string;
  authPin: string;
  totpCode: string;
}

export function countUnicodeRunes(text: string): number {
  return Array.from(text || '').length;
}

export function evaluateBackupExportForm(
  input: EvaluateBackupExportStateInput
): {
  passTooShort: boolean;
  passMismatch: boolean;
  canSubmit: boolean;
} {
  const passRunes = countUnicodeRunes(input.passphrase);
  const passTooShort =
    input.passphrase.length > 0 && passRunes < MIN_BACKUP_PASSPHRASE_RUNES;
  const passMismatch =
    input.passphraseConfirm.length > 0 &&
    input.passphrase !== input.passphraseConfirm;

  if (input.exporting || input.accountCount <= 0) {
    return { passTooShort, passMismatch, canSubmit: false };
  }
  if (input.guard && !input.guard.export_allowed) {
    return { passTooShort, passMismatch, canSubmit: false };
  }
  if (
    passRunes < MIN_BACKUP_PASSPHRASE_RUNES ||
    !input.passphrase.trim() ||
    input.passphrase !== input.passphraseConfirm
  ) {
    return { passTooShort, passMismatch, canSubmit: false };
  }
  if (input.guard?.reauth_required) {
    if (input.guard.need_pin && !input.authPin.trim()) {
      return { passTooShort, passMismatch, canSubmit: false };
    }
    if (
      input.guard.need_totp &&
      input.totpCode.replace(/\s+/g, '').length !== 6
    ) {
      return { passTooShort, passMismatch, canSubmit: false };
    }
  }
  return { passTooShort, passMismatch, canSubmit: true };
}

/**
 * 切换导出邮箱勾选状态：空数组代表「全选全部邮箱」；当取消全部或重新选满全部时自动归一为空数组。
 */
export function toggleExportSelectedAccountIds(
  currentSelectedIds: number[],
  allAccountIds: number[],
  toggleId: number
): number[] {
  if (allAccountIds.length === 0) return [];
  const base =
    currentSelectedIds.length === 0 ? allAccountIds : currentSelectedIds;
  const exists = base.includes(toggleId);
  const next = exists
    ? base.filter((id) => id !== toggleId)
    : [...base, toggleId];
  if (next.length === 0 || next.length >= allAccountIds.length) {
    return [];
  }
  return next;
}

export function resolvePreviewAccountEffectiveAction(
  item: Pick<BackupImportAccountPreview, 'conflict'>,
  conflictMode: BackupConflictMode
): 'create' | 'skip' | 'overwrite' {
  if (!item.conflict) return 'create';
  return conflictMode === 'overwrite' ? 'overwrite' : 'skip';
}
