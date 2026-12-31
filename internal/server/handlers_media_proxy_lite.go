//go:build lite

package server

// OnlyIn / Lite 版物理禁用外链图片代理端点，零远端图片拉取。
func (s *Server) registerMediaProxyRoutes() {}

// SignProxyImageURL 在 Lite 版中恒为空，防止任何调用路径签发代理图片链接。
func (rs *RedirectSigner) SignProxyImageURL(int64, string) string { return "" }
