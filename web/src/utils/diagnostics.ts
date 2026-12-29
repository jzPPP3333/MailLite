export interface DiagnosticEvent {
  id: string;
  time: string;
  level: string;
  kind: string;
  summary: string;
  request_id?: string;
  context?: string[];
}

export interface DiagnosticLogQuery {
  mode?: 'recent' | 'errors' | 'selected';
  events?: string[];
  requestId?: string;
}

export interface DiagnosticLogBundle {
  filename: string;
  mode: string;
  content: string;
  size_bytes: number;
  line_count: number;
  error_count: number;
  warn_count: number;
  truncated: boolean;
  log_file_available: boolean;
  events: DiagnosticEvent[];
  selected_event_ids?: string[];
}

export interface RecentServerError {
  request_id: string;
  status: number;
  message: string;
  url: string;
  timestamp: number;
}

const RECENT_SERVER_ERROR_LIMIT = 10;
const recentServerErrorStore: RecentServerError[] = [];

export function recordRecentServerError(item: RecentServerError): void {
  const reqId = (item.request_id || '').trim();
  if (!reqId) return;
  for (let i = recentServerErrorStore.length - 1; i >= 0; i--) {
    if (recentServerErrorStore[i].request_id === reqId) {
      recentServerErrorStore.splice(i, 1);
    }
  }
  recentServerErrorStore.unshift({ ...item, request_id: reqId });
  if (recentServerErrorStore.length > RECENT_SERVER_ERROR_LIMIT) {
    recentServerErrorStore.length = RECENT_SERVER_ERROR_LIMIT;
  }
}

export function getRecentServerErrors(): RecentServerError[] {
  return recentServerErrorStore.map((item) => ({ ...item }));
}

export const DIAGNOSTIC_LOG_FILE_PREFIX = 'maillite-diagnostics-';
export const FALLBACK_DIAGNOSTIC_FILENAME = 'maillite-diagnostics.txt';

const RECENT_LOGS_MARKER = '--- Recent Logs ---';
const SELECTED_EVENTS_MARKER = '--- Selected Events ---';

export interface SelectedDiagnosticsContent {
  content: string;
  filename: string;
  sizeBytes: number;
  lineCount: number;
  errorCount: number;
  warnCount: number;
}

export function isDiagnosticLogFile(file: File): boolean {
  return (
    file.name.startsWith(DIAGNOSTIC_LOG_FILE_PREFIX) ||
    file.name === FALLBACK_DIAGNOSTIC_FILENAME
  );
}

export function createDiagnosticLogFile(bundle: DiagnosticLogBundle): File {
  return new File(
    [bundle.content],
    bundle.filename || FALLBACK_DIAGNOSTIC_FILENAME,
    { type: 'text/plain;charset=utf-8' }
  );
}

export function formatDiagnosticBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) {
    const text =
      kb >= 10 ? `${Math.round(kb)}` : kb.toFixed(1).replace(/\.0$/, '');
    return `${text} KB`;
  }
  const mb = kb / 1024;
  return `${mb.toFixed(1).replace(/\.0$/, '')} MB`;
}

export function pickDefaultSelectedEventIds(
  events: DiagnosticEvent[],
  recentRequestIds: Set<string>
): string[] {
  if (events.length === 0) return [];
  const matched = events.filter((ev) =>
    Boolean(ev.request_id && recentRequestIds.has(ev.request_id))
  );
  if (matched.length > 0) {
    return matched.map((ev) => ev.id);
  }
  return events.slice(0, 10).map((ev) => ev.id);
}

function extractDiagnosticHeader(content: string): string {
  const normalized = (content || '').replace(/\r\n/g, '\n');
  const recentIdx = normalized.indexOf(RECENT_LOGS_MARKER);
  const selectedIdx = normalized.indexOf(SELECTED_EVENTS_MARKER);
  let cut = -1;
  if (recentIdx >= 0 && selectedIdx >= 0) {
    cut = Math.min(recentIdx, selectedIdx);
  } else if (recentIdx >= 0) {
    cut = recentIdx;
  } else if (selectedIdx >= 0) {
    cut = selectedIdx;
  }
  return cut >= 0 ? normalized.slice(0, cut) : normalized;
}

