package server

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"mailbox-hub/internal/config"
)

type pairTicket struct {
	expiresAt time.Time
}

const pairTicketTTL = 120 * time.Second

func (s *Server) handleCreatePairing(w http.ResponseWriter, r *http.Request) {
	if !isLoopbackRequest(r) && !s.cfg.RequireAuth {
		cfg, _ := s.store.GetSettings()
		if !s.hasValidAuthCookie(r, cfg) {
			writeError(w, http.StatusForbidden, "仅允许已认证管理端生成手机配对码")
			return
		}
	}

	var req struct {
		BaseURL string `json:"base_url"`
		Target  string `json:"target"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	base := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	if base == "" {
		urls := discoverLANURLs(s.cfg.Port)
		if len(urls) > 0 {
			base = urls[0]
		} else {
			scheme := "http"
			if r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
				scheme = "https"
			}
			base = fmt.Sprintf("%s://%s", scheme, r.Host)
		}
	}

	target := strings.TrimSpace(req.Target)
	if config.IsLite {
		target = "/"
	} else if target != "/" && target != "/tg" {
		target = "/tg"
	}

	var raw [12]byte
	if _, err := rand.Read(raw[:]); err != nil {
		writeError(w, http.StatusInternalServerError, "生成随机配对票据失败")
		return
	}
	ticket := hex.EncodeToString(raw[:])
	now := time.Now()

	s.pairMu.Lock()
	for k, v := range s.pairTickets {
		if now.After(v.expiresAt) {
			delete(s.pairTickets, k)
		}
	}
	// 控制最大并发活跃票据数，防止内存膨胀
	if len(s.pairTickets) >= 24 {
		for k := range s.pairTickets {
			delete(s.pairTickets, k)
			break
		}
	}
	s.pairTickets[ticket] = pairTicket{expiresAt: now.Add(pairTicketTTL)}
	s.pairMu.Unlock()

	pairURL := fmt.Sprintf("%s/api/pairing/claim?t=%s&to=%s", base, ticket, target)
	svg, err := RenderQRSVG(pairURL)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"ticket":     ticket,
		"pair_url":   pairURL,
		"claim_url":  pairURL,
		"qr_svg":     svg,
		"expires_in": int(pairTicketTTL.Seconds()),
	})
}

func (s *Server) handleClaimPairing(w http.ResponseWriter, r *http.Request) {
	ip := s.clientIP(r)
	if ok, wait := s.checkAuthRateLimit(ip); !ok {
		http.Error(w, fmt.Sprintf("尝试过于频繁，请 %d 分钟后再试", int(wait.Minutes())+1), http.StatusTooManyRequests)
		return
	}

	ticket := strings.TrimSpace(r.URL.Query().Get("t"))
	target := strings.TrimSpace(r.URL.Query().Get("to"))
	if config.IsLite {
		target = "/"
	} else if target != "/" && target != "/tg" {
		target = "/tg"
	}

	now := time.Now()
	valid := false
	s.pairMu.Lock()
	if entry, ok := s.pairTickets[ticket]; ok {
		delete(s.pairTickets, ticket) // 阅后即焚，单次有效
		if now.Before(entry.expiresAt) {
			valid = true
		}
	}
	s.pairMu.Unlock()

	if !valid {
		s.recordAuthFailure(ip, "pair:"+ticket)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>配对码已失效</title><style>body{margin:0;font-family:-apple-system,sans-serif;padding:48px 24px;text-align:center;background:#f8fafc;color:#334155}@media(prefers-color-scheme:dark){body{background:#020617;color:#e2e8f0}}</style></head><body><h3>配对二维码已过期或已被使用</h3><p>请在电脑端「设置 → 手机与推送」中点击刷新二维码后重新扫描。</p></body></html>`))
		return
	}

	s.recordAuthSuccess(ip)
	cfg, _ := s.store.GetSettings()
	s.issueAuthCookie(w, r, cfg)
	http.Redirect(w, r, target, http.StatusFound)
}

func (s *Server) handleRevokeSessions(w http.ResponseWriter, r *http.Request) {
	if !isLoopbackRequest(r) && !s.cfg.RequireAuth {
		writeError(w, http.StatusForbidden, "仅允许在管理端吊销外部设备会话")
		return
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	cfg.SessionEpoch++
	if err := s.store.SaveSettings(cfg); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	// 清空未使用的配对票据；若当前为云端管理员自身操作，为其同步续签新纪元 Cookie
	s.pairMu.Lock()
	s.pairTickets = make(map[string]pairTicket)
	s.pairMu.Unlock()
	if s.cfg.RequireAuth {
		s.issueAuthCookie(w, r, cfg)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"session_epoch": cfg.SessionEpoch,
	})
}

