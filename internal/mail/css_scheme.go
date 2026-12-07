package mail

import (
	"regexp"
	"strings"
)

var (
	reMetaColorScheme = regexp.MustCompile(`(?is)<meta\b[^>]*\bname\s*=\s*["']?(?:supported-)?color-schemes?["']?[^>]*>`)
	reStyleTagBlock   = regexp.MustCompile(`(?is)(<style\b[^>]*>)(.*?)(</style>)`)
	reSchemeParenAtom = regexp.MustCompile(`(?i)^\(\s*prefers-color-scheme\s*:\s*([^)]+?)\s*\)$`)
	reTrivialScreen   = regexp.MustCompile(`(?i)^(?:only\s+)?(?:all|screen)$`)
)

// normalizeHTMLStyleBlocksForLightBase 将沙箱邮件 HTML 内的 <style> 颜色方案媒体查询固定求值为浅色基准：
// - 避免宿主操作系统处于深色模式时，浅色信纸（「原信排版」）误触发邮件 @media (prefers-color-scheme: dark) 导致黑底黑字；
// - 避免深色沙箱（.mh-mail-canvas 反色滤镜模式）在系统深色下先触发邮件暗色块、再被 invert 二次反色成刺眼白底。
func normalizeHTMLStyleBlocksForLightBase(rawHTML string) string {
	cleaned := reMetaColorScheme.ReplaceAllString(rawHTML, "")
	if !strings.Contains(strings.ToLower(cleaned), "prefers-color-scheme") {
		return cleaned
	}
	return reStyleTagBlock.ReplaceAllStringFunc(cleaned, func(block string) string {
		parts := reStyleTagBlock.FindStringSubmatch(block)
		if len(parts) != 4 {
			return block
		}
		if !strings.Contains(strings.ToLower(parts[2]), "prefers-color-scheme") {
			return block
		}
		normalizedCSS := evaluateCSSMediaForScheme(stripCSSCommentsSafe(parts[2]), "light")
		return parts[1] + normalizedCSS + parts[3]
	})
}

func stripCSSCommentsSafe(css string) string {
	var b strings.Builder
	b.Grow(len(css))
	var quote byte
	for i := 0; i < len(css); {
		ch := css[i]
		if quote != 0 {
			b.WriteByte(ch)
			if ch == '\\' && i+1 < len(css) {
				b.WriteByte(css[i+1])
				i += 2
				continue
			}
			if ch == quote {
				quote = 0
			}
			i++
			continue
		}
		if ch == '"' || ch == '\'' {
			quote = ch
			b.WriteByte(ch)
			i++
			continue
		}
		if ch == '/' && i+1 < len(css) && css[i+1] == '*' {
			i += 2
			for i+1 < len(css) && !(css[i] == '*' && css[i+1] == '/') {
				i++
			}
			if i+1 < len(css) {
				i += 2
			} else {
				i = len(css)
			}
			b.WriteByte(' ')
			continue
		}
		b.WriteByte(ch)
		i++
	}
	return b.String()
}

