package mail

import (
	"bufio"
	"bytes"
	"net"
	"strconv"
)

// imapWireNormalizerConn 在不触碰任何 IMAP Literal ({N}\r\n) 原始载荷与双引号字符串内容的前提下，
// 针对非标 IMAP 服务端（如腾讯 QQ / Foxmail XMIMAP4Server 在 UID FETCH 响应中输出 "* 1 FETCH (UID 100 )\r\n"）
// 清理 untagged FETCH 控制段括号内非法的首尾空格与重复分隔空格，防止 go-imap/v2 imapwire 解码器抛出
// `expected msg-att name, got ")"` 导致会话死循环重连。
type imapWireNormalizerConn struct {
	net.Conn
	br               *bufio.Reader
	out              bytes.Buffer
	pendingErr       error
	literalRemaining int64

	inFetch        bool
	parenDepth     int
	inQuote        bool
	escaped        bool
	afterOpenParen bool
}

func newIMAPWireNormalizerConn(conn net.Conn) net.Conn {
	if conn == nil {
		return nil
	}
	if _, ok := conn.(*imapWireNormalizerConn); ok {
		return conn
	}
	return &imapWireNormalizerConn{
		Conn: conn,
		br:   bufio.NewReaderSize(conn, 32*1024),
	}
}

func (c *imapWireNormalizerConn) resetFetchState() {
	c.inFetch = false
	c.parenDepth = 0
	c.inQuote = false
	c.escaped = false
	c.afterOpenParen = false
}

func (c *imapWireNormalizerConn) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}

	for {
		if c.out.Len() > 0 {
			return c.out.Read(p)
		}
		if c.pendingErr != nil {
			err := c.pendingErr
			c.pendingErr = nil
			return 0, err
		}

		// 处于 IMAP Literal ({N}\r\n) 原始字节块内部时，严格按字节计数零拷贝原样流式透传，绝不篡改邮件正文或附件
		if c.literalRemaining > 0 {
			limit := len(p)
			if int64(limit) > c.literalRemaining {
				limit = int(c.literalRemaining)
			}
			n, err := c.br.Read(p[:limit])
			c.literalRemaining -= int64(n)
			return n, err
		}

		line, err := c.br.ReadBytes('\n')
		if len(line) == 0 {
			return 0, err
		}
		// 若未读到完整行（如连接半途 EOF 或超时），原样吐出残帧并保留错误，不作语法改写
		if line[len(line)-1] != '\n' {
			c.resetFetchState()
			_, _ = c.out.Write(line)
			c.pendingErr = err
			return c.out.Read(p)
		}

		c.processControlLine(line)
		if err != nil {
			c.pendingErr = err
		}
	}
}

func (c *imapWireNormalizerConn) processControlLine(line []byte) {
	body := line[:len(line)-1]
	eol := "\n"
	if len(body) > 0 && body[len(body)-1] == '\r' {
		body = body[:len(body)-1]
		eol = "\r\n"
	}

	if !c.inFetch {
		fetchEndIdx, openParenIdx, ok := matchUntaggedFetchOpenParen(body)
		if !ok {
			_, _ = c.out.Write(line)
			return
		}
		_, _ = c.out.Write(body[:fetchEndIdx])
		_ = c.out.WriteByte(' ')
		c.inFetch = true
		c.parenDepth = 0
		c.inQuote = false
		c.escaped = false
		c.afterOpenParen = false
		c.sanitizeFetchControlSegment(body[openParenIdx:], eol)
		return
	}

	c.sanitizeFetchControlSegment(body, eol)
}