// ---------------------------------------------------------------------------
// 零第三方依赖 ISO/IEC 18004 QR Code (Byte Mode, Level L, Version 1..9) 矢量 SVG 编码器
// ---------------------------------------------------------------------------

type qrVersionSpec struct {
	version    int
	ecPerBlock int
	blocks1    int
	data1      int
	align      []int
}

var qrSpecsL = []qrVersionSpec{
	{1, 7, 1, 19, nil},
	{2, 10, 1, 34, []int{6, 18}},
	{3, 15, 1, 55, []int{6, 22}},
	{4, 20, 1, 80, []int{6, 26}},
	{5, 26, 1, 108, []int{6, 30}},
	{6, 18, 2, 68, []int{6, 34}},
	{7, 20, 2, 78, []int{6, 22, 38}},
	{8, 24, 2, 97, []int{6, 24, 42}},
	{9, 30, 2, 116, []int{6, 26, 46}},
}

// RenderQRSVG 将给定文本或 URL 编码为单路径紧凑矢量 SVG（容量最高 230 字节）
func RenderQRSVG(content string) (string, error) {
	matrix, err := EncodeQRMatrix(content)
	if err != nil {
		return "", err
	}
	size := len(matrix)
	quiet := 2
	viewSize := size + quiet*2

	var pathBuf bytes.Buffer
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			if matrix[y][x] {
				fmt.Fprintf(&pathBuf, "M%d,%dh1v1h-1z", x+quiet, y+quiet)
			}
		}
	}

	return fmt.Sprintf(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" shape-rendering="crispEdges"><rect width="%d" height="%d" fill="#ffffff"/><path d="%s" fill="#0f172a"/></svg>`,
		viewSize, viewSize, viewSize, viewSize, pathBuf.String(),
	), nil
}

