import {
  DIAGNOSTIC_LOG_FILE_PREFIX,
  buildSelectedDiagnosticsContent,
  createDiagnosticLogFile,
  getRecentServerErrors,
  isDiagnosticLogFile,
  pickDefaultSelectedEventIds,
  recordRecentServerError,
  type DiagnosticEvent,
  type DiagnosticLogBundle,
} from '../src/utils/diagnostics.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

const bundle: DiagnosticLogBundle = {
  filename: 'maillite-diagnostics-20261226-120000.txt',
  mode: 'recent',
  content: 'diagnostics line 1\ndiagnostics line 2\n',
  size_bytes: 38,
  line_count: 2,
  error_count: 2,
  warn_count: 1,
  truncated: false,
  log_file_available: true,
  events: [],
};

assert(
  DIAGNOSTIC_LOG_FILE_PREFIX === 'maillite-diagnostics-',
  'prefix should match backend contract'
);

const diagFile = new File(['log'], 'maillite-diagnostics-abc.txt', {
  type: 'text/plain',
});
assert(
  isDiagnosticLogFile(diagFile),
  'should recognize diagnostics file by prefix'
);

const plainFile = new File(['log'], 'report.txt', { type: 'text/plain' });
assert(
  !isDiagnosticLogFile(plainFile),
  'should reject non-diagnostics file'
);

const prefixedMiddle = new File(
  ['log'],
  'other-maillite-diagnostics-abc.txt',
  { type: 'text/plain' }
);
assert(
  !isDiagnosticLogFile(prefixedMiddle),
  'should require diagnostics prefix at start of name'
);

const created = createDiagnosticLogFile(bundle);
assert(created instanceof File, 'createDiagnosticLogFile should return File');
assert(
  created.name === bundle.filename,
  'created file should use bundle filename'
);
assert(
  created.type === 'text/plain;charset=utf-8',
  'created file should be utf-8 plain text'
);
assert(
  created.size === new TextEncoder().encode(bundle.content).length,
  'created file size should match content bytes'
);

const fallback = createDiagnosticLogFile({ ...bundle, filename: '' });
assert(
  fallback.name === 'maillite-diagnostics.txt',
  'empty filename should fall back to maillite-diagnostics.txt'
);
assert(
  isDiagnosticLogFile(fallback),
  'fallback file should still be recognized as diagnostics file'
);

const text = await created.text();
assert(
  text === bundle.content,
  'created file content should preserve bundle content'
);

// ---- buildSelectedDiagnosticsContent ----
const evNewer: DiagnosticEvent = {
  id: 'evt-new',
  time: '2026-12-26T10:05:00Z',
  level: 'ERROR',
  kind: 'http',
  summary: 'GET /api/x · 500',
  request_id: 'req-new',
  context: [
    '{"time":"2026-12-26T10:00:00Z","level":"INFO","msg":"sql-context"}',
    '{"time":"2026-12-26T10:05:00Z","level":"ERROR","msg":"http_request"}',
    '{"time":"2026-12-26T10:05:00Z","level":"ERROR","msg":"http_request"}',
    '{"time":"2026-12-26T10:05:01Z","level":"INFO","msg":"tail"}',
  ],
};
const evOlder: DiagnosticEvent = {
  id: 'evt-old',
  time: '2026-12-26T10:00:00Z',
  level: 'WARN',
  kind: 'sql',
  summary: 'sql_slow',
  context: [
    '{"time":"2026-12-26T10:00:00Z","level":"WARN","msg":"sql_slow"}',
    '{"time":"2026-12-26T10:00:00Z","level":"INFO","msg":"sql-context"}',
  ],
};
const evUnselected: DiagnosticEvent = {
  id: 'evt-skip',
  time: '2026-12-26T09:00:00Z',
  level: 'ERROR',
  kind: 'app',
  summary: 'skip me',
  context: ['{"level":"ERROR","msg":"skip-me"}'],
};

const fullBundle: DiagnosticLogBundle = {
  filename: 'maillite-diagnostics-selected.txt',
  mode: 'recent',
  content: [
    'MailLite Diagnostics (Sanitized)',
    'GeneratedAt: 2026-12-26T10:06:00Z',
    'Mode: recent',
    'Version: v1.4.0',
    'LogSummary: lines=99 errors=5 warns=3 truncated=false',
    '',
    '--- Recent Logs ---',
    '{"level":"ERROR","msg":"recent"}',
    '',
  ].join('\n'),
  size_bytes: 100,
  line_count: 99,
  error_count: 5,
  warn_count: 3,
  truncated: false,
  log_file_available: true,
  events: [evNewer, evOlder, evUnselected],
};

