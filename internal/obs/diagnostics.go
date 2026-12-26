package obs

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	defaultDiagnosticMaxBytes      = 200 * 1024
	defaultDiagnosticMaxLines      = 200
	defaultDiagnosticScanMaxBytes  = 2 * 1024 * 1024
	defaultDiagnosticMaxEvents     = 30
	diagnosticEventContextRadius   = 3
	diagnosticFallbackTailMaxLines = 50
)

// DiagnosticEvent 描述一条被扫描捕获的 ERROR/WARN 异常事件。
type DiagnosticEvent struct {
	ID        string   `json:"id"`                   // 稳定标识，例如 "evt-1", "evt-2"（或短 hash）
	Time      string   `json:"time"`                 // JSON 日志的 time 字段
	Level     string   `json:"level"`                // "ERROR" | "WARN"
	Kind      string   `json:"kind"`                 // "http" | "sql" | "panic" | "worker" | "app"
	Summary   string   `json:"summary"`              // 简洁可读脱敏摘要
	RequestID string   `json:"request_id,omitempty"` // 提取自 JSON 的 "id" 或 "request_id" 字段
	Context   []string `json:"context,omitempty"`    // 该事件及其前后各 3 行已二次脱敏的日志行
}

// DiagnosticOptions 配置本地脱敏诊断日志导出参数。
type DiagnosticOptions struct {
	DataDir      string
	Version      string
	AccountCount int
	MaxBytes     int      // 尾部近期日志读取上限，默认 200 * 1024
	MaxLines     int      // 尾部近期日志最大行数，默认 200
	ScanMaxBytes int      // 异常事件扫描上限，默认 2 * 1024 * 1024 (2 MiB)
	MaxEvents    int      // 返回异常事件上限，默认 30
	Mode         string   // "" | "recent" | "errors" | "selected"
	EventIDs     []string // Mode=="selected" 时筛选的事件 ID
	RequestID    string   // 可选，按 request_id 精准筛选
	HomeDir      string   // 可选覆盖，空时自动取 os.UserHomeDir()
}

// DiagnosticBundle 为可安全附带至官方反馈邮件的本地脱敏诊断日志包。
type DiagnosticBundle struct {
	Filename         string            `json:"filename"`
	Mode             string            `json:"mode"`
	Content          string            `json:"content"`
	SizeBytes        int               `json:"size_bytes"`
	LineCount        int               `json:"line_count"`
	ErrorCount       int               `json:"error_count"`
	WarnCount        int               `json:"warn_count"`
	Truncated        bool              `json:"truncated"`
	LogFileAvailable bool              `json:"log_file_available"`
	Events           []DiagnosticEvent `json:"events"`
	SelectedEventIDs []string          `json:"selected_event_ids,omitempty"`
}

var (
	reDiagUnixUserPath    = regexp.MustCompile(`/(?:Users|home)/[^/\s"']+`)
	reDiagWindowsUserPath = regexp.MustCompile(`(?i)[A-Za-z]:(?:\\\\|\\)Users(?:\\\\|\\)[^\\\s"']+`)
	reDiagLevelError      = regexp.MustCompile(`"level"\s*:\s*"ERROR"`)
	reDiagLevelWarn       = regexp.MustCompile(`"level"\s*:\s*"WARN"`)
	reDiagLevelAny        = regexp.MustCompile(`"level"\s*:\s*"(ERROR|WARN)"`)
	reDiagJSONTime        = regexp.MustCompile(`"time"\s*:\s*"([^"]*)"`)
	reDiagJSONMsg         = regexp.MustCompile(`"msg"\s*:\s*"((?:[^"\\]|\\.)*)"`)
	reDiagJSONRequestID   = regexp.MustCompile(`"request_id"\s*:\s*"([^"]*)"`)
	reDiagJSONIDOnly      = regexp.MustCompile(`"id"\s*:\s*"([^"]*)"`)
)

func diagPathVariants(dir string) []string {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		return nil
	}
	seen := make(map[string]struct{}, 4)
	out := make([]string, 0, 3)
	add := func(v string) {
		if v == "" {
			return
		}
		if _, ok := seen[v]; ok {
			return
		}
		seen[v] = struct{}{}
		out = append(out, v)
	}
	add(dir)
	slash := strings.ReplaceAll(dir, "\\", "/")
	add(slash)
	backslash := strings.ReplaceAll(slash, "/", "\\")
	add(backslash)
	add(strings.ReplaceAll(backslash, "\\", "\\\\"))
	// 按长度降序替换，优先匹配更长的完整路径。
	for i := 1; i < len(out); i++ {
		for j := i; j > 0 && len(out[j]) > len(out[j-1]); j-- {
			out[j], out[j-1] = out[j-1], out[j]
		}
	}
	return out
}