func evaluateCSSMediaForScheme(css string, targetScheme string) string {
	var out strings.Builder
	out.Grow(len(css))
	cursor := 0
	n := len(css)

	for cursor < n {
		i := cursor
		var quote byte
		parenDepth := 0
		for i < n {
			ch := css[i]
			if quote != 0 {
				if ch == '\\' {
					i += 2
					continue
				}
				if ch == quote {
					quote = 0
				}
				i++
				continue
			}
			if ch == '"' || ch == '\'' {
				quote = ch
				i++
				continue
			}
			if ch == '(' {
				parenDepth++
				i++
				continue
			}
			if ch == ')' {
				if parenDepth > 0 {
					parenDepth--
				}
				i++
				continue
			}
			if parenDepth == 0 && (ch == '{' || ch == ';') {
				break
			}
			i++
		}

		if i >= n {
			out.WriteString(css[cursor:])
			break
		}
		if css[i] == ';' {
			out.WriteString(css[cursor : i+1])
			cursor = i + 1
			continue
		}

		prelude := css[cursor:i]
		bodyStart := i + 1
		depth := 1
		j := bodyStart
		var bodyQuote byte
		for j < n && depth > 0 {
			ch := css[j]
			if bodyQuote != 0 {
				if ch == '\\' {
					j += 2
					continue
				}
				if ch == bodyQuote {
					bodyQuote = 0
				}
				j++
				continue
			}
			if ch == '"' || ch == '\'' {
				bodyQuote = ch
			} else if ch == '{' {
				depth++
			} else if ch == '}' {
				depth--
			}
			j++
		}

		innerEnd := n
		if depth == 0 {
			innerEnd = j - 1
		}
		innerBody := css[bodyStart:innerEnd]
		cursor = j

		trimmedPrelude := strings.TrimSpace(prelude)
		if trimmedPrelude == "" {
			continue
		}
		lowerPrelude := strings.ToLower(trimmedPrelude)

		if hasAtRulePrefix(lowerPrelude, "@media") {
			rawQuery := strings.TrimSpace(trimmedPrelude[len("@media"):])
			clauses := splitTopLevelCSV(rawQuery)
			var keptClauses []string
			unconditionallyTrue := false

			for _, c := range clauses {
				outcome, simplified := evalSingleMediaClause(c, targetScheme)
				switch outcome {
				case "true":
					unconditionallyTrue = true
				case "keep":
					keptClauses = append(keptClauses, simplified)
				}
			}

			if !unconditionallyTrue && len(keptClauses) == 0 {
				continue
			}
			transformedInner := evaluateCSSMediaForScheme(innerBody, targetScheme)
			if strings.TrimSpace(transformedInner) == "" {
				continue
			}
			if unconditionallyTrue {
				out.WriteByte('\n')
				out.WriteString(transformedInner)
				out.WriteByte('\n')
			} else {
				out.WriteString("\n@media ")
				out.WriteString(strings.Join(keptClauses, ", "))
				out.WriteString(" {")
				out.WriteString(transformedInner)
				out.WriteString("}\n")
			}
			continue
		}

		if hasAtRulePrefix(lowerPrelude, "@supports") ||
			hasAtRulePrefix(lowerPrelude, "@layer") ||
			hasAtRulePrefix(lowerPrelude, "@container") ||
			hasAtRulePrefix(lowerPrelude, "@document") {
			transformedInner := evaluateCSSMediaForScheme(innerBody, targetScheme)
			if strings.TrimSpace(transformedInner) != "" {
				out.WriteString(prelude)
				out.WriteByte('{')
				out.WriteString(transformedInner)
				out.WriteByte('}')
			}
			continue
		}

		out.WriteString(prelude)
		out.WriteByte('{')
		out.WriteString(innerBody)
		out.WriteByte('}')
	}

	return out.String()
}

func hasAtRulePrefix(lowerText, kw string) bool {
	if !strings.HasPrefix(lowerText, kw) {
		return false
	}
	if len(lowerText) == len(kw) {
		return true
	}
	next := lowerText[len(kw)]
	return next == ' ' || next == '\t' || next == '\r' || next == '\n' || next == '('
}

func splitTopLevelCSV(s string) []string {
	var parts []string
	start := 0
	parenDepth := 0
	var quote byte
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if quote != 0 {
			if ch == '\\' {
				i++
				continue
			}
			if ch == quote {
				quote = 0
			}
			continue
		}
		switch ch {
		case '"', '\'':
			quote = ch
		case '(':
			parenDepth++
		case ')':
			if parenDepth > 0 {
				parenDepth--
			}
		case ',':
			if parenDepth == 0 {
				parts = append(parts, s[start:i])
				start = i + 1
			}
		}
	}
	parts = append(parts, s[start:])
	return parts
}

