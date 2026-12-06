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
	mu      sync.RWMutex
	clients map[chan []byte]struct{}
}

// NewHub 创建 SSE 广播中心
func NewHub() *Hub {
	return &Hub{
		clients: make(map[chan []byte]struct{}),
	}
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

// Broadcast 将事件序列化后非阻塞分发给所有在线前端页面
func (h *Hub) Broadcast(eventType string, payload any) {
	raw, err := json.Marshal(Event{
		Type:    eventType,
		Payload: payload,
	})
	if err != nil {
		return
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