// SanitizeDiagnosticPath 将文本中的本机数据目录、主目录路径替换为占位符，并用正则兜底剩余的用户目录路径。
func SanitizeDiagnosticPath(s string, homeDir string, dataDir string) string {
	if s == "" {
		return s
	}
	for _, v := range diagPathVariants(dataDir) {
		s = strings.ReplaceAll(s, v, "<DATA_DIR>")
	}
	for _, v := range diagPathVariants(homeDir) {
		s = strings.ReplaceAll(s, v, "<HOME>")
	}
	s = reDiagUnixUserPath.ReplaceAllString(s, "<HOME>")
	s = reDiagWindowsUserPath.ReplaceAllString(s, "<HOME>")
	return s
}

func diagnosticLogLevel() string {
	if raw := strings.TrimSpace(os.Getenv("MAILLITE_LOG_LEVEL")); raw != "" {
		return raw
	}
	return "info"
}

func diagnosticLogFileOff() bool {
	return strings.EqualFold(strings.TrimSpace(os.Getenv("MAILLITE_LOG_FILE")), "off")
}

// readDiagnosticTail 读取文件尾部最多 maxBytes 字节；中途 seek 时丢弃残缺首行。
func readDiagnosticTail(logPath string, maxBytes int) (data []byte, truncated bool, available bool) {
	f, err := os.Open(logPath)
	if err != nil {
		return nil, false, false
	}
	defer func() { _ = f.Close() }()
	info, statErr := f.Stat()
	if statErr != nil || info.Size() <= 0 {
		return nil, false, false
	}
	startedMidLine := false
	if info.Size() > int64(maxBytes) {
		offset := info.Size() - int64(maxBytes)
		if _, seekErr := f.Seek(offset, io.SeekStart); seekErr == nil {
			startedMidLine = true
			truncated = true
		} else {
			_, _ = f.Seek(0, io.SeekStart)
		}
	}
	readData, readErr := io.ReadAll(io.LimitReader(f, int64(maxBytes)+1))
	if readErr != nil || len(readData) == 0 {
		return nil, truncated, false
	}
	if len(readData) > maxBytes {
		readData = readData[:maxBytes]
	}
	if startedMidLine {
		if idx := strings.IndexByte(string(readData), '\n'); idx >= 0 {
			readData = readData[idx+1:]
		}
	}
	if len(readData) == 0 {
		return nil, truncated, false
	}
	return readData, truncated, true
}

func sanitizeDiagnosticLine(line, homeDir, dataDir string) string {
	return SanitizeDiagnosticPath(Redact(line), homeDir, dataDir)
}

func truncateDiagRunes(s string, max int) string {
	if max <= 0 {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= max {
		return s
	}
	return string(runes[:max])
}

func diagAnyToString(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	case bool:
		return strconv.FormatBool(x)
	default:
		return fmt.Sprint(x)
	}
}

type diagEventInternal struct {
	ev       DiagnosticEvent
	idx      int
	ctxStart int
}

