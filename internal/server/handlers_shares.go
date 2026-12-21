package server

import (
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	template "html/template"

	"golang.org/x/sync/semaphore"
	"golang.org/x/time/rate"

	"mailbox-hub/internal/store"
)

const (
	shareLimiterRatePerSec    = 2
	shareLimiterBurst         = 8
	shareLimiterMaxBuckets    = 2048
	sharePollConcurrencyLimit = 3
	sharePollMaxWaitSec       = 25
	sharePollFallbackSec      = 2
	shareFeedDefaultLimit     = 50
	shareFeedMaxLimit         = 100
)

//go:embed templates/share_view.html
var shareViewHTMLTemplate string

// shareViewScript 为内联单页的唯一脚本正文，初始化期据此计算精确 CSP sha256 摘要
const shareViewScript = `(function(){
var L={zh:{g:"临时只读分享",a:"自动刷新",r:"立即刷新",l:"加载中…",n:"剩余 ",c:" 封邮件",i:"令牌缺失或无效。",x:"链接已失效或已过期。",e:"暂无新邮件。",s:"（无主题）",f:"发件人",o:"验证码",p:"复制验证码",d:"已复制",v:"验证链接"},en:{g:"Read-only Share",a:"Auto refresh",r:"Refresh now",l:"Loading...",n:"Expires in ",c:" messages",i:"Missing or invalid token.",x:"Link expired or revoked.",e:"No new messages yet.",s:"(No subject)",f:"From",o:"Code",p:"Copy code",d:"Copied",v:"Verify link"}};
function P(){try{var s=localStorage.getItem("mh_lang");if(s==="en"||s==="zh")return s;}catch(e){}return (navigator.language||"").toLowerCase().indexOf("zh")===0?"zh":"en";}
var lang=P(),items=[],lastId=0,exp=null,tm=null,busy=false,stop=false,nk="";
function T(k){return L[lang][k]||"";}
function $(i){return document.getElementById(i);}
function E(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!==undefined)e.textContent=x;return e;}
var token=String(location.hash||"").replace(/^#/,"").trim(),legal=/^mhs_[0-9a-f]{64}$/i.test(token);
function note(k){nk=k;$("notice").textContent=T(k);$("notice").classList.remove("h");}
function hide(){nk="";$("notice").classList.add("h");}
function cp(t,b){if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(t).catch(function(){});b.textContent=T("d");setTimeout(function(){b.textContent=T("p");},1500);}
function card(m){var c=E("article","k");c.appendChild(E("h2","j",m.subject||T("s")));c.appendChild(E("div","i",T("f")+": "+(m.from_name?(m.from_name+" <"+(m.from_address||"")+">"):(m.from_address||""))+(m.received_at?" · "+new Date(m.received_at).toLocaleString():"")));if(m.otp_code){var b=E("div","o"),y=E("button","y",T("p"));y.onclick=function(){cp(m.otp_code,y);};b.appendChild(E("span","",T("o")));b.appendChild(E("span","v",m.otp_code));b.appendChild(y);c.appendChild(b);}var u=m.verify_url||"";if(/^https?:\/\//.test(u)){var a=E("a","x",T("v"));a.href=u;a.target="_blank";a.rel="noopener noreferrer";a.referrerPolicy="no-referrer";c.appendChild(a);}if(m.text_body)c.appendChild(E("pre","e",m.text_body));else if(m.snippet)c.appendChild(E("p","q",m.snippet));return c;}
function render(){var l=$("list");l.textContent="";for(var i=0;i<items.length;i++)l.appendChild(card(items[i]));$("empty").classList.toggle("h",items.length>0||stop);if(!items.length&&!stop)$("empty").textContent=T("e");}
function left(){if(!exp)return;var s=Math.max(0,Math.floor((exp.getTime()-Date.now())/1000));if(!s){stop=true;clearTimeout(tm);$("statusText").textContent="";note("x");return;}var h=Math.floor(s/3600),m=Math.floor(s%3600/60),x=s%60,p=function(n){return(n<10?"0":"")+n;};$("statusText").textContent=T("n")+(h?h+":":"")+p(m)+":"+p(x)+" · "+items.length+T("c");}
function ui(){var en=lang==="en";document.documentElement.lang=en?"en":"zh-CN";document.title="MailLite · "+T("g");$("tag").textContent=T("g");$("autoLabel").textContent=T("a");$("refresh").textContent=T("r");$("lang").textContent=en?"中文":"EN";if(nk)note(nk);if(legal&&!exp&&!stop)$("statusText").textContent=T("l");render();left();}
function plan(ms){if(stop)return;clearTimeout(tm);tm=setTimeout(function(){load($("auto").checked?20:0);},ms);}
function load(w){if(busy||stop)return;busy=true;fetch("/api/share/v1/feed?after_id="+lastId+"&wait_sec="+w,{headers:{"Authorization":"Bearer "+token,"Accept":"application/json"},cache:"no-store",referrerPolicy:"no-referrer"}).then(function(r){if(r.status===401){stop=true;note("x");return null;}if(r.status===429)return {y:1};if(!r.ok)throw 0;return r.json();}).then(function(d){if(!d||stop)return;if(d.y){if($("auto").checked)plan(3000);return;}if(d.expires_at){var e=new Date(d.expires_at);if(!isNaN(e.getTime()))exp=e;}var a=d.messages||[];if(a.length){for(var i=0;i<a.length;i++){if(a[i].id>lastId)lastId=a[i].id;items.push(a[i]);}render();}left();if($("auto").checked&&!stop)plan(d.suggested_poll_sec>0?d.suggested_poll_sec*1000:150);}).catch(function(){if(!stop&&$("auto").checked)plan(3000);}).then(function(){busy=false;});}
$("lang").onclick=function(){lang=lang==="en"?"zh":"en";try{localStorage.setItem("mh_lang",lang);}catch(e){}ui();};
$("auto").onchange=function(){if(this.checked){stop=false;hide();ui();load(20);}else clearTimeout(tm);};
$("refresh").onclick=function(){if(!stop){hide();load(0);}};
setInterval(left,1000);
if(!legal){stop=true;note("i");$("empty").classList.add("h");ui();}else{hide();ui();load(20);}
})();`