// EncodeQRMatrix 生成标准 QR 布尔点阵（true 代表深色模块）
func EncodeQRMatrix(content string) ([][]bool, error) {
	payload := []byte(content)
	if len(payload) == 0 {
		return nil, errors.New("二维码内容不能为空")
	}

	var spec *qrVersionSpec
	for i := range qrSpecsL {
		totalDataBytes := qrSpecsL[i].blocks1 * qrSpecsL[i].data1
		// Version 1..9 Byte Mode 头部固定占 4 (mode) + 8 (len) = 12 bits
		if len(payload)+2 <= totalDataBytes {
			spec = &qrSpecsL[i]
			break
		}
	}
	if spec == nil {
		return nil, errors.New("二维码链接过长（超出 230 字节上限）")
	}

	totalData := spec.blocks1 * spec.data1
	dataWords := buildQRDataCodewords(payload, totalData)

	// 分块计算 Reed-Solomon 纠错码并按列交织
	dataBlocks := make([][]byte, spec.blocks1)
	ecBlocks := make([][]byte, spec.blocks1)
	gen := rsGeneratorPoly(spec.ecPerBlock)
	offset := 0
	for b := 0; b < spec.blocks1; b++ {
		blk := dataWords[offset : offset+spec.data1]
		offset += spec.data1
		dataBlocks[b] = blk
		ecBlocks[b] = rsComputeRemainder(blk, gen)
	}

	var finalCodewords []byte
	for i := 0; i < spec.data1; i++ {
		for b := 0; b < spec.blocks1; b++ {
			finalCodewords = append(finalCodewords, dataBlocks[b][i])
		}
	}
	for i := 0; i < spec.ecPerBlock; i++ {
		for b := 0; b < spec.blocks1; b++ {
			finalCodewords = append(finalCodewords, ecBlocks[b][i])
		}
	}

	dim := 17 + 4*spec.version
	modules := make([][]bool, dim)
	isFunc := make([][]bool, dim)
	for r := 0; r < dim; r++ {
		modules[r] = make([]bool, dim)
		isFunc[r] = make([]bool, dim)
	}

	placeFinder := func(top, left int) {
		for dy := -1; dy <= 7; dy++ {
			for dx := -1; dx <= 7; dx++ {
				ry, rx := top+dy, left+dx
				if ry < 0 || ry >= dim || rx < 0 || rx >= dim {
					continue
				}
				dark := false
				if dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6 {
					if dy == 0 || dy == 6 || dx == 0 || dx == 6 || (dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4) {
						dark = true
					}
				}
				modules[ry][rx] = dark
				isFunc[ry][rx] = true
			}
		}
	}

	placeFinder(0, 0)
	placeFinder(0, dim-7)
	placeFinder(dim-7, 0)

	// 时序线 Timing Patterns
	for i := 8; i < dim-8; i++ {
		dark := i%2 == 0
		if !isFunc[6][i] {
			modules[6][i] = dark
			isFunc[6][i] = true
		}
		if !isFunc[i][6] {
			modules[i][6] = dark
			isFunc[i][6] = true
		}
	}

	// 对齐图形 Alignment Patterns
	for _, cy := range spec.align {
		for _, cx := range spec.align {
			if (cy == 6 && cx == 6) || (cy == 6 && cx == dim-7) || (cy == dim-7 && cx == 6) {
				continue
			}
			for dy := -2; dy <= 2; dy++ {
				for dx := -2; dx <= 2; dx++ {
					ry, rx := cy+dy, cx+dx
					dark := dy == -2 || dy == 2 || dx == -2 || dx == 2 || (dy == 0 && dx == 0)
					modules[ry][rx] = dark
					isFunc[ry][rx] = true
				}
			}
		}
	}

	// 预留格式信息区与固定暗模块 Dark Module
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
	modules[dim-8][8] = true
	isFunc[dim-8][8] = true

	// Version >= 7 写入 6x3 版本信息块 Golay(18,6)
	if spec.version >= 7 {
		vBits := qrVersionBits(spec.version)
		for i := 0; i < 18; i++ {
			bit := ((vBits >> i) & 1) == 1
			a := dim - 11 + (i % 3)
			b := i / 3
			modules[b][a] = bit
			isFunc[b][a] = true
			modules[a][b] = bit
			isFunc[a][b] = true
		}
	}

	// 蛇形填充数据与纠错比特流
	bitIdx := 0
	totalBits := len(finalCodewords) * 8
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
				dark := false
				if bitIdx < totalBits {
					b := finalCodewords[bitIdx>>3]
					dark = ((b >> (7 - (bitIdx & 7))) & 1) == 1
					bitIdx++
				}
				modules[r][c] = dark
			}
		}
		upward = !upward
	}

	// 从 8 种标准掩码中评选罚分最低的最优掩码，保证手机摄像头极速对焦识别
	bestMask := 0
	bestPenalty := int(^uint(0) >> 1)
	var bestGrid [][]bool

	for mask := 0; mask < 8; mask++ {
		cand := cloneBoolGrid(modules)
		applyQRMask(cand, isFunc, mask)
		writeQRFormatBits(cand, dim, mask)
		p := scoreQRPenalty(cand)
		if p < bestPenalty {
			bestPenalty = p
			bestMask = mask
			bestGrid = cand
		}
	}
	_ = bestMask
	return bestGrid, nil
}

func buildQRDataCodewords(payload []byte, capacity int) []byte {
	var bits []byte
	appendBits := func(val int, length int) {
		for i := length - 1; i >= 0; i-- {
			bits = append(bits, byte((val>>i)&1))
		}
	}
	appendBits(0b0100, 4) // Byte mode
	appendBits(len(payload), 8)
	for _, b := range payload {
		appendBits(int(b), 8)
	}
	maxBits := capacity * 8
	for i := 0; i < 4 && len(bits) < maxBits; i++ {
		bits = append(bits, 0)
	}
	for len(bits)%8 != 0 {
		bits = append(bits, 0)
	}
	out := make([]byte, 0, capacity)
	for i := 0; i < len(bits); i += 8 {
		var w byte
		for j := 0; j < 8; j++ {
			w = (w << 1) | bits[i+j]
		}
		out = append(out, w)
	}
	padBytes := []byte{0xEC, 0x11}
	for i := 0; len(out) < capacity; i++ {
		out = append(out, padBytes[i%2])
	}
	return out
}

func gfMul(x, y byte) byte {
	var z byte
	for i := 7; i >= 0; i-- {
		if ((z >> 7) & 1) != 0 {
			z = (z << 1) ^ 0x1D
		} else {
			z <<= 1
		}
		if ((y >> i) & 1) != 0 {
			z ^= x
		}
	}
	return z
}