func (c *imapWireNormalizerConn) sanitizeFetchControlSegment(seg []byte, eol string) {
	lastUnquotedBraceIdx := -1
	closedTopLevel := false

	for i := 0; i < len(seg); {
		ch := seg[i]
		if c.inQuote {
			_ = c.out.WriteByte(ch)
			if c.escaped {
				c.escaped = false
			} else if ch == '\\' {
				c.escaped = true
			} else if ch == '"' {
				c.inQuote = false
			}
			i++
			continue
		}

		switch ch {
		case '"':
			c.inQuote = true
			c.escaped = false
			c.afterOpenParen = false
			_ = c.out.WriteByte('"')
			i++

		case '(':
			c.parenDepth++
			c.afterOpenParen = true
			_ = c.out.WriteByte('(')
			i++

		case ')':
			if c.parenDepth > 0 {
				c.parenDepth--
			}
			c.afterOpenParen = false
			_ = c.out.WriteByte(')')
			i++
			if c.parenDepth == 0 {
				closedTopLevel = true
				rest := seg[i:]
				if len(bytes.TrimLeft(rest, " ")) > 0 {
					_, _ = c.out.Write(rest)
				}
				i = len(seg)
			}

		case ' ':
			j := i + 1
			for j < len(seg) && seg[j] == ' ' {
				j++
			}
			if c.parenDepth > 0 {
				if c.afterOpenParen {
					// 剥离 '(' 后紧跟的非标前导空格，如 "( UID 100)" 或 "( )"
					i = j
					continue
				}
				if j < len(seg) && seg[j] == ')' {
					// 剥离 ')' 前紧跟的非标尾随空格，如 "* 1 FETCH (UID 100 )" 或 "(\Seen )"
					i = j
					continue
				}
				if j == len(seg) {
					// 剥离控制行末尾紧邻 CRLF 的冗余空格
					i = j
					continue
				}
				// 将括号内属性之间的多空格折叠为单个标准 SP
				_ = c.out.WriteByte(' ')
				i = j
				continue
			}
			_, _ = c.out.Write(seg[i:j])
			i = j

		default:
			if ch == '{' {
				lastUnquotedBraceIdx = i
			}
			c.afterOpenParen = false
			_ = c.out.WriteByte(ch)
			i++
		}
	}

	_, _ = c.out.WriteString(eol)

	if closedTopLevel || c.parenDepth <= 0 {
		c.resetFetchState()
		return
	}

	// 仅当未闭合括号且行尾存在引号外的 IMAP Literal 声明（如 "{4096}" 或 "{0}"）时，才保持跨行 FETCH 续行状态；
	// 否则说明服务端发出了残缺单行，立即重置状态机防止跨响应污染下一条命令。
	if !c.inQuote && lastUnquotedBraceIdx >= 0 {
		if litSize, ok := parseTrailingLiteralSize(seg, lastUnquotedBraceIdx); ok {
			c.literalRemaining = litSize
			return
		}
	}
	c.resetFetchState()
}

// matchUntaggedFetchOpenParen 匹配形如 "* 123 FETCH (" 的响应前缀，返回 "FETCH" 词尾位置与首个 '(' 位置
func matchUntaggedFetchOpenParen(body []byte) (fetchEndIdx int, openParenIdx int, ok bool) {
	n := len(body)
	if n < 11 || body[0] != '*' {
		return 0, 0, false
	}
	i := 1
	if i >= n || body[i] != ' ' {
		return 0, 0, false
	}
	for i < n && body[i] == ' ' {
		i++
	}
	digitStart := i
	for i < n && body[i] >= '0' && body[i] <= '9' {
		i++
	}
	if i == digitStart || i >= n || body[i] != ' ' {
		return 0, 0, false
	}
	for i < n && body[i] == ' ' {
		i++
	}
	if i+5 > n || !equalFoldASCII(body[i:i+5], "FETCH") {
		return 0, 0, false
	}
	fetchEnd := i + 5
	i = fetchEnd
	for i < n && body[i] == ' ' {
		i++
	}
	if i >= n || body[i] != '(' {
		return 0, 0, false
	}
	return fetchEnd, i, true
}

func parseTrailingLiteralSize(seg []byte, braceIdx int) (int64, bool) {
	trimmed := bytes.TrimRight(seg, " ")
	if braceIdx < 0 || braceIdx >= len(trimmed) || trimmed[braceIdx] != '{' || trimmed[len(trimmed)-1] != '}' {
		return 0, false
	}
	inner := trimmed[braceIdx+1 : len(trimmed)-1]
	if len(inner) > 0 && inner[len(inner)-1] == '+' {
		inner = inner[:len(inner)-1]
	}
	if len(inner) == 0 {
		return 0, false
	}
	for _, b := range inner {
		if b < '0' || b > '9' {
			return 0, false
		}
	}
	size, err := strconv.ParseInt(string(inner), 10, 64)
	if err != nil || size < 0 {
		return 0, false
	}
	return size, true
}

func equalFoldASCII(b []byte, upper string) bool {
	if len(b) != len(upper) {
		return false
	}
	for i := 0; i < len(b); i++ {
		ch := b[i]
		if ch >= 'a' && ch <= 'z' {
			ch -= 'a' - 'A'
		}
		if ch != upper[i] {
			return false
		}
	}
	return true
}