var (
	shareViewTemplate   = template.Must(template.New("share_view.html").Parse(shareViewHTMLTemplate))
	shareViewScriptHash = func() string {
		sum := sha256.Sum256([]byte(shareViewScript))
		return base64.StdEncoding.EncodeToString(sum[:])
	}()
	shareTokenPattern = regexp.MustCompile(`^mhs_[0-9a-fA-F]{64}$`)
)

type shareIPBucket struct {
	limiter  *rate.Limiter
	lastSeen time.Time
}

type createShareRequest struct {
	AccountID         int64    `json:"account_id"`
	Label             string   `json:"label"`
	AllowedRecipients []string `json:"allowed_recipients"`
	OTPOnly           bool     `json:"otp_only"`
	TTLSeconds        int      `json:"ttl_seconds"`
}

type shareFeedResponse struct {
	Messages         []store.SharedMessageView `json:"messages"`
	Count            int                       `json:"count"`
	ExpiresAt        time.Time                 `json:"expires_at"`
	WaitSec          int                       `json:"wait_sec"`
	SuggestedPollSec int                       `json:"suggested_poll_sec,omitempty"`
}

func (s *Server) initShareGate() {
	s.shareLimitMu.Lock()
	if s.shareLimiters == nil {
		s.shareLimiters = make(map[string]*shareIPBucket)
	}
	s.shareLimitMu.Unlock()
	if s.sharePollSem == nil {
		s.sharePollSem = semaphore.NewWeighted(sharePollConcurrencyLimit)
	}
}

