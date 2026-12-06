package notify

import (
	"encoding/json"
	"sync"
)

// Event 表示通过 SSE 实时推送至前端面板的事件包
type Event struct {
	Type    string `json:"type"`
	Payload any    `json:"payload"`
}

// Hub 管理所有在线浏览器 SSE 订阅端并广播实时状态
type Hub struct {
	mu          sync.RWMutex
	clients     map[chan []byte]struct{}
	seenMsgMu   sync.Mutex
	maxMsgID    int64
	recentMsgID map[int64]struct{}
}

// NewHub 创建 SSE 广播中心
func NewHub() *Hub {
	return &Hub{
		clients:     make(map[chan []byte]struct{}),
		recentMsgID: make(map[int64]struct{}),
	}
}

// SeedMaxMessageID 初始化已知最大邮件 ID 基线（避免启动时重复推送历史存量邮件）
func (h *Hub) SeedMaxMessageID(id int64) {
	h.seenMsgMu.Lock()
	if id > h.maxMsgID {
		h.maxMsgID = id
	}
	h.seenMsgMu.Unlock()
}

// LastBroadcastMessageID 返回当前总线已观测/已推送的最高邮件 ID
func (h *Hub) LastBroadcastMessageID() int64 {
	h.seenMsgMu.Lock()
	defer h.seenMsgMu.Unlock()
	return h.maxMsgID
}

func (h *Hub) markMessageBroadcasted(id int64) bool {
	if id <= 0 {
		return true
	}
	h.seenMsgMu.Lock()
	defer h.seenMsgMu.Unlock()
	if _, dup := h.recentMsgID[id]; dup {
		return false
	}
	if len(h.recentMsgID) >= 512 {
		// 清理远早于当前水位的历史幂等集合，保持常数内存
		cutoff := h.maxMsgID - 256
		for k := range h.recentMsgID {
			if k < cutoff {
				delete(h.recentMsgID, k)
			}
		}
	}
	h.recentMsgID[id] = struct{}{}
	if id > h.maxMsgID {
		h.maxMsgID = id
	}
	return true
}

// Subscribe 注册一个新的 SSE 客户端通道及取消函数
func (h *Hub) Subscribe() (<-chan []byte, func()) {
	ch := make(chan []byte, 64)
	h.mu.Lock()
	h.clients[ch] = struct{}{}
	h.mu.Unlock()

	unsubscribe := func() {
		h.mu.Lock()
		if _, ok := h.clients[ch]; ok {
			delete(h.clients, ch)
			close(ch)
		}
		h.mu.Unlock()
	}
	return ch, unsubscribe
}

// Broadcast 将事件序列化后非阻塞分发给所有在线前端页面（对 new_message 自动按 ID 幂等去重）
func (h *Hub) Broadcast(eventType string, payload any) {
	raw, err := json.Marshal(Event{
		Type:    eventType,
		Payload: payload,
	})
	if err != nil {
		return
	}

	if eventType == "new_message" {
		var meta struct {
			Payload struct {
				ID int64 `json:"id"`
			} `json:"payload"`
		}
		if json.Unmarshal(raw, &meta) == nil && meta.Payload.ID > 0 {
			if !h.markMessageBroadcasted(meta.Payload.ID) {
				return
			}
		}
	}

	h.mu.RLock()
	defer h.mu.RUnlock()

	for ch := range h.clients {
		select {
		case ch <- raw:
		default:
			// 慢客户端丢弃旧帧，绝不阻塞收件协程
		}
	}
}
