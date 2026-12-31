package mail

import (
	"errors"
	"net"
	"sort"
	"strings"
	"sync/atomic"
	"time"

	"github.com/emersion/go-imap/v2"

	"mailbox-hub/internal/config"
)

// AccountSyncStats is the in-memory health snapshot for one account.
type AccountSyncStats struct {
	AccountID           int64  `json:"account_id"`
	LastSyncAt          string `json:"last_sync_at"`
	ConsecutiveFailures int    `json:"consecutive_failures"`
	LastSyncDurationMs  int64  `json:"last_sync_duration_ms"`
	IdleHits            int64  `json:"idle_hits"`
	LastErrorKind       string `json:"last_error_kind"`
}

type accountSyncStats struct {
	lastSyncAt          atomic.Value // string
	consecutiveFailures atomic.Int64
	lastSyncDurationMs  atomic.Int64
	idleHits            atomic.Int64
	lastErrorKind       atomic.Value // string
}

func newAccountSyncStats() *accountSyncStats {
	s := &accountSyncStats{}
	s.lastSyncAt.Store("")
	s.lastErrorKind.Store("")
	return s
}

func (m *Manager) syncStatsFor(accountID int64) *accountSyncStats {
	if m == nil || accountID <= 0 {
		return nil
	}
	m.syncStatsMu.Lock()
	defer m.syncStatsMu.Unlock()
	if m.syncStats == nil {
		m.syncStats = make(map[int64]*accountSyncStats)
	}
	if s := m.syncStats[accountID]; s != nil {
		return s
	}
	s := newAccountSyncStats()
	m.syncStats[accountID] = s
	return s
}

func (m *Manager) recordSyncResult(accountID int64, _ time.Duration, err error) {
	if !config.IsLite {
		return
	}
	s := m.syncStatsFor(accountID)
	if s == nil {
		return
	}
	s.lastSyncAt.Store(time.Now().UTC().Format(time.RFC3339))
	if err == nil {
		s.consecutiveFailures.Store(0)
		s.lastErrorKind.Store("")
		return
	}
	// A failed session duration is the lifetime of a connection and is not a
	// sync duration. Keep the last operation duration from recordSyncHeartbeat.
	s.consecutiveFailures.Add(1)
	s.lastErrorKind.Store(syncErrorKind(err))
}

func (m *Manager) recordSyncHeartbeat(accountID int64, duration time.Duration) {
	if !config.IsLite {
		return
	}
	s := m.syncStatsFor(accountID)
	if s == nil {
		return
	}
	s.lastSyncAt.Store(time.Now().UTC().Format(time.RFC3339))
	s.lastSyncDurationMs.Store(duration.Milliseconds())
	s.consecutiveFailures.Store(0)
	s.lastErrorKind.Store("")
}

func (m *Manager) recordIdleHit(accountID int64) {
	if !config.IsLite {
		return
	}
	if s := m.syncStatsFor(accountID); s != nil {
		s.idleHits.Add(1)
	}
}

func syncErrorKind(err error) string {
	if err == nil {
		return ""
	}
	if errors.Is(err, errAccountDisabled) {
		return "account_disabled"
	}
	if IsAuthFailure(err) {
		return "auth"
	}
	if isThrottleOrQuotaError(err) {
		return "throttle"
	}
	var netErr net.Error
	if errors.As(err, &netErr) {
		return "network"
	}
	var imapErr *imap.Error
	if errors.As(err, &imapErr) {
		return "imap"
	}
	if strings.Contains(strings.ToLower(err.Error()), "timeout") {
		return "timeout"
	}
	return "sync"
}

// Stats returns account snapshots ordered by AccountID (OnlyIn-only).
func (m *Manager) Stats() []AccountSyncStats {
	if !config.IsLite || m == nil {
		return []AccountSyncStats{}
	}
	ids := make(map[int64]struct{})
	if m.store != nil {
		if accounts, err := m.store.ListAccounts(); err == nil {
			for _, account := range accounts {
				if account.ID > 0 {
					ids[account.ID] = struct{}{}
				}
			}
		}
	}
	m.mu.RLock()
	for accountID := range m.workers {
		ids[accountID] = struct{}{}
	}
	m.mu.RUnlock()
	m.syncStatsMu.Lock()
	for accountID := range m.syncStats {
		ids[accountID] = struct{}{}
	}
	m.syncStatsMu.Unlock()

	ordered := make([]int64, 0, len(ids))
	for accountID := range ids {
		ordered = append(ordered, accountID)
	}
	sort.Slice(ordered, func(i, j int) bool { return ordered[i] < ordered[j] })
	out := make([]AccountSyncStats, 0, len(ordered))
	for _, accountID := range ordered {
		s := m.syncStatsFor(accountID)
		out = append(out, AccountSyncStats{
			AccountID:           accountID,
			LastSyncAt:          s.lastSyncAt.Load().(string),
			ConsecutiveFailures: int(s.consecutiveFailures.Load()),
			LastSyncDurationMs:  s.lastSyncDurationMs.Load(),
			IdleHits:            s.idleHits.Load(),
			LastErrorKind:       s.lastErrorKind.Load().(string),
		})
	}
	return out
}