func splitTopLevelMediaConjuncts(clause string) []string {
	var parts []string
	start := 0
	parenDepth := 0
	var quote byte
	n := len(clause)
	for i := 0; i < n; i++ {
		ch := clause[i]
		if quote != 0 {
			if ch == '\\' {
				i++
				continue
			}
			if ch == quote {
				quote = 0
			}
			continue
		}
		if ch == '"' || ch == '\'' {
			quote = ch
			continue
		}
		if ch == '(' {
			parenDepth++
			continue
		}
		if ch == ')' {
			if parenDepth > 0 {
				parenDepth--
			}
			continue
		}
		if parenDepth == 0 && i+3 <= n && strings.EqualFold(clause[i:i+3], "and") {
			prevOK := i == 0 || isMediaSpaceOrCloseParen(clause[i-1])
			nextOK := i+3 == n || isMediaSpaceOrOpenParen(clause[i+3])
			if prevOK && nextOK {
				seg := strings.TrimSpace(clause[start:i])
				if seg != "" {
					parts = append(parts, seg)
				}
				i += 2
				start = i + 1
			}
		}
	}
	if tail := strings.TrimSpace(clause[start:]); tail != "" {
		parts = append(parts, tail)
	}
	return parts
}

func isMediaSpaceOrCloseParen(b byte) bool {
	return b == ' ' || b == '\t' || b == '\r' || b == '\n' || b == ')'
}

func isMediaSpaceOrOpenParen(b byte) bool {
	return b == ' ' || b == '\t' || b == '\r' || b == '\n' || b == '('
}

func evalSingleMediaClause(rawClause string, targetScheme string) (string, string) {
	clause := strings.TrimSpace(rawClause)
	if clause == "" || !strings.Contains(strings.ToLower(clause), "prefers-color-scheme") {
		return "keep", clause
	}

	conjuncts := splitTopLevelMediaConjuncts(clause)
	if len(conjuncts) == 0 {
		return "keep", clause
	}

	clauseNegated := false
	firstLower := strings.ToLower(conjuncts[0])
	if strings.HasPrefix(firstLower, "not") && len(firstLower) > 3 {
		afterNot := strings.TrimSpace(conjuncts[0][3:])
		if afterNot != "" && afterNot[0] != '(' && isASCIIWhitespace(conjuncts[0][3]) {
			clauseNegated = true
			conjuncts[0] = afterNot
		}
	}

	hasFalseAtom := false
	var remaining []string
	for _, part := range conjuncts {
		body := strings.TrimSpace(part)
		localNeg := false
		if len(body) > 3 && strings.EqualFold(body[:3], "not") {
			rest := strings.TrimSpace(body[3:])
			if strings.HasPrefix(rest, "(") {
				localNeg = true
				body = rest
			}
		}

		sub := reSchemeParenAtom.FindStringSubmatch(body)
		if len(sub) != 2 {
			remaining = append(remaining, strings.TrimSpace(part))
			continue
		}

		schemeVal := strings.ToLower(strings.TrimSpace(sub[1]))
		baseMatch := (schemeVal == "dark" || schemeVal == "light") && schemeVal == targetScheme
		atomMatch := baseMatch
		if localNeg {
			atomMatch = !baseMatch
		}
		if !atomMatch {
			hasFalseAtom = true
		}
	}

	if hasFalseAtom {
		if !clauseNegated {
			return "false", ""
		}
		return "true", ""
	}

	isTrivial := len(remaining) == 0 || (len(remaining) == 1 && reTrivialScreen.MatchString(remaining[0]))
	if isTrivial {
		if clauseNegated {
			return "false", ""
		}
		return "true", ""
	}

	rebuilt := strings.Join(remaining, " and ")
	if clauseNegated {
		rebuilt = "not " + rebuilt
	}
	return "keep", rebuilt
}

func isASCIIWhitespace(b byte) bool {
	return b == ' ' || b == '\t' || b == '\r' || b == '\n'
}
