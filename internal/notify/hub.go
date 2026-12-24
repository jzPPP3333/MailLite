package notify

import (
	"encoding/json"
	"reflect"
	"sync"
	"sync/atomic"

	"mailbox-hub/internal/store"
)

// Event 表示通过 SSE 实时推送至前端面板的事件包
type Event struct {
	Type    string `json:"type"`
	Payload any    `json:"payload"`
}

// Hub 管理所有在线浏览器 SSE 订阅端并广播实时状态
type Hub struct {
	mu                 sync.RWMutex
	clients            map[chan []byte]struct{}
	closed             bool
	seenMsgMu          sync.Mutex
	maxMsgID           int64
	recentMsgID        map[int64]struct{}
	silentIngestActive atomic.Int32
	desktopClients     atomic.Int32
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

// BeginSilentIngest 标记后台正在执行历史邮件静默落库，暂缓外部水位补偿巡检以消除微秒级竞态窗口
func (h *Hub) BeginSilentIngest() {
	if h != nil {
		h.silentIngestActive.Add(1)
	}
}

// EndSilentIngest 结束单次历史邮件静默落库临界区
func (h *Hub) EndSilentIngest() {
	if h != nil {
		h.silentIngestActive.Add(-1)
	}
}

// IsSilentIngestActive 返回当前是否存在正在落库中的静默历史回填写操作
func (h *Hub) IsSilentIngestActive() bool {
	return h != nil && h.silentIngestActive.Load() > 0
}

// TrackDesktopClient 登记一个活跃的本机桌面宿主 SSE 订阅端，返回幂等的注销闭包
func (h *Hub) TrackDesktopClient() func() {
	if h == nil {
		return func() {}
	}
	h.desktopClients.Add(1)
	var once sync.Once
	return func() {
		once.Do(func() {
			h.desktopClients.Add(-1)
		})
	}
}

// HasDesktopClient 返回当前是否有本机桌面宿主正在附着订阅 SSE（用于抑制后台服务重复弹 osascript 通知）
func (h *Hub) HasDesktopClient() bool {
	return h != nil && h.desktopClients.Load() > 0
}

// SuppressMessageBroadcast 将静默回填的历史邮件 ID 记入已处理集合并推进水位，防止补偿巡检将其误推为实时 new_message
func (h *Hub) SuppressMessageBroadcast(id int64) {
	if h != nil {
		h.markMessageBroadcasted(id)
	}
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
	if h.closed {
		h.mu.Unlock()
		close(ch)
		return ch, func() {}
	}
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

// ClientCount 返回当前在线订阅 SSE 事件流的浏览器客户端数量
func (h *Hub) ClientCount() int {
	if h == nil {
		return 0
	}
	h.mu.RLock()
	n := len(h.clients)
	h.mu.RUnlock()
	return n
}

// CloseAll 主动关闭全部在线 SSE 客户端订阅通道并拒绝后续新订阅，供服务优雅退出或自更新热重启时秒级释放长连接
func (h *Hub) CloseAll() {
	if h == nil {
		return
	}
	h.mu.Lock()
	h.closed = true
	for ch := range h.clients {
		delete(h.clients, ch)
		close(ch)
	}
	h.mu.Unlock()
}

type messageIDProvider interface {
	GetID() int64
}

func extractNewMessageID(payload any) (int64, bool) {
	switch v := payload.(type) {
	case nil:
		return 0, true
	case store.MessageSummary:
		return v.ID, true
	case *store.MessageSummary:
		if v == nil {
			return 0, true
		}
		return v.ID, true
	case store.MessageDetail:
		return v.ID, true
	case *store.MessageDetail:
		if v == nil {
			return 0, true
		}
		return v.ID, true
	case messageIDProvider:
		return v.GetID(), true
	case map[string]int64:
		return v["id"], true
	case map[string]any:
		raw, ok := v["id"]
		if !ok {
			return 0, true
		}
		switch idVal := raw.(type) {
		case int64:
			return idVal, true
		case int:
			return int64(idVal), true
		case uint32:
			return int64(idVal), true
		case float64:
			return int64(idVal), true
		}
	}

	rv := reflect.ValueOf(payload)
	if rv.Kind() == reflect.Pointer {
		if rv.IsNil() {
			return 0, true
		}
		rv = rv.Elem()
	}
	if rv.Kind() == reflect.Struct {
		f := rv.FieldByName("ID")
		if f.IsValid() {
			switch f.Kind() {
			case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
				return f.Int(), true
			case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
				return int64(f.Uint()), true
			}
		}
	}
	return 0, false
}

// Broadcast 将事件序列化后非阻塞分发给所有在线前端页面（对 new_message 直接提取 ID 幂等去重）
func (h *Hub) Broadcast(eventType string, payload any) {
	if eventType == "new_message" {
		if msgID, ok := extractNewMessageID(payload); ok {
			if msgID > 0 && !h.markMessageBroadcasted(msgID) {
				return
			}
		} else {
			// 极端自定义 JSON 映射结构兜底兼容
			if rawProbe, err := json.Marshal(payload); err == nil {
				var meta struct {
					ID int64 `json:"id"`
				}
				if json.Unmarshal(rawProbe, &meta) == nil && meta.ID > 0 && !h.markMessageBroadcasted(meta.ID) {
					return
				}
			}
		}
	}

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
