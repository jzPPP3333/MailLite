package server

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io/fs"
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

	// 2. 验证 Lite 无条件阻断 HTML 外链图片，以及垃圾箱 UID 命名空间隔离 + ?wait=3s 实时唤醒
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
		HTMLBody: `<div>Hello<img src="https://tracker.evil.example/pixel.gif?id=123">
			<img src="https&#58;//tracker.evil.example/entity">
			<div style="background:url(//tracker.evil.example/css)"></div></div>`,
	})
	if err != nil || !ins1 {
		t.Fatalf("save inbox message failed: %v", err)
	}

	if config.IsLite {
		for _, query := range []string{"", "?remote_img=0", "?remote_img=1", "?remote_img=1&block_remote_img=0&theme=dark&desktop_host=1"} {
			req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18888/api/messages/"+itoa64(idInbox)+"/html"+query, nil)
			req.RemoteAddr = "127.0.0.1:54323"
			rec := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rec, req)
			body := rec.Body.String()
			if rec.Code != http.StatusOK || !strings.Contains(body, "Hello") || strings.Contains(body, "tracker.evil.example") {
				t.Errorf("Lite HTML %q: status %d, expected readable mail without remote images", query, rec.Code)
			}
			csp := rec.Header().Get("Content-Security-Policy")
			if strings.Count(csp, "img-src") != 1 || !strings.Contains(csp, "img-src 'self' data:;") {
				t.Errorf("Lite HTML %q: unexpected image policy %q", query, csp)
			}
		}
	} else {
		htmlReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18888/api/messages/"+itoa64(idInbox)+"/html", nil)
		htmlReq.RemoteAddr = "127.0.0.1:54323"
		htmlRec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(htmlRec, htmlReq)
		if !strings.Contains(htmlRec.Body.String(), "tracker.evil.example") {
			t.Fatalf("Full edition expected remote image to be loaded by default")
		}
		if !strings.Contains(htmlRec.Header().Get("Content-Security-Policy"), "https:") {
			t.Fatalf("Full default CSP should allow remote https images, got: %s", htmlRec.Header().Get("Content-Security-Policy"))
		}

		// Full 版按需附加 ?remote_img=0 时应拦截外链图片并收紧 img-src
		htmlBlockReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18888/api/messages/"+itoa64(idInbox)+"/html?remote_img=0", nil)
		htmlBlockReq.RemoteAddr = "127.0.0.1:54323"
		htmlBlockRec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(htmlBlockRec, htmlBlockReq)
		if strings.Contains(htmlBlockRec.Body.String(), "tracker.evil.example") {
			t.Fatalf("Full edition expected remote image to be stripped when ?remote_img=0 is requested")
		}
		if strings.Contains(htmlBlockRec.Header().Get("Content-Security-Policy"), "https:") {
			t.Fatalf("Full blocked CSP should disallow remote https images, got: %s", htmlBlockRec.Header().Get("Content-Security-Policy"))
		}
	}

	// 验证外部局域网开启口令时，手机系统无 Cookie 抓取 /icon-180.png 不会被拦成 HTML 登录页
	iconReq := httptest.NewRequest(http.MethodGet, "/icon-180.png", nil)
	iconReq.RemoteAddr = "192.168.1.99:61000"
	iconRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(iconRec, iconReq)
	if strings.Contains(iconRec.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("expected /icon-180.png to bypass PIN HTML login wall, got content-type %s", iconRec.Header().Get("Content-Type"))
	}
	subDist, subErr := distSubFS()
	hasBuiltIcon := false
	if subErr == nil {
		if _, statErr := fs.Stat(subDist, "icon.svg"); statErr == nil {
			hasBuiltIcon = true
		}
	}
	for _, aliasPath := range []string{"/tg-icon.svg", "/tg-icon-192.png", "/favicon.ico", "/apple-touch-icon.png"} {
		aliasReq := httptest.NewRequest(http.MethodGet, aliasPath, nil)
		aliasReq.RemoteAddr = "192.168.1.99:61001"
		aliasRec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(aliasRec, aliasReq)
		if strings.Contains(aliasRec.Header().Get("Content-Type"), "text/html") {
			t.Fatalf("expected %s to bypass PIN HTML login wall, got content-type %s", aliasPath, aliasRec.Header().Get("Content-Type"))
		}
		if hasBuiltIcon {
			if aliasRec.Code != http.StatusOK || !strings.HasPrefix(aliasRec.Header().Get("Content-Type"), "image/") {
				t.Fatalf("expected %s to serve project image bypassing PIN wall, got code=%d ct=%q", aliasPath, aliasRec.Code, aliasRec.Header().Get("Content-Type"))
			}
			if aliasPath == "/tg-icon.svg" && (!strings.Contains(aliasRec.Body.String(), "mlBg") || strings.Contains(aliasRec.Body.String(), "tgBg")) {
				t.Fatalf("expected /tg-icon.svg to alias MailLite icon.svg instead of Telegram paper-plane icon")
			}
		}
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

func TestStripRemoteImageAttrs(t *testing.T) {
	for _, tc := range []struct{ name, input, want string }{
		{"entity src", `<img src="htt&#112;s&#58;//tracking.example/a" alt="logo">`, `<img alt="logo">`},
		{"mixed srcset", `<source srcset="data:image/png;base64,AA 1x, //tracking.example/b 2x">`, `<source>`},
		{"SVG use", `<svg><use href="https://tracking.example/x#id"></use></svg>`, `<svg><use></use></svg>`},
		{"SVG use whitespace", `<use href="  https://tracking.example/x#icon"></use>`, `<use></use>`},
		{"SVG whitespace", `<image xlink:href=" &#9;//tracking.example/x"></image>`, `<image></image>`},
		{"SVG local fragment", `<use href=" #mark" xlink:href="#icon"></use>`, `<use href=" #mark" xlink:href="#icon"></use>`},
		{"ordinary link", `<a href=" https://reader.example">Read</a>`, `<a href=" https://reader.example">Read</a>`},
		{"inline style", `<p style="color:red;background:url(https&#58;//tracking.example/c)">Hi</p>`, `<p style="color:red;background:none">Hi</p>`},
		{"stylesheet", `<style>p{background:URL(//tracking.example/d)}</style>`, `<style>p{background:none}</style>`},
		{"mixed image-set", `<style>p{background:image-set(url(#local) 1x, "//tracking.example/x" 2x)}</style>`, `<style>p{background:none}</style>`},
		{"local CSS", `<div style="background:url('/api/messages/42/attachments/7?inline=1')"></div>`, `<div style="background:url('/api/messages/42/attachments/7?inline=1')"></div>`},
		{"SVG data", `<img src="data:image/svg+xml;base64,PHN2Zy8+">`, `<img>`},
		{"SVG data CSS", `<p style="background:url(DATA:IMAGE/SVG+XML,%3Csvg%2F%3E)">Hi</p>`, `<p style="background:none">Hi</p>`},
		{"raster data", `<img src="data:image/png;base64,AAAA">`, `<img src="data:image/png;base64,AAAA">`},
		{"inline attachment", `<img src="/api/messages/42/attachments/7?inline=1">`, `<img src="/api/messages/42/attachments/7?inline=1">`},
		{"other message", `<img src="/api/messages/43/attachments/7?inline=1">`, `<img>`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := stripRemoteImageAttrs(tc.input, 42); got != tc.want {
				t.Errorf("got %q, want %q", got, tc.want)
			}
		})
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

// TestQRFormatInformationISO18004 纯 Go 跨平台验证 ISO/IEC 18004 Format Information 两份副本逐 bit 一致，
// 且反解出的纠错等级与掩码号能够完整还原编码前的原始载荷字节。
func TestQRFormatInformationISO18004(t *testing.T) {
	readTopLeftFormat := func(grid [][]bool) int {
		bits := 0
		setBit := func(pos int, v bool) {
			if v {
				bits |= 1 << pos
			}
		}
		for i := 0; i <= 5; i++ {
			setBit(14-i, grid[8][i])
		}
		setBit(8, grid[8][7])
		setBit(7, grid[8][8])
		setBit(6, grid[7][8])
		for r := 0; r <= 5; r++ {
			setBit(r, grid[r][8])
		}
		return bits
	}

	readMirrorFormat := func(grid [][]bool) int {
		dim := len(grid)
		bits := 0
		setBit := func(pos int, v bool) {
			if v {
				bits |= 1 << pos
			}
		}
		for i := 0; i < 8; i++ {
			setBit(i, grid[8][dim-1-i])
		}
		for i := 8; i < 15; i++ {
			setBit(i, grid[dim-15+i][8])
		}
		return bits
	}

	bchRem := func(code int) int {
		r := code
		for i := 14; i >= 10; i-- {
			if ((r >> i) & 1) != 0 {
				r ^= 0x537 << (i - 10)
			}
		}
		return r
	}

	// 1. 直接验证 8 种掩码写入的 Format Information 两份副本逐位一致且 BCH(15,5) 校验为 0
	for mask := 0; mask < 8; mask++ {
		dim := 21
		grid := make([][]bool, dim)
		for r := range grid {
			grid[r] = make([]bool, dim)
		}
		writeQRFormatBits(grid, dim, mask)
		topLeft := readTopLeftFormat(grid)
		mirror := readMirrorFormat(grid)
		if topLeft != mirror {
			t.Fatalf("mask=%d: top-left format bits %015b != mirror copy %015b", mask, topLeft, mirror)
		}
		unmasked := topLeft ^ 0x5412
		if rem := bchRem(unmasked); rem != 0 {
			t.Fatalf("mask=%d: invalid BCH(15,5) format bits %015b (rem=%b)", mask, unmasked, rem)
		}
		ecLevel := (unmasked >> 13) & 0x03
		gotMask := (unmasked >> 10) & 0x07
		if ecLevel != 0b01 || gotMask != mask {
			t.Fatalf("mask=%d: decoded ecLevel=%02b gotMask=%d, want ecLevel=01 mask=%d", mask, ecLevel, gotMask, mask)
		}
	}

	// 2. 端到端验证多版本实际 QR 矩阵（覆盖单块 Version 1..5 与双块交织 Version 6..9）
	samples := []string{
		"hi", // Version 1
		"http://192.168.1.10:18888/api/pairing/claim?t=a1b2c3d4e5f60718293a4b5c&to=/tg",                                                  // Version 4
		"otpauth://totp/MailLite:Admin?algorithm=SHA1&digits=6&issuer=MailLite&period=30&secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP",       // Version 6 (2 blocks)
		"https://mail.example.com/api/pairing/claim?t=0123456789abcdef0123456789abcdef0123456789abcdef&to=/tg&extra=version7_payload_ok", // Version 7 (Golay version bits + 2 blocks)
		strings.Repeat("Q", 220), // Version 9 (max capacity)
	}

	buildFuncMask := func(spec *qrVersionSpec, dim int) [][]bool {
		isFunc := make([][]bool, dim)
		for r := range isFunc {
			isFunc[r] = make([]bool, dim)
		}
		markFinder := func(top, left int) {
			for dy := -1; dy <= 7; dy++ {
				for dx := -1; dx <= 7; dx++ {
					ry, rx := top+dy, left+dx
					if ry >= 0 && ry < dim && rx >= 0 && rx < dim {
						isFunc[ry][rx] = true
					}
				}
			}
		}
		markFinder(0, 0)
		markFinder(0, dim-7)
		markFinder(dim-7, 0)
		for i := 8; i < dim-8; i++ {
			isFunc[6][i] = true
			isFunc[i][6] = true
		}
		for _, cy := range spec.align {
			for _, cx := range spec.align {
				if (cy == 6 && cx == 6) || (cy == 6 && cx == dim-7) || (cy == dim-7 && cx == 6) {
					continue
				}
				for dy := -2; dy <= 2; dy++ {
					for dx := -2; dx <= 2; dx++ {
						isFunc[cy+dy][cx+dx] = true
					}
				}
			}
		}
		for i := 0; i < 9; i++ {
			if i != 6 {
				isFunc[8][i] = true
				isFunc[i][8] = true
			}
		}
		for i := 0; i < 8; i++ {
			isFunc[8][dim-1-i] = true
			isFunc[dim-1-i][8] = true
		}
		isFunc[dim-8][8] = true
		if spec.version >= 7 {
			for i := 0; i < 18; i++ {
				a := dim - 11 + (i % 3)
				b := i / 3
				isFunc[b][a] = true
				isFunc[a][b] = true
			}
		}
		return isFunc
	}

	for _, sample := range samples {
		mat, err := EncodeQRMatrix(sample)
		if err != nil {
			t.Fatalf("EncodeQRMatrix(%q) failed: %v", sample, err)
		}
		dim := len(mat)
		if !mat[dim-8][8] {
			t.Fatalf("sample len=%d: missing fixed dark module at (%d,8)", len(sample), dim-8)
		}
		topLeft := readTopLeftFormat(mat)
		mirror := readMirrorFormat(mat)
		if topLeft != mirror {
			t.Fatalf("sample len=%d: top-left format bits %015b != mirror copy %015b", len(sample), topLeft, mirror)
		}
		unmasked := topLeft ^ 0x5412
		if rem := bchRem(unmasked); rem != 0 {
			t.Fatalf("sample len=%d: invalid BCH(15,5) format bits %015b (rem=%b)", len(sample), unmasked, rem)
		}
		ecLevel := (unmasked >> 13) & 0x03
		maskPattern := (unmasked >> 10) & 0x07
		if ecLevel != 0b01 {
			t.Fatalf("sample len=%d: expected EC Level L (01), got %02b", len(sample), ecLevel)
		}

		// 根据矩阵尺寸反查对应版本规格，使用反解出的 maskPattern 反掩码并还原原始 Byte Mode 载荷
		ver := (dim - 17) / 4
		if ver < 1 || ver > len(qrSpecsL) {
			t.Fatalf("unexpected QR version %d for dim=%d", ver, dim)
		}
		spec := &qrSpecsL[ver-1]
		isFunc := buildFuncMask(spec, dim)

		unmaskedGrid := cloneBoolGrid(mat)
		applyQRMask(unmaskedGrid, isFunc, maskPattern)

		var rawBits []byte
		upward := true
		for right := dim - 1; right >= 1; right -= 2 {
			if right == 6 {
				right = 5
			}
			for vert := 0; vert < dim; vert++ {
				r := vert
				if upward {
					r = dim - 1 - vert
				}
				for j := 0; j < 2; j++ {
					c := right - j
					if isFunc[r][c] {
						continue
					}
					if unmaskedGrid[r][c] {
						rawBits = append(rawBits, 1)
					} else {
						rawBits = append(rawBits, 0)
					}
				}
			}
			upward = !upward
		}

		totalData := spec.blocks1 * spec.data1
		interleaved := make([]byte, totalData)
		for i := 0; i < totalData; i++ {
			var b byte
			for k := 0; k < 8; k++ {
				b = (b << 1) | rawBits[i*8+k]
			}
			interleaved[i] = b
		}
		// 按块反交织回原始顺序数据码字
		dataWords := make([]byte, 0, totalData)
		for blk := 0; blk < spec.blocks1; blk++ {
			for i := 0; i < spec.data1; i++ {
				dataWords = append(dataWords, interleaved[i*spec.blocks1+blk])
			}
		}

		// 解码前导 4-bit Mode + 8-bit Length + Payload
		mode := (dataWords[0] >> 4) & 0x0F
		if mode != 0b0100 {
			t.Fatalf("sample len=%d (v%d, mask=%d): decoded mode=%04b, want Byte Mode 0100", len(sample), ver, maskPattern, mode)
		}
		payloadLen := int(((dataWords[0] & 0x0F) << 4) | ((dataWords[1] >> 4) & 0x0F))
		if payloadLen != len(sample) {
			t.Fatalf("sample len=%d (v%d, mask=%d): decoded payload len=%d, want %d", len(sample), ver, maskPattern, payloadLen, len(sample))
		}
		decoded := make([]byte, payloadLen)
		for i := 0; i < payloadLen; i++ {
			decoded[i] = ((dataWords[i+1] & 0x0F) << 4) | ((dataWords[i+2] >> 4) & 0x0F)
		}
		if string(decoded) != sample {
			t.Fatalf("sample len=%d (v%d, mask=%d): decoded payload mismatch: got %q, want %q", len(sample), ver, maskPattern, string(decoded), sample)
		}
	}
}

func TestTunnelPairingOriginPriorityAndSSENoBuffering(t *testing.T) {
	tmpDir := t.TempDir()
	cfg := &config.Config{
		Host:        "127.0.0.1",
		Port:        18888,
		DataDir:     tmpDir,
		DisableKey:  true,
		RequireAuth: true,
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
	sysCfg.AccessPIN = "864209"
	if err := st.SaveSettings(sysCfg); err != nil {
		t.Fatal(err)
	}

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	srv := New(cfg, st, mgr, hub)

	authCookie := &http.Cookie{
		Name:  "mh_lan_auth",
		Value: srv.computeAuthCookieToken(sysCfg),
	}

	// 1. 通过 Cloudflare Tunnel 公网域名访问但未填写 PublicURL 时，空 base_url 优先采用当前隧道 HTTPS 域名而非局域网 IP
	cfPairReq := httptest.NewRequest(http.MethodPost, "http://mail.example.com/api/settings/pairing", bytes.NewBufferString(`{"target":"/tg"}`))
	cfPairReq.Host = "mail.example.com"
	cfPairReq.RemoteAddr = "127.0.0.1:51234"
	cfPairReq.Header.Set("Origin", "https://mail.example.com")
	cfPairReq.Header.Set("CF-Connecting-IP", "203.0.113.25")
	cfPairReq.Header.Set("Cf-Visitor", `{"scheme":"https"}`)
	cfPairReq.AddCookie(authCookie)

	cfPairRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(cfPairRec, cfPairReq)
	if cfPairRec.Code != http.StatusOK {
		t.Fatalf("expected 200 creating tunnel pairing, got %d: %s", cfPairRec.Code, cfPairRec.Body.String())
	}
	var cfPairData struct {
		PairURL string `json:"pair_url"`
	}
	_ = json.Unmarshal(cfPairRec.Body.Bytes(), &cfPairData)
	if !strings.HasPrefix(cfPairData.PairURL, "https://mail.example.com/api/pairing/claim?t=") {
		t.Fatalf("expected tunnel origin https://mail.example.com priority, got %q", cfPairData.PairURL)
	}

	// 2. 配置了显式 PublicURL 后，优先级高于当前请求 Host 与局域网 IP
	sysCfg.PublicURL = "https://inbox.custom.dev/"
	if err := st.SaveSettings(sysCfg); err != nil {
		t.Fatal(err)
	}
	pubPairReq := httptest.NewRequest(http.MethodPost, "http://mail.example.com/api/settings/pairing", bytes.NewBufferString(`{"target":"/"}`))
	pubPairReq.Host = "mail.example.com"
	pubPairReq.RemoteAddr = "127.0.0.1:51235"
	pubPairReq.Header.Set("Origin", "https://mail.example.com")
	pubPairReq.Header.Set("CF-Connecting-IP", "203.0.113.25")
	pubPairReq.AddCookie(authCookie)

	pubPairRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(pubPairRec, pubPairReq)
	if pubPairRec.Code != http.StatusOK {
		t.Fatalf("expected 200 creating public_url pairing, got %d", pubPairRec.Code)
	}
	_ = json.Unmarshal(pubPairRec.Body.Bytes(), &cfPairData)
	if !strings.HasPrefix(cfPairData.PairURL, "https://inbox.custom.dev/api/pairing/claim?t=") {
		t.Fatalf("expected saved PublicURL priority, got %q", cfPairData.PairURL)
	}

	// 3. 验证公开 PWA 清单同时放行无 Cookie 的 GET 与 HEAD 请求（不误拦截为 HTML 登录页）
	headReq := httptest.NewRequest(http.MethodHead, "https://mail.example.com/tg-manifest.webmanifest", nil)
	headReq.RemoteAddr = "127.0.0.1:51236"
	headReq.Header.Set("CF-Connecting-IP", "203.0.113.25")
	headRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(headRec, headReq)
	if headRec.Code == http.StatusUnauthorized || strings.Contains(headRec.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("HEAD /tg-manifest.webmanifest should bypass PIN login page, got code=%d ct=%q", headRec.Code, headRec.Header().Get("Content-Type"))
	}

	// 4. 验证 /api/events SSE 反代防缓冲与防压缩转换响应头及即时首帧输出
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	sseReq, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	sseReq.AddCookie(authCookie)
	sseResp, err := http.DefaultClient.Do(sseReq)
	if err != nil {
		t.Fatalf("GET /api/events failed: %v", err)
	}
	defer sseResp.Body.Close()

	if got := sseResp.Header.Get("X-Accel-Buffering"); got != "no" {
		t.Fatalf("expected X-Accel-Buffering=no, got %q", got)
	}
	if got := sseResp.Header.Get("Cache-Control"); got != "no-cache, no-transform" {
		t.Fatalf("expected Cache-Control='no-cache, no-transform', got %q", got)
	}
	if got := sseResp.Header.Get("Content-Type"); !strings.HasPrefix(got, "text/event-stream") {
		t.Fatalf("expected text/event-stream Content-Type, got %q", got)
	}

	reader := bufio.NewReader(sseResp.Body)
	firstLine, err := reader.ReadString('\n')
	if err != nil {
		t.Fatalf("reading initial SSE frame failed: %v", err)
	}
	if !strings.HasPrefix(firstLine, "data: ") || !strings.Contains(firstLine, "overview_counts") {
		t.Fatalf("unexpected initial SSE frame: %q", firstLine)
	}
}
