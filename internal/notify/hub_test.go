package notify

import (
	"testing"

	"mailbox-hub/internal/store"
)

func TestHubBroadcastDirectIDDeduplication(t *testing.T) {
	h := NewHub()
	ch, unsub := h.Subscribe()
	defer unsub()

	// 1. store.MessageSummary 值类型首次广播放行，重复 ID 被直接拦截
	h.Broadcast("new_message", store.MessageSummary{ID: 101, Subject: "First"})
	h.Broadcast("new_message", store.MessageSummary{ID: 101, Subject: "Duplicate value"})
	// 2. *store.MessageSummary 指针类型同 ID 同样被拦截，新 ID 放行
	h.Broadcast("new_message", &store.MessageSummary{ID: 101, Subject: "Duplicate ptr"})
	h.Broadcast("new_message", &store.MessageSummary{ID: 102, Subject: "Second ptr"})
	// 3. map[string]any 与匿名结构体含 ID 字段同样支持幂等拦截
	h.Broadcast("new_message", map[string]any{"id": int64(102)})
	h.Broadcast("new_message", struct {
		ID int64 `json:"id"`
	}{ID: 103})
	h.Broadcast("new_message", struct {
		ID int64 `json:"id"`
	}{ID: 103})

	var received int
	for {
		select {
		case <-ch:
			received++
		default:
			goto done
		}
	}
done:
	if received != 3 {
		t.Fatalf("expected exactly 3 deduplicated new_message events (101, 102, 103), got %d", received)
	}
	if gotMax := h.LastBroadcastMessageID(); gotMax != 103 {
		t.Fatalf("expected LastBroadcastMessageID=103, got %d", gotMax)
	}
}

func TestHubCloseAllRejectsLateSubscribers(t *testing.T) {
	h := NewHub()
	ch1, _ := h.Subscribe()
	h.CloseAll()

	if _, open := <-ch1; open {
		t.Fatal("existing subscriber channel must be closed after CloseAll")
	}
	ch2, unsub2 := h.Subscribe()
	defer unsub2()
	if _, open := <-ch2; open {
		t.Fatal("late subscriber after CloseAll must receive an already-closed channel immediately")
	}
	if h.ClientCount() != 0 {
		t.Fatalf("expected 0 clients after CloseAll, got %d", h.ClientCount())
	}
}