const multi = buildSelectedDiagnosticsContent(fullBundle, [
  'evt-new',
  'evt-old',
]);
assert(
  multi.content.includes('Mode: selected'),
  'selected content should replace Mode with selected'
);
assert(
  multi.content.includes('LogSummary: lines=4 errors=1 warns=1 truncated=false'),
  'selected content should update LogSummary counts to match selected lines'
);
assert(
  !multi.content.includes('Mode: recent'),
  'selected content should not keep recent mode marker'
);
assert(
  multi.content.includes('GeneratedAt: 2026-12-26T10:06:00Z'),
  'selected content should keep environment header lines'
);
assert(
  !multi.content.includes('--- Recent Logs ---'),
  'selected content should drop recent logs section'
);
assert(
  multi.content.includes('--- Selected Events ---'),
  'selected content should include selected events marker'
);
assert(
  !multi.content.includes('skip-me'),
  'selected content should exclude unselected events'
);
const olderPos = multi.content.indexOf('"msg":"sql_slow"');
const newerPos = multi.content.indexOf('"msg":"http_request"');
assert(
  olderPos >= 0 && newerPos >= 0 && olderPos < newerPos,
  'selected events should be assembled in ascending time order'
);
assert(
  multi.content.split('"msg":"sql-context"').length === 2,
  'overlapping context lines across adjacent events should be deduped'
);
assert(
  multi.content.includes(
    '{"time":"2026-12-26T10:00:00Z","level":"INFO","msg":"sql-context"}\n---\n'
  ),
  'different event blocks should be separated by ---'
);
assert(
  multi.filename === 'maillite-diagnostics-selected.txt',
  'selected content should preserve bundle filename'
);
assert(
  multi.lineCount === 4 && multi.sizeBytes === new TextEncoder().encode(multi.content).length,
  `selected content lineCount/sizeBytes mismatch (got lines=${multi.lineCount}, bytes=${multi.sizeBytes})`
);
assert(
  multi.errorCount === 1 && multi.warnCount === 1,
  'selected content should count ERROR and WARN lines accurately'
);

const pickedDefaults = pickDefaultSelectedEventIds(
  [evNewer, evOlder],
  new Set(['req-new'])
);
assert(
  pickedDefaults.length === 1 && pickedDefaults[0] === 'evt-new',
  'pickDefaultSelectedEventIds should prioritize recent server error request_id'
);

const empty = buildSelectedDiagnosticsContent(fullBundle, []);
assert(
  empty.content.includes('Mode: selected') &&
    empty.content.includes('LogSummary: lines=0 errors=0 warns=0 truncated=false'),
  'empty selection should mark Mode: selected and zero LogSummary'
);
assert(
  empty.content.includes('(no diagnostic events selected)'),
  'empty selection should fall back to no-events placeholder'
);
assert(
  empty.lineCount === 0 && empty.errorCount === 0 && empty.warnCount === 0,
  'empty selection should report zero counts'
);

// ---- recent server error in-memory ring ----
recordRecentServerError({
  request_id: 'req-a',
  status: 500,
  message: 'boom a',
  url: '/api/a',
  timestamp: 1,
});
recordRecentServerError({
  request_id: 'req-b',
  status: 502,
  message: 'boom b',
  url: '/api/b',
  timestamp: 2,
});
let list = getRecentServerErrors();
assert(
  list.length === 2 &&
    list[0].request_id === 'req-b' &&
    list[1].request_id === 'req-a',
  'recent server errors should keep newest first'
);

recordRecentServerError({
  request_id: 'req-a',
  status: 503,
  message: 'boom a2',
  url: '/api/a',
  timestamp: 3,
});
list = getRecentServerErrors();
assert(
  list.length === 2 &&
    list[0].request_id === 'req-a' &&
    list[0].status === 503,
  're-recorded request_id should move to front with latest data'
);

for (let i = 0; i < 15; i++) {
  recordRecentServerError({
    request_id: `req-${i}`,
    status: 500,
    message: `m${i}`,
    url: `/api/${i}`,
    timestamp: 100 + i,
  });
}
list = getRecentServerErrors();
assert(
  list.length === 10 &&
    list[0].request_id === 'req-14' &&
    list[9].request_id === 'req-5' &&
    list.every((item) => item.request_id !== 'req-a'),
  'recent server errors retained window should be capped at latest 10'
);

// 相邻两条 sql_slow 共享完全相同的 context 行时，去重后不得把第二个事件的截断 summary 追加到末尾
const sharedLines = [
  '{"time":"2026-12-29T13:39:25.743902+08:00","level":"WARN","msg":"sql_slow","dur_ms":394}',
  '{"time":"2026-12-29T13:39:25.743904+08:00","level":"WARN","msg":"sql_slow","dur_ms":391}',
];
const overlapBundle: DiagnosticLogBundle = {
  ...fullBundle,
  events: [
    {
      id: 'evt-slow-1',
      time: '2026-12-29T13:39:25.743904+08:00',
      level: 'WARN',
      kind: 'sql',
      summary: 'sql_slow (391ms) · WITH agg AS ( SELECT m.sender_key',
      context: sharedLines,
    },
    {
      id: 'evt-slow-2',
      time: '2026-12-29T13:39:25.743902+08:00',
      level: 'WARN',
      kind: 'sql',
      summary: 'sql_slow (394ms) · WITH agg AS ( SELECT m.sender_key',
      context: sharedLines,
    },
  ],
};
const overlapSelected = buildSelectedDiagnosticsContent(overlapBundle, [
  'evt-slow-1',
  'evt-slow-2',
]);
assert(
  !overlapSelected.content.includes('sql_slow (391ms) ·') &&
    !overlapSelected.content.includes('sql_slow (394ms) ·') &&
    overlapSelected.lineCount === 2,
  `overlapping context events should not append summary fallback line: ${overlapSelected.content}`
);

console.log('feedbackDiagnostics.test.ts passed');