func (s *Server) registerShareRoutes() {
	s.mux.HandleFunc("GET /s", s.handleSharePage)
	s.mux.HandleFunc("GET /s/{token}", s.handleShareRedirect)
	s.mux.HandleFunc("GET /api/share/v1/feed", s.handleShareFeed)
	s.mux.HandleFunc("GET /api/shares", s.handleListShares)
	s.mux.HandleFunc("POST /api/shares", s.handleCreateShare)
	s.mux.HandleFunc("POST /api/shares/{id}/revoke", s.handleRevokeShare)
	s.mux.HandleFunc("DELETE /api/shares/{id}", s.handleDeleteShare)
}

func sharePageCSP() string {
	return "default-src 'none'; script-src 'sha256-" + shareViewScriptHash + "'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
}

func (s *Server) handleSharePage(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Content-Security-Policy", sharePageCSP())
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Cache-Control", "no-store, no-cache, must-revalidate")
	h.Set("X-Frame-Options", "DENY")
	h.Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_ = shareViewTemplate.Execute(w, struct {
		Script template.JS
	}{Script: template.JS(shareViewScript)})
}

func (s *Server) handleShareRedirect(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cache-Control", "no-store")
	if !shareTokenPattern.MatchString(token) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Location", "/s#"+strings.ToLower(token))
	w.WriteHeader(http.StatusSeeOther)
}

func (s *Server) allowShareRequest(ip string) bool {
	s.initShareGate()
	s.shareLimitMu.Lock()
	defer s.shareLimitMu.Unlock()
	now := time.Now()
	bucket, ok := s.shareLimiters[ip]
	if !ok {
		if len(s.shareLimiters) >= shareLimiterMaxBuckets {
			var (
				expiredVictim string
				expiredSeen   time.Time
				oldestVictim  string
				oldestSeen    time.Time
			)
			for key, item := range s.shareLimiters {
				if now.Sub(item.lastSeen) > 30*time.Second {
					if expiredVictim == "" || item.lastSeen.Before(expiredSeen) {
						expiredVictim = key
						expiredSeen = item.lastSeen
					}
				}
				if oldestVictim == "" || item.lastSeen.Before(oldestSeen) {
					oldestVictim = key
					oldestSeen = item.lastSeen
				}
			}
			victim := expiredVictim
			if victim == "" {
				victim = oldestVictim
			}
			if victim != "" {
				delete(s.shareLimiters, victim)
			}
		}
		bucket = &shareIPBucket{limiter: rate.NewLimiter(rate.Limit(shareLimiterRatePerSec), shareLimiterBurst)}
		s.shareLimiters[ip] = bucket
	}
	bucket.lastSeen = now
	return bucket.limiter.Allow()
}

func extractShareBearerToken(header string) string {
	raw := strings.TrimSpace(header)
	if len(raw) < 7 || !strings.EqualFold(raw[:7], "bearer ") {
		return ""
	}
	return strings.TrimSpace(raw[7:])
}

func parseNonNegInt(raw string) int64 {
	v, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
	if err != nil || v < 0 {
		return 0
	}
	return v
}

func parseWaitSec(raw string) int {
	v, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || v < 0 {
		return 0
	}
	if v > sharePollMaxWaitSec {
		return sharePollMaxWaitSec
	}
	return v
}

func parseShareLimit(raw string) int {
	v, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || v <= 0 {
		return shareFeedDefaultLimit
	}
	if v > shareFeedMaxLimit {
		return shareFeedMaxLimit
	}
	return v
}

func isNewMessageEvent(raw []byte) bool {
	var evt struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(raw, &evt); err != nil {
		return false
	}
	return evt.Type == "new_message"
}

func (s *Server) handleShareFeed(w http.ResponseWriter, r *http.Request) {
	s.initShareGate()
	if !s.allowShareRequest(s.clientIP(r)) {
		writeError(w, http.StatusTooManyRequests, "请求过于频繁，请稍后再试")
		return
	}
	// 仅接受 Authorization: Bearer 头传递令牌，协议层拒绝 URL Query 令牌以防访问日志/Referer 泄漏
	if _, hasQueryToken := r.URL.Query()["token"]; hasQueryToken {
		writeError(w, http.StatusUnauthorized, "分享令牌无效")
		return
	}
	token := extractShareBearerToken(r.Header.Get("Authorization"))
	if token == "" || !store.IsValidShareToken(token) {
		writeError(w, http.StatusUnauthorized, "分享令牌无效")
		return
	}
	share, err := s.store.LookupActiveShareByToken(token)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "分享链接已失效或已过期")
		return
	}

	q := r.URL.Query()
	afterID := parseNonNegInt(q.Get("after_id"))
	waitSec := parseWaitSec(q.Get("wait_sec"))
	limit := parseShareLimit(q.Get("limit"))
	if afterID == 0 {
		_ = s.store.TouchShareAccess(share.ID)
	}

	messages, err := s.store.ListMessagesForShare(share, afterID, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	suggestedPollSec := 0
	if len(messages) == 0 && waitSec > 0 && s.hub != nil {
		if s.sharePollSem != nil && s.sharePollSem.TryAcquire(1) {
			ch, unsubscribe := s.hub.Subscribe()
			timer := time.NewTimer(time.Duration(waitSec) * time.Second)
		waitLoop:
			for {
				select {
				case <-r.Context().Done():
					break waitLoop
				case <-timer.C:
					break waitLoop
				case raw, open := <-ch:
					if !open {
						break waitLoop
					}
					if !isNewMessageEvent(raw) {
						continue
					}
					refreshed, qErr := s.store.ListMessagesForShare(share, afterID, limit)
					if qErr != nil {
						unsubscribe()
						timer.Stop()
						s.sharePollSem.Release(1)
						writeError(w, http.StatusInternalServerError, qErr.Error())
						return
					}
					if len(refreshed) > 0 {
						messages = refreshed
						break waitLoop
					}
				}
			}
			timer.Stop()
			unsubscribe()
			s.sharePollSem.Release(1)
		} else {
			// 长轮询槽位已满时不阻塞，直接返回空列表与建议轮询间隔
			suggestedPollSec = sharePollFallbackSec
		}
	}
	if messages == nil {
		messages = []store.SharedMessageView{}
	}
	writeJSON(w, http.StatusOK, shareFeedResponse{
		Messages:         messages,
		Count:            len(messages),
		ExpiresAt:        share.ExpiresAt,
		WaitSec:          waitSec,
		SuggestedPollSec: suggestedPollSec,
	})
}

func (s *Server) handleListShares(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusUnauthorized, "需要管理员权限")
		return
	}
	var accountID int64
	if raw := strings.TrimSpace(r.URL.Query().Get("account_id")); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed <= 0 {
			writeError(w, http.StatusBadRequest, "无效的账号 ID")
			return
		}
		accountID = parsed
	}
	list, err := s.store.ListAccountShares(accountID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if list == nil {
		list = []store.AccountShare{}
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleCreateShare(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusUnauthorized, "需要管理员权限")
		return
	}
	var req createShareRequest
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "请求参数格式错误") {
		return
	}
	if req.AccountID <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	share, rawToken, err := s.store.CreateAccountShare(req.AccountID, req.Label, req.AllowedRecipients, req.OTPOnly, req.TTLSeconds)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"share":      share,
		"token":      rawToken,
		"share_path": "/s#" + rawToken,
	})
}

func parseSharePathID(r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(strings.TrimSpace(r.PathValue("id")), 10, 64)
	if err != nil || id <= 0 {
		return 0, false
	}
	return id, true
}

func (s *Server) handleRevokeShare(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusUnauthorized, "需要管理员权限")
		return
	}
	id, ok := parseSharePathID(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的分享 ID")
		return
	}
	if err := s.store.RevokeAccountShare(id); err != nil {
		if err == store.ErrShareNotFound {
			writeError(w, http.StatusNotFound, "未找到该分享记录")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleDeleteShare(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusUnauthorized, "需要管理员权限")
		return
	}
	id, ok := parseSharePathID(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的分享 ID")
		return
	}
	if err := s.store.DeleteAccountShare(id); err != nil {
		if err == store.ErrShareNotFound {
			writeError(w, http.StatusNotFound, "未找到该分享记录")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
