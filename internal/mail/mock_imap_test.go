package mail

import (
	"bufio"
	"fmt"
	"net"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/emersion/go-imap/v2/imapclient"
)

// mockIMAP records complete commands without their tags, including UID STORE.
// It exposes empty mailboxes and rejects unknown commands instead of silently
// acknowledging an unexpected write.
type mockIMAP struct {
	client   *imapclient.Client
	conn     net.Conn
	mu       sync.Mutex
	commands []string
}

func newMockIMAP(t *testing.T) *mockIMAP {
	t.Helper()
	m := &mockIMAP{}
	m.client, m.conn = dialMockIMAPSession(t, m.serve)
	t.Cleanup(func() { _ = m.client.Close() })
	return m
}

func (m *mockIMAP) snapshot() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return slices.Clone(m.commands)
}

func (m *mockIMAP) serve(conn net.Conn) {
	fmt.Fprint(conn, "* PREAUTH [CAPABILITY IMAP4rev1] ready\r\n")
	scanner := bufio.NewScanner(conn)
	for scanner.Scan() {
		tag, command, ok := strings.Cut(scanner.Text(), " ")
		if !ok {
			return
		}
		m.mu.Lock()
		m.commands = append(m.commands, command)
		m.mu.Unlock()

		verb, _, _ := strings.Cut(command, " ")
		switch strings.ToUpper(verb) {
		case "EXAMINE", "SELECT":
			mode := "READ-ONLY"
			if strings.EqualFold(verb, "SELECT") {
				mode = "READ-WRITE"
			}
			fmt.Fprintf(conn, "* 0 EXISTS\r\n* OK [UIDVALIDITY 7] valid\r\n* OK [UIDNEXT 1] next\r\n%s OK [%s] selected\r\n", tag, mode)
		case "NOOP":
			fmt.Fprintf(conn, "%s OK completed\r\n", tag)
		default:
			fmt.Fprintf(conn, "%s BAD unexpected command\r\n", tag)
		}
	}
}