func rsGeneratorPoly(degree int) []byte {
	poly := []byte{1}
	root := byte(1)
	for i := 0; i < degree; i++ {
		next := make([]byte, len(poly)+1)
		for j, coeff := range poly {
			next[j] ^= coeff
			next[j+1] ^= gfMul(coeff, root)
		}
		poly = next
		root = gfMul(root, 0x02)
	}
	return poly[1:] // 省去首项最高次幂系数 1
}

func rsComputeRemainder(data []byte, gen []byte) []byte {
	rem := make([]byte, len(gen))
	for _, b := range data {
		factor := b ^ rem[0]
		copy(rem, rem[1:])
		rem[len(rem)-1] = 0
		for i, g := range gen {
			rem[i] ^= gfMul(g, factor)
		}
	}
	return rem
}

func applyQRMask(grid [][]bool, isFunc [][]bool, mask int) {
	dim := len(grid)
	for r := 0; r < dim; r++ {
		for c := 0; c < dim; c++ {
			if isFunc[r][c] {
				continue
			}
			invert := false
			switch mask {
			case 0:
				invert = (r+c)%2 == 0
			case 1:
				invert = r%2 == 0
			case 2:
				invert = c%3 == 0
			case 3:
				invert = (r+c)%3 == 0
			case 4:
				invert = (r/2+c/3)%2 == 0
			case 5:
				invert = (r*c)%2+(r*c)%3 == 0
			case 6:
				invert = ((r*c)%2+(r*c)%3)%2 == 0
			case 7:
				invert = ((r+c)%2+(r*c)%3)%2 == 0
			}
			if invert {
				grid[r][c] = !grid[r][c]
			}
		}
	}
}

func writeQRFormatBits(grid [][]bool, dim int, mask int) {
	// Level L 对应两位指标 01
	data := (0b01 << 3) | mask
	rem := data
	for i := 0; i < 10; i++ {
		rem = (rem << 1) ^ (((rem >> 9) & 1) * 0x537)
	}
	bits := ((data << 10) | rem) ^ 0x5412

	// 左上角周围
	for i := 0; i <= 5; i++ {
		grid[8][i] = ((bits >> i) & 1) == 1
	}
	grid[8][7] = ((bits >> 6) & 1) == 1
	grid[8][8] = ((bits >> 7) & 1) == 1
	grid[7][8] = ((bits >> 8) & 1) == 1
	for i := 9; i < 15; i++ {
		grid[14-i][8] = ((bits >> i) & 1) == 1
	}

	// 右上与左下副本
	for i := 0; i < 8; i++ {
		grid[8][dim-1-i] = ((bits >> i) & 1) == 1
	}
	for i := 8; i < 15; i++ {
		grid[dim-15+i][8] = ((bits >> i) & 1) == 1
	}
}

func qrVersionBits(ver int) int {
	rem := ver
	for i := 0; i < 12; i++ {
		rem = (rem << 1) ^ (((rem >> 11) & 1) * 0x1F25)
	}
	return (ver << 12) | rem
}

func cloneBoolGrid(src [][]bool) [][]bool {
	out := make([][]bool, len(src))
	for i := range src {
		out[i] = make([]bool, len(src[i]))
		copy(out[i], src[i])
	}
	return out
}

func scoreQRPenalty(grid [][]bool) int {
	dim := len(grid)
	penalty := 0
	for r := 0; r < dim; r++ {
		runColor := grid[r][0]
		runLen := 1
		for c := 1; c < dim; c++ {
			if grid[r][c] == runColor {
				runLen++
			} else {
				if runLen >= 5 {
					penalty += 3 + (runLen - 5)
				}
				runColor = grid[r][c]
				runLen = 1
			}
		}
		if runLen >= 5 {
			penalty += 3 + (runLen - 5)
		}
	}
	for c := 0; c < dim; c++ {
		runColor := grid[0][c]
		runLen := 1
		for r := 1; r < dim; r++ {
			if grid[r][c] == runColor {
				runLen++
			} else {
				if runLen >= 5 {
					penalty += 3 + (runLen - 5)
				}
				runColor = grid[r][c]
				runLen = 1
			}
		}
		if runLen >= 5 {
			penalty += 3 + (runLen - 5)
		}
	}
	for r := 0; r < dim-1; r++ {
		for c := 0; c < dim-1; c++ {
			v := grid[r][c]
			if grid[r][c+1] == v && grid[r+1][c] == v && grid[r+1][c+1] == v {
				penalty += 3
			}
		}
	}
	return penalty
}