function buildSelectedHeader(
  bundle: DiagnosticLogBundle,
  counts: { lineCount: number; errorCount: number; warnCount: number }
): string {
  let header = extractDiagnosticHeader(bundle.content);
  if (/^Mode:.*$/m.test(header)) {
    header = header.replace(/^Mode:.*$/m, 'Mode: selected');
  } else {
    header = `${header.replace(/\n*$/, '')}\nMode: selected\n\n`;
  }
  const summaryLine = `LogSummary: lines=${counts.lineCount} errors=${counts.errorCount} warns=${counts.warnCount} truncated=${Boolean(
    bundle.truncated
  )}`;
  if (/^LogSummary:.*$/m.test(header)) {
    header = header.replace(/^LogSummary:.*$/m, summaryLine);
  }
  if (!header.endsWith('\n')) {
    header += '\n';
  }
  return header;
}

function countDiagnosticLevels(lines: string[]): {
  lineCount: number;
  errorCount: number;
  warnCount: number;
} {
  let lineCount = 0;
  let errorCount = 0;
  let warnCount = 0;
  for (const line of lines) {
    if (line === '---') continue;
    lineCount++;
    if (/"level"\s*:\s*"ERROR"/.test(line)) errorCount++;
    if (/"level"\s*:\s*"WARN"/.test(line)) warnCount++;
  }
  return { lineCount, errorCount, warnCount };
}

export function buildSelectedDiagnosticsContent(
  bundle: DiagnosticLogBundle,
  selectedIds: string[]
): SelectedDiagnosticsContent {
  const filename = bundle.filename || FALLBACK_DIAGNOSTIC_FILENAME;
  const selectedSet = new Set(
    (selectedIds || []).map((id) => String(id || '').trim()).filter(Boolean)
  );
  const events = Array.isArray(bundle.events) ? bundle.events : [];
  const picked = events
    .map((ev, idx) => ({ ev, idx }))
    .filter(({ ev }) => selectedSet.has(ev.id));

  // 按时间正序拼装；时间相同或缺失时保持后端返回顺序的逆序（旧事件在前）。
  picked.sort((a, b) => {
    const ta = a.ev.time || '';
    const tb = b.ev.time || '';
    if (ta !== tb && ta && tb) return ta < tb ? -1 : 1;
    return b.idx - a.idx;
  });

  const blocks: string[][] = [];
  const emittedLines = new Set<string>();
  for (const { ev } of picked) {
    const lines: string[] = [];
    const rawContext = Array.isArray(ev.context) ? ev.context : [];
    for (const rawLine of rawContext) {
      const line = String(rawLine ?? '').replace(/\r$/, '');
      if (lines.length > 0 && lines[lines.length - 1] === line) continue;
      if (emittedLines.has(line)) continue;
      emittedLines.add(line);
      lines.push(line);
    }
    if (
      rawContext.length === 0 &&
      lines.length === 0 &&
      ev.summary &&
      !emittedLines.has(ev.summary)
    ) {
      emittedLines.add(ev.summary);
      lines.push(ev.summary);
    }
    if (lines.length > 0) {
      blocks.push(lines);
    }
  }

  const bodyLines: string[] = [];
  if (blocks.length === 0) {
    bodyLines.push('(no diagnostic events selected)');
  } else {
    blocks.forEach((lines, idx) => {
      if (idx > 0) bodyLines.push('---');
      bodyLines.push(...lines);
    });
  }

  const counts =
    blocks.length === 0
      ? { lineCount: 0, errorCount: 0, warnCount: 0 }
      : countDiagnosticLevels(bodyLines);
  const header = buildSelectedHeader(bundle, counts);
  const content = `${header}${SELECTED_EVENTS_MARKER}\n${bodyLines.join('\n')}\n`;
  const sizeBytes = new TextEncoder().encode(content).length;
  return {
    content,
    filename,
    sizeBytes,
    lineCount: counts.lineCount,
    errorCount: counts.errorCount,
    warnCount: counts.warnCount,
  };
}
