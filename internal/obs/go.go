package obs

import (
	"fmt"
	"log/slog"
	"runtime/debug"
)

// Go 启动受兜底保护的 goroutine：捕获 panic 后记录结构化 Error 日志并结束协程。
func Go(logger *slog.Logger, name string, fn func()) {
	go func() {
		defer func() {
			if r := recover(); r != nil {
				logGoroutinePanic(logger, name, r)
			}
		}()
		fn()
	}()
}

// GoCritical 启动关键 goroutine：捕获 panic 后先记录日志，再原样 re-panic 保持既有崩溃语义。
func GoCritical(logger *slog.Logger, name string, fn func()) {
	go func() {
		defer func() {
			if r := recover(); r != nil {
				logGoroutinePanic(logger, name, r)
				panic(r)
			}
		}()
		fn()
	}()
}

func logGoroutinePanic(logger *slog.Logger, name string, recovered any) {
	if logger == nil {
		logger = Logger()
	}
	logger.Error("goroutine panic",
		"goroutine", name,
		"panic", Redact(fmt.Sprint(recovered)),
		"stack", string(debug.Stack()),
	)
}
