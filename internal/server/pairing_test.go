package server

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func TestQRCodeAndPairingAndWaitOTP(t *testing.T) {
	u1 := "http://192.168.1.10:18888/api/pairing/claim?t=a1b2c3d4e5f60718293a4b5c&to=/tg"
	u2 := "otpauth://totp/MailLite:Admin?algorithm=SHA1&digits=6&issuer=MailLite&period=30&secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"

	for _, sample := range []string{u1, u2} {
		svg, err := RenderQRSVG(sample)
		if err != nil {
			t.Fatalf("RenderQRSVG(%q) failed: %v", sample, err)
		}
		if !strings.HasPrefix(svg, "<svg ") || !strings.Contains(svg, "<path ") {
			t.Fatalf("unexpected SVG output for %q", sample)
		}
	}

	// macOS 环境下调用系统 CoreImage CIDetectorTypeQRCode 真实验证苹果相机扫码 100% 识别
	if runtime.GOOS == "darwin" {
		if _, err := exec.LookPath("swift"); err == nil {
			tmp := t.TempDir()
			p1 := filepath.Join(tmp, "v4.png")
			p2 := filepath.Join(tmp, "v6.png")
			for idx, item := range []struct {
				text string
				path string
			}{{u1, p1}, {u2, p2}} {
				mat, mErr := EncodeQRMatrix(item.text)
				if mErr != nil {
					t.Fatalf("EncodeQRMatrix(%d) error: %v", idx, mErr)
				}
				if wErr := writeMatrixPNG(mat, item.path); wErr != nil {
					t.Fatalf("writeMatrixPNG error: %v", wErr)
				}
			}

			swiftSrc := `import Foundation
import CoreImage
let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])!
for path in CommandLine.arguments.dropFirst() {
    guard let img = CIImage(contentsOf: URL(fileURLWithPath: path)),
          let feat = (detector.features(in: img) as? [CIQRCodeFeature])?.first,
          let str = feat.messageString else {
        fputs("DECODE_FAILED\n", stderr)
        exit(2)
    }
    print(str)
}`
			scriptFile := filepath.Join(tmp, "check.swift")
			_ = os.WriteFile(scriptFile, []byte(swiftSrc), 0o600)
			out, sErr := exec.Command("swift", scriptFile, p1, p2).CombinedOutput()
			if sErr != nil {
				t.Fatalf("Apple CoreImage QR decode failed: %v, output=%s", sErr, string(out))
			}
			lines := strings.Split(strings.TrimSpace(string(out)), "\n")
			if len(lines) != 2 || strings.TrimSpace(lines[0]) != u1 || strings.TrimSpace(lines[1]) != u2 {
				t.Fatalf("decoded mismatch: got %q", lines)
			}
		}
	}

	// 验证一次性扫码配对登录、反追踪 CSP 与 ?wait=Ns 零延迟阻塞等码
	tmpDir := t.TempDir()
	cfg := &config.Config{
		Host:        "127.0.0.1",
		Port:        18888,
		DataDir:     tmpDir,
		DisableKey:  true,
		RequireAuth: false,
	}
	_ = cfg.EnsureDirs()
	vault, err := crypto.NewVaultFromDir(tmpDir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(cfg.DBPath(), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	sysCfg := store.DefaultSettings()
	sysCfg.AllowLAN = true
	sysCfg.AccessPIN = "246810"
	sysCfg.APIToken = "mht_test_wait_token_123456"
	if err := st.SaveSettings(sysCfg); err != nil {
		t.Fatal(err)
	}

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	srv := New(cfg, st, mgr, hub)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// 1. 生成一次性扫码配对码并模拟局域网手机扫码兑换 Cookie
	pairBody := bytes.NewBufferString(`{"base_url":"http://192.168.1.10:18888","target":"/tg"}`)
	pairReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18888/api/settings/pairing", pairBody)
	pairReq.RemoteAddr = "127.0.0.1:54321"
	pairRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(pairRec, pairReq)
	if pairRec.Code != http.StatusOK {
		t.Fatalf("expected 200 creating pairing ticket, got %d: %s", pairRec.Code, pairRec.Body.String())
	}
	var pairData struct {
		PairURL  string `json:"pair_url"`
		ClaimURL string `json:"claim_url"`
		QRSVG    string `json:"qr_svg"`
	}
	_ = json.Unmarshal(pairRec.Body.Bytes(), &pairData)
	if !strings.Contains(pairData.PairURL, "/api/pairing/claim?t=") || pairData.ClaimURL != pairData.PairURL || pairData.QRSVG == "" {
		t.Fatalf("unexpected pairing response: %+v", pairData)
	}

	claimPath := strings.TrimPrefix(pairData.PairURL, "http://192.168.1.10:18888")
	claimReq := httptest.NewRequest(http.MethodGet, claimPath, nil)
	claimReq.RemoteAddr = "192.168.1.55:60001"
	claimRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(claimRec, claimReq)
	expectedRedirect := "/tg"
	if claimRec.Code != http.StatusFound || claimRec.Header().Get("Location") != expectedRedirect {
		t.Fatalf("expected 302 redirect to %s, got %d (%s)", expectedRedirect, claimRec.Code, claimRec.Header().Get("Location"))
	}
	cookies := claimRec.Result().Cookies()
	if len(cookies) == 0 || cookies[0].Name != "mh_lan_auth" {
		t.Fatalf("expected mh_lan_auth cookie after pairing claim")
	}

	// 再次扫描同一二维码必须立即失效（阅后即焚）
	replayReq := httptest.NewRequest(http.MethodGet, claimPath, nil)
	replayReq.RemoteAddr = "192.168.1.55:60002"
	replayRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(replayRec, replayReq)
	if replayRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on replaying one-time ticket, got %d", replayRec.Code)
	}

	// 携带扫码所得 Cookie 访问局域网受保护 API 成功，吊销会话后立即 401
	ovReq := httptest.NewRequest(http.MethodGet, "/api/overview", nil)
	ovReq.RemoteAddr = "192.168.1.55:60003"
	ovReq.AddCookie(cookies[0])
	ovRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(ovRec, ovReq)
	if ovRec.Code != http.StatusOK {
		t.Fatalf("expected 200 with paired cookie, got %d", ovRec.Code)
	}

	revReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18888/api/settings/revoke-sessions", nil)
	revReq.RemoteAddr = "127.0.0.1:54322"
	revRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(revRec, revReq)
	if revRec.Code != http.StatusOK {
		t.Fatalf("revoke sessions failed: %d", revRec.Code)
	}

	ovReq2 := httptest.NewRequest(http.MethodGet, "/api/overview", nil)
	ovReq2.RemoteAddr = "192.168.1.55:60004"
	ovReq2.AddCookie(cookies[0])
	ovRec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(ovRec2, ovReq2)
	if ovRec2.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 after session epoch revoke, got %d", ovRec2.Code)
	}

	// 2. 验证 HTML 外链图片默认放行与 ?remote_img=0 按需屏蔽，以及垃圾箱 UID 命名空间隔离 + ?wait=3s 实时唤醒
	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "box@gmail.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "abcd efgh ijkl mnop",
	})
	if err != nil {
		t.Fatal(err)
	}

	// INBOX UID=7 与 [Gmail]/Spam UID=7 互不冲突
	idInbox, ins1, err := st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         7,
		Subject:     "Welcome newsletter",
		FromAddress: "news@example.com",
		ReceivedAt:  time.Now(),
		HTMLBody:    `<div>Hello<img src="https://tracker.evil.example/pixel.gif?id=123"></div>`,
	})
	if err != nil || !ins1 {
		t.Fatalf("save inbox message failed: %v", err)
	}

	htmlReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18888/api/messages/"+itoa64(idInbox)+"/html", nil)
	htmlReq.RemoteAddr = "127.0.0.1:54323"
	htmlRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(htmlRec, htmlReq)
	if !strings.Contains(htmlRec.Body.String(), "tracker.evil.example") {
		t.Fatalf("expected remote image to be loaded by default")
	}
	if !strings.Contains(htmlRec.Header().Get("Content-Security-Policy"), "https:") {
		t.Fatalf("default CSP should allow remote https images, got: %s", htmlRec.Header().Get("Content-Security-Policy"))
	}

	// 按需附加 ?remote_img=0 时应拦截外链图片并收紧 img-src
	htmlBlockReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18888/api/messages/"+itoa64(idInbox)+"/html?remote_img=0", nil)
	htmlBlockReq.RemoteAddr = "127.0.0.1:54323"
	htmlBlockRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(htmlBlockRec, htmlBlockReq)
	if strings.Contains(htmlBlockRec.Body.String(), "tracker.evil.example") {
		t.Fatalf("expected remote image to be stripped when ?remote_img=0 is requested")
	}
	if strings.Contains(htmlBlockRec.Header().Get("Content-Security-Policy"), "https:") {
		t.Fatalf("blocked CSP should disallow remote https images, got: %s", htmlBlockRec.Header().Get("Content-Security-Policy"))
	}

	// 验证外部局域网开启口令时，手机系统无 Cookie 抓取 /icon-180.png 不会被拦成 HTML 登录页
	iconReq := httptest.NewRequest(http.MethodGet, "/icon-180.png", nil)
	iconReq.RemoteAddr = "192.168.1.99:61000"
	iconRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(iconRec, iconReq)
	if strings.Contains(iconRec.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("expected /icon-180.png to bypass PIN HTML login wall, got content-type %s", iconRec.Header().Get("Content-Type"))
	}

	// 异步在 120ms 后入库一封来自垃圾箱的新验证码邮件，验证 ?wait=3s 立即唤醒返回
	go func() {
		time.Sleep(120 * time.Millisecond)
		msgID, inserted, _ := st.SaveMessage(store.MessageInsert{
			AccountID:   acc.ID,
			Mailbox:     "[Gmail]/Spam",
			UID:         7,
			Subject:     "Your verification code",
			FromAddress: "noreply@openai.com",
			ReceivedAt:  time.Now(),
			TextBody:    "Your code is 739184",
			OTPCode:     "739184",
		})
		if inserted {
			hub.Broadcast("new_message", map[string]any{"id": msgID})
		}
	}()

	start := time.Now()
	waitReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/otp/latest?to=box@gmail.com&sender=openai&wait=3s", nil)
	waitReq.Header.Set("Authorization", "Bearer mht_test_wait_token_123456")
	waitResp, err := http.DefaultClient.Do(waitReq)
	if err != nil {
		t.Fatalf("wait otp request error: %v", err)
	}
	defer waitResp.Body.Close()

	var waitData struct {
		Found   bool   `json:"found"`
		OTPCode string `json:"otp_code"`
		Mailbox string `json:"mailbox"`
	}
	_ = json.NewDecoder(waitResp.Body).Decode(&waitData)
	elapsed := time.Since(start)
	if !waitData.Found || waitData.OTPCode != "739184" || waitData.Mailbox != "[Gmail]/Spam" {
		t.Fatalf("unexpected wait otp result: %+v", waitData)
	}
	if elapsed > 1500*time.Millisecond {
		t.Fatalf("expected instant wakeup (<1.5s), took %v", elapsed)
	}
}

func writeMatrixPNG(mat [][]bool, outPath string) error {
	scale := 8
	quiet := 4
	dim := (len(mat) + quiet*2) * scale
	img := image.NewRGBA(image.Rect(0, 0, dim, dim))
	for y := 0; y < dim; y++ {
		for x := 0; x < dim; x++ {
			img.Set(x, y, color.White)
		}
	}
	for r := range mat {
		for c := range mat[r] {
			if mat[r][c] {
				for dy := 0; dy < scale; dy++ {
					for dx := 0; dx < scale; dx++ {
						img.Set((c+quiet)*scale+dx, (r+quiet)*scale+dy, color.Black)
					}
				}
			}
		}
	}
	f, err := os.Create(outPath)
	if err != nil {
		return err
	}
	defer f.Close()
	return png.Encode(f, img)
}

func itoa64(n int64) string {
	var buf [24]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}
