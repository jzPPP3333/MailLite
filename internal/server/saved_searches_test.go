package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func newSavedSearchTestServer(t *testing.T) *Server {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18922,
		DataDir:    dir,
		DisableKey: true,
	}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "saved-searches.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return New(cfg, st, nil, notify.NewHub())
}

func savedSearchRequest(t *testing.T, srv *Server, method, target, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, "http://localhost"+target, bytes.NewBufferString(body))
	req.RemoteAddr = "127.0.0.1:41000"
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	return rec
}

func TestSavedSearchAPICRUDClosedLoop(t *testing.T) {
	srv := newSavedSearchTestServer(t)

	// 初始列表为空数组。
	rec := savedSearchRequest(t, srv, http.MethodGet, "/api/saved-searches", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET 初始列表期望 200，实际 %d: %s", rec.Code, rec.Body.String())
	}
	var initial []store.SavedSearch
	if err := json.Unmarshal(rec.Body.Bytes(), &initial); err != nil {
		t.Fatalf("解析初始列表失败: %v body=%s", err, rec.Body.String())
	}
	if len(initial) != 0 {
		t.Fatalf("初始列表应为空: %+v", initial)
	}

	// POST 创建。
	createBody := `{"name":"Stripe 账单","query":"from:billing@stripe.com has:attachment","account_id":3,"filter":"unread","pinned":true,"sort_order":5}`
	rec = savedSearchRequest(t, srv, http.MethodPost, "/api/saved-searches", createBody)
	if rec.Code != http.StatusCreated {
		t.Fatalf("POST 创建期望 201，实际 %d: %s", rec.Code, rec.Body.String())
	}
	var created store.SavedSearch
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("解析创建响应失败: %v body=%s", err, rec.Body.String())
	}
	if created.ID <= 0 || created.Name != "Stripe 账单" || created.Query != "from:billing@stripe.com has:attachment" || created.AccountID != 3 || created.Filter != "unread" || !created.Pinned || created.SortOrder != 5 {
		t.Fatalf("创建响应字段异常: %+v", created)
	}

	// POST 校验错误应返回 400。
	rec = savedSearchRequest(t, srv, http.MethodPost, "/api/saved-searches", `{"name":"","query":"x"}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("无效创建期望 400，实际 %d: %s", rec.Code, rec.Body.String())
	}

	// GET 列表包含新建记录。
	rec = savedSearchRequest(t, srv, http.MethodGet, "/api/saved-searches", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET 列表期望 200，实际 %d: %s", rec.Code, rec.Body.String())
	}
	var list []store.SavedSearch
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析列表失败: %v", err)
	}
	if len(list) != 1 || list[0].ID != created.ID {
		t.Fatalf("列表未包含新建记录: %+v", list)
	}

	// PUT 更新。
	updateBody := `{"name":"Stripe 发票","query":"from:billing@stripe.com filename:invoice","account_id":0,"filter":"all","pinned":false,"sort_order":1}`
	rec = savedSearchRequest(t, srv, http.MethodPut, fmt.Sprintf("/api/saved-searches/%d", created.ID), updateBody)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT 更新期望 200，实际 %d: %s", rec.Code, rec.Body.String())
	}
	var updated store.SavedSearch
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("解析更新响应失败: %v", err)
	}
	if updated.ID != created.ID || updated.Name != "Stripe 发票" || updated.Query != "from:billing@stripe.com filename:invoice" || updated.Pinned {
		t.Fatalf("更新响应字段异常: %+v", updated)
	}

	// PUT 不存在 ID 返回 404。
	rec = savedSearchRequest(t, srv, http.MethodPut, "/api/saved-searches/999999", updateBody)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("更新不存在记录期望 404，实际 %d: %s", rec.Code, rec.Body.String())
	}

	// DELETE 删除。
	rec = savedSearchRequest(t, srv, http.MethodDelete, fmt.Sprintf("/api/saved-searches/%d", created.ID), "")
	if rec.Code != http.StatusOK {
		t.Fatalf("DELETE 期望 200，实际 %d: %s", rec.Code, rec.Body.String())
	}
	rec = savedSearchRequest(t, srv, http.MethodGet, "/api/saved-searches", "")
	var afterDelete []store.SavedSearch
	if err := json.Unmarshal(rec.Body.Bytes(), &afterDelete); err != nil {
		t.Fatalf("解析删除后列表失败: %v", err)
	}
	if len(afterDelete) != 0 {
		t.Fatalf("删除后列表应为空: %+v", afterDelete)
	}

	// 重复删除与非法 ID 处理。
	rec = savedSearchRequest(t, srv, http.MethodDelete, fmt.Sprintf("/api/saved-searches/%d", created.ID), "")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("重复删除期望 404，实际 %d: %s", rec.Code, rec.Body.String())
	}
	rec = savedSearchRequest(t, srv, http.MethodDelete, "/api/saved-searches/not-a-number", "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("非法 ID 期望 400，实际 %d: %s", rec.Code, rec.Body.String())
	}
}

func TestSearchAPIInvalidRegexpReturnsBadRequest(t *testing.T) {
	srv := newSavedSearchTestServer(t)

	rec := savedSearchRequest(t, srv, http.MethodGet, "/api/messages?search=re%3A%28&limit=10", "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("非法 regex 搜索期望 400，实际 %d: %s", rec.Code, rec.Body.String())
	}
	if !bytes.Contains(rec.Body.Bytes(), []byte("正则")) {
		t.Fatalf("非法 regex 搜索应返回清晰参数错误: %s", rec.Body.String())
	}
}