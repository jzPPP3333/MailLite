package store

import (
	"fmt"
	"regexp"
	"regexp/syntax"
	"sync"
)

const (
	sqliteRegexpMaxPatternBytes = 256
	sqliteRegexpMaxInst         = 4096
	sqliteRegexpMaxTotalInst    = 65536
	sqliteRegexpCacheLimit      = 128
)

type cachedRegexpEntry struct {
	re        *regexp.Regexp
	instCount int
}

var (
	sqliteRegexpMu        sync.RWMutex
	sqliteRegexpCache     = make(map[string]cachedRegexpEntry)
	sqliteRegexpTotalInst int
)

// estimateRegexpExpansionCost 在 syntax.Compile 之前估算 AST 的重复量词展开规模，
// 提前拦截如 (a{50}){50} 这类短正则造成的瞬间 NFA 内存膨胀 DoS。
func estimateRegexpExpansionCost(re *syntax.Regexp, limit int) int {
	if re == nil {
		return 0
	}
	cost := 1
	switch re.Op {
	case syntax.OpRepeat:
		sub := 1
		if len(re.Sub) > 0 {
			sub = estimateRegexpExpansionCost(re.Sub[0], limit)
		}
		repeat := re.Max
		if repeat < re.Min {
			repeat = re.Min
		}
		if repeat <= 0 {
			repeat = 1
		}
		if sub > limit || repeat > limit || sub > limit/repeat {
			return limit + 1
		}
		return sub * repeat
	case syntax.OpStar, syntax.OpPlus, syntax.OpQuest:
		sub := 1
		if len(re.Sub) > 0 {
			sub = estimateRegexpExpansionCost(re.Sub[0], limit)
		}
		if sub+2 > limit {
			return limit + 1
		}
		return sub + 2
	default:
		for _, child := range re.Sub {
			c := estimateRegexpExpansionCost(child, limit)
			cost += c
			if cost > limit {
				return limit + 1
			}
		}
		return cost
	}
}

// compileCachedSQLiteRegexp 带 NFA 指令上限与总内存预算保护的 RE2 编译缓存。
// 任何语法错误或复杂度超标均包装 ErrInvalidSearchQuery 返回，供 HTTP 层统一映射 400。
func compileCachedSQLiteRegexp(pattern string) (*regexp.Regexp, error) {
	if len(pattern) == 0 {
		return nil, fmt.Errorf("%w: 正则表达式不能为空", ErrInvalidSearchQuery)
	}
	if len(pattern) > sqliteRegexpMaxPatternBytes {
		return nil, fmt.Errorf("%w: 正则表达式长度超出 %d 字符上限", ErrInvalidSearchQuery, sqliteRegexpMaxPatternBytes)
	}

	sqliteRegexpMu.RLock()
	entry, ok := sqliteRegexpCache[pattern]
	sqliteRegexpMu.RUnlock()
	if ok {
		return entry.re, nil
	}

	ast, err := syntax.Parse(pattern, syntax.Perl)
	if err != nil {
		return nil, fmt.Errorf("%w: 无效的正则表达式: %v", ErrInvalidSearchQuery, err)
	}
	if est := estimateRegexpExpansionCost(ast, sqliteRegexpMaxInst); est > sqliteRegexpMaxInst {
		return nil, fmt.Errorf("%w: 正则表达式重复量词过于复杂，已拒绝执行", ErrInvalidSearchQuery)
	}
	prog, err := syntax.Compile(ast.Simplify())
	if err != nil {
		return nil, fmt.Errorf("%w: 无效的正则表达式: %v", ErrInvalidSearchQuery, err)
	}
	instCount := len(prog.Inst)
	if instCount > sqliteRegexpMaxInst {
		return nil, fmt.Errorf("%w: 正则表达式复杂度超出安全上限（%d > %d）", ErrInvalidSearchQuery, instCount, sqliteRegexpMaxInst)
	}

	compiled, err := regexp.Compile(pattern)
	if err != nil {
		return nil, fmt.Errorf("%w: 无效的正则表达式: %v", ErrInvalidSearchQuery, err)
	}

	sqliteRegexpMu.Lock()
	if existing, exists := sqliteRegexpCache[pattern]; exists {
		sqliteRegexpMu.Unlock()
		return existing.re, nil
	}
	if len(sqliteRegexpCache) >= sqliteRegexpCacheLimit ||
		sqliteRegexpTotalInst+instCount > sqliteRegexpMaxTotalInst {
		sqliteRegexpCache = make(map[string]cachedRegexpEntry)
		sqliteRegexpTotalInst = 0
	}
	sqliteRegexpCache[pattern] = cachedRegexpEntry{
		re:        compiled,
		instCount: instCount,
	}
	sqliteRegexpTotalInst += instCount
	sqliteRegexpMu.Unlock()
	return compiled, nil
}