func isNumericString(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func parseDiagnosticEvent(cleanLine string, idx int, allLines []string, sigSeen map[string]int) (diagEventInternal, bool) {
	var (
		level   string
		timeStr string
		reqID   string
		msg     string
		fields  map[string]any
	)
	var m map[string]any
	if err := json.Unmarshal([]byte(cleanLine), &m); err == nil && m != nil {
		level = strings.ToUpper(strings.TrimSpace(diagAnyToString(m["level"])))
		if level != "ERROR" && level != "WARN" {
			return diagEventInternal{}, false
		}
		fields = m
		timeStr = diagAnyToString(m["time"])
		msg = diagAnyToString(m["msg"])
		if v := strings.TrimSpace(diagAnyToString(m["request_id"])); v != "" {
			reqID = v
		} else if rawID, ok := m["id"].(string); ok {
			if v := strings.TrimSpace(rawID); v != "" && !isNumericString(v) {
				reqID = v
			}
		}
	} else {
		match := reDiagLevelAny.FindStringSubmatch(cleanLine)
		if len(match) < 2 {
			return diagEventInternal{}, false
		}
		level = match[1]
		if tm := reDiagJSONTime.FindStringSubmatch(cleanLine); len(tm) >= 2 {
			timeStr = tm[1]
		}
		if mm := reDiagJSONMsg.FindStringSubmatch(cleanLine); len(mm) >= 2 {
			msg = mm[1]
		}
		if rm := reDiagJSONRequestID.FindStringSubmatch(cleanLine); len(rm) >= 2 && rm[1] != "" {
			reqID = rm[1]
		} else if idm := reDiagJSONIDOnly.FindStringSubmatch(cleanLine); len(idm) >= 2 && idm[1] != "" && !isNumericString(idm[1]) {
			reqID = idm[1]
		}
	}

	kind := "app"
	summary := ""
	switch msg {
	case "http_request":
		kind = "http"
		method := strings.TrimSpace(diagAnyToString(fields["method"]))
		route := strings.TrimSpace(diagAnyToString(fields["route"]))
		status := strings.TrimSpace(diagAnyToString(fields["status"]))
		errMsg := strings.TrimSpace(diagAnyToString(fields["err"]))
		base := strings.TrimSpace(method + " " + route)
		if base == "" {
			base = "http_request"
		}
		parts := []string{base}
		if status != "" {
			parts = append(parts, status)
		}
		if errMsg != "" {
			parts = append(parts, errMsg)
		}
		summary = strings.Join(parts, " · ")
	case "http_panic", "goroutine panic":
		kind = "panic"
		target := ""
		if msg == "http_panic" {
			target = strings.TrimSpace(diagAnyToString(fields["route"]))
		} else {
			target = strings.TrimSpace(diagAnyToString(fields["goroutine"]))
		}
		panicVal := strings.TrimSpace(diagAnyToString(fields["panic"]))
		summary = "panic:"
		if target != "" {
			summary += " " + target
		}
		if panicVal != "" {
			if target != "" {
				summary += " · " + panicVal
			} else {
				summary += " " + panicVal
			}
		}
	case "sql_error", "sql_slow":
		kind = "sql"
		op := truncateDiagRunes(strings.TrimSpace(diagAnyToString(fields["op"])), 60)
		if msg == "sql_error" {
			reason := strings.TrimSpace(diagAnyToString(fields["reason"]))
			summary = "sql_error"
			if reason != "" {
				summary += " (" + reason + ")"
			}
		} else {
			dur := strings.TrimSpace(diagAnyToString(fields["dur_ms"]))
			summary = "sql_slow"
			if dur != "" {
				summary += " (" + dur + "ms)"
			}
		}
		if op != "" {
			summary += " · " + op
		}
	default:
		_, hasAccountID := fields["account_id"]
		if hasAccountID || strings.Contains(cleanLine, `"account_id"`) {
			kind = "worker"
			summary = truncateDiagRunes(msg, 120)
		} else {
			kind = "app"
			if msg != "" {
				summary = truncateDiagRunes(msg, 120)
			} else {
				summary = truncateDiagRunes(cleanLine, 120)
			}
		}
	}

	start := idx - diagnosticEventContextRadius
	if start < 0 {
		start = 0
	}
	end := idx + diagnosticEventContextRadius + 1
	if end > len(allLines) {
		end = len(allLines)
	}
	contextLines := make([]string, 0, end-start)
	contextLines = append(contextLines, allLines[start:end]...)

	sigKey := timeStr + "|" + level + "|" + reqID + "|" + summary + "|" + cleanLine
	occ := 0
	if sigSeen != nil {
		occ = sigSeen[sigKey]
		sigSeen[sigKey] = occ + 1
	}
	hashInput := sigKey
	if occ > 0 {
		hashInput = sigKey + "#" + strconv.Itoa(occ)
	}
	sum := sha256.Sum256([]byte(hashInput))
	return diagEventInternal{
		ev: DiagnosticEvent{
			ID:        fmt.Sprintf("evt-%x", sum[:4]),
			Time:      timeStr,
			Level:     level,
			Kind:      kind,
			Summary:   summary,
			RequestID: reqID,
			Context:   contextLines,
		},
		idx:      idx,
		ctxStart: start,
	}, true
}

func scanDiagnosticEventsFromLines(cleanLines []string, maxEvents int) []diagEventInternal {
	sigSeen := make(map[string]int, 16)
	internal := make([]diagEventInternal, 0, 8)
	for i, line := range cleanLines {
		item, matched := parseDiagnosticEvent(line, i, cleanLines, sigSeen)
		if !matched {
			continue
		}
		internal = append(internal, item)
	}
	sort.SliceStable(internal, func(a, b int) bool {
		ta, tb := internal[a].ev.Time, internal[b].ev.Time
		if ta != tb && ta != "" && tb != "" {
			return ta > tb
		}
		return internal[a].idx > internal[b].idx
	})
	if maxEvents > 0 && len(internal) > maxEvents {
		internal = internal[:maxEvents]
	}
	return internal
}

func renderDiagnosticEventGroups(eventsAsc []diagEventInternal) []string {
	seenIdx := make(map[int]struct{}, 64)
	out := make([]string, 0, len(eventsAsc)*4)
	for _, item := range eventsAsc {
		group := make([]string, 0, len(item.ev.Context))
		for offset, line := range item.ev.Context {
			lineIdx := item.ctxStart + offset
			if _, ok := seenIdx[lineIdx]; ok {
				continue
			}
			seenIdx[lineIdx] = struct{}{}
			group = append(group, line)
		}
		if len(group) == 0 {
			continue
		}
		if len(out) > 0 {
			out = append(out, "---")
		}
		out = append(out, group...)
	}
	return out
}

func countDiagnosticLevels(lines []string) (lineCount, errorCount, warnCount int) {
	for _, line := range lines {
		if line == "---" {
			continue
		}
		lineCount++
		if reDiagLevelError.MatchString(line) {
			errorCount++
		}
		if reDiagLevelWarn.MatchString(line) {
			warnCount++
		}
	}
	return lineCount, errorCount, warnCount
}

func reverseDiagnosticEvents(events []diagEventInternal) []diagEventInternal {
	out := make([]diagEventInternal, len(events))
	for i := range events {
		out[i] = events[len(events)-1-i]
	}
	return out
}

// BuildDiagnosticBundle 读取本地结构化日志尾部，执行二次脱敏并组装诊断文本。
// 日志文件缺失、为空或 MAILLITE_LOG_FILE=off 时返回合法的空日志包。
func BuildDiagnosticBundle(opts DiagnosticOptions) DiagnosticBundle {
	maxBytes := opts.MaxBytes
	if maxBytes <= 0 {
		maxBytes = defaultDiagnosticMaxBytes
	}
	maxLines := opts.MaxLines
	if maxLines <= 0 {
		maxLines = defaultDiagnosticMaxLines
	}
	scanMaxBytes := opts.ScanMaxBytes
	if scanMaxBytes <= 0 {
		scanMaxBytes = defaultDiagnosticScanMaxBytes
	}
	maxEvents := opts.MaxEvents
	if maxEvents <= 0 {
		maxEvents = defaultDiagnosticMaxEvents
	}
	homeDir := strings.TrimSpace(opts.HomeDir)
	if homeDir == "" {
		homeDir, _ = os.UserHomeDir()
	}
	version := strings.TrimSpace(opts.Version)
	if version == "" {
		version = "unknown"
	}
	mode := strings.ToLower(strings.TrimSpace(opts.Mode))
	switch mode {
	case "errors", "selected", "recent":
	case "":
		mode = "recent"
	default:
		mode = "recent"
	}

	now := time.Now().UTC()
	bundle := DiagnosticBundle{
		Filename: "maillite-diagnostics-" + now.Format("20060102-150405") + ".txt",
		Mode:     mode,
		Events:   []DiagnosticEvent{},
	}

	var rendered []string
	var internalEvents []diagEventInternal
	truncated := false
	available := false
	scanTruncated := false

	if !diagnosticLogFileOff() && strings.TrimSpace(opts.DataDir) != "" {
		logPath := filepath.Join(opts.DataDir, "logs", "maillite.log")
		readLimit := scanMaxBytes
		if maxBytes > readLimit {
			readLimit = maxBytes
		}
		if data, readTruncated, ok := readDiagnosticTail(logPath, readLimit); ok {
			available = true
			scanTruncated = readTruncated
			allRawLines := splitDiagnosticLines(string(data))
			allCleanLines := make([]string, len(allRawLines))
			for i, line := range allRawLines {
				allCleanLines[i] = sanitizeDiagnosticLine(line, homeDir, opts.DataDir)
			}
			internalEvents = scanDiagnosticEventsFromLines(allCleanLines, maxEvents)
			bundle.Events = make([]DiagnosticEvent, 0, len(internalEvents))
			for _, item := range internalEvents {
				bundle.Events = append(bundle.Events, item.ev)
			}

			// 尾部近期日志视图从同一份快照中按 maxBytes 与 maxLines 切片，避免双次读取竞态。
			tailData := data
			truncated = readTruncated
			if len(tailData) > maxBytes {
				tailData = tailData[len(tailData)-maxBytes:]
				truncated = true
				if idx := strings.IndexByte(string(tailData), '\n'); idx >= 0 {
					tailData = tailData[idx+1:]
				}
			}
			tailRawLines := splitDiagnosticLines(string(tailData))
			if len(tailRawLines) > maxLines {
				tailRawLines = tailRawLines[len(tailRawLines)-maxLines:]
				truncated = true
			}
			rendered = make([]string, 0, len(tailRawLines))
			for _, line := range tailRawLines {
				rendered = append(rendered, sanitizeDiagnosticLine(line, homeDir, opts.DataDir))
			}
		}
	}
	tailErrorCount := 0
	tailWarnCount := 0
	for _, line := range rendered {
		if reDiagLevelError.MatchString(line) {
			tailErrorCount++
		}
		if reDiagLevelWarn.MatchString(line) {
			tailWarnCount++
		}
	}

	var sectionLines []string
	sectionTitle := "--- Recent Logs ---"
	switch mode {
	case "recent":
		bundle.LineCount = len(rendered)
		bundle.ErrorCount = tailErrorCount
		bundle.WarnCount = tailWarnCount
		bundle.Truncated = truncated
		sectionLines = rendered
	case "errors":
		asc := reverseDiagnosticEvents(internalEvents)
		sectionLines = renderDiagnosticEventGroups(asc)
		if len(internalEvents) == 0 {
			if len(rendered) > diagnosticFallbackTailMaxLines {
				sectionLines = rendered[len(rendered)-diagnosticFallbackTailMaxLines:]
			} else {
				sectionLines = rendered
			}
		}
		bundle.LineCount, bundle.ErrorCount, bundle.WarnCount = countDiagnosticLevels(sectionLines)
		bundle.Truncated = scanTruncated
	case "selected":
		idSet := make(map[string]struct{}, len(opts.EventIDs))
		for _, id := range opts.EventIDs {
			if trimmed := strings.TrimSpace(id); trimmed != "" {
				idSet[trimmed] = struct{}{}
			}
		}
		reqID := strings.TrimSpace(opts.RequestID)
		matched := make([]diagEventInternal, 0, len(internalEvents))
		for _, item := range internalEvents {
			_, matchID := idSet[item.ev.ID]
			matchReq := reqID != "" && item.ev.RequestID == reqID
			if matchID || matchReq {
				matched = append(matched, item)
			}
		}
		if len(matched) > 0 {
			selectedIDs := make([]string, 0, len(matched))
			for _, item := range matched {
				selectedIDs = append(selectedIDs, item.ev.ID)
			}
			bundle.SelectedEventIDs = selectedIDs
			sectionLines = renderDiagnosticEventGroups(reverseDiagnosticEvents(matched))
		}
		sectionTitle = "--- Selected Events ---"
		bundle.LineCount, bundle.ErrorCount, bundle.WarnCount = countDiagnosticLevels(sectionLines)
		bundle.Truncated = scanTruncated
	}

	bundle.LogFileAvailable = available

	logStatus := "unavailable"
	if available {
		logStatus = "available"
	}

	var b strings.Builder
	b.WriteString("MailLite Diagnostics (Sanitized)\n")
	b.WriteString("GeneratedAt: " + now.Format(time.RFC3339) + "\n")
	b.WriteString("Mode: " + mode + "\n")
	b.WriteString("Version: " + version + "\n")
	b.WriteString("Platform: " + runtime.GOOS + "/" + runtime.GOARCH + "\n")
	b.WriteString("GoVersion: " + runtime.Version() + "\n")
	b.WriteString("LogLevel: " + diagnosticLogLevel() + "\n")
	b.WriteString(fmt.Sprintf("AccountCount: %d\n", opts.AccountCount))
	b.WriteString("LogFile: " + logStatus + "\n")
	b.WriteString(fmt.Sprintf("LogSummary: lines=%d errors=%d warns=%d truncated=%t\n", bundle.LineCount, bundle.ErrorCount, bundle.WarnCount, bundle.Truncated))
	b.WriteString("\n" + sectionTitle + "\n")
	switch {
	case mode == "selected" && len(bundle.SelectedEventIDs) == 0:
		b.WriteString("(no matching diagnostic events selected)\n")
	case len(sectionLines) == 0:
		b.WriteString("(no local log entries available)\n")
	default:
		for _, line := range sectionLines {
			b.WriteString(line)
			b.WriteString("\n")
		}
	}
	bundle.Content = b.String()
	bundle.SizeBytes = len(bundle.Content)
	return bundle
}

func splitDiagnosticLines(raw string) []string {
	raw = strings.ReplaceAll(raw, "\r\n", "\n")
	parts := strings.Split(raw, "\n")
	for len(parts) > 0 && strings.TrimSpace(parts[len(parts)-1]) == "" {
		parts = parts[:len(parts)-1]
	}
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		out = append(out, strings.TrimSuffix(p, "\r"))
	}
	return out
}
