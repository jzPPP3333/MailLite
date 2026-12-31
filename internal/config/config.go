package config

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// Version 由主程序入口在启动时同步当前语义化版本号（如 v1.2.0）
var Version = "v1.3.26"

// Config 保存守护进程运行期的核心监听与路径参数
type Config struct {
	Host             string
	Port             int
	DataDir          string
	OpenWeb          bool
	DisableKey       bool // 跳过系统 Keychain 交互（单测、开发模式或 --disable-keychain）
	PreferKeyfile    bool // 若 .master.key 已存在则优先直读，避免 macOS ad-hoc 签名反复弹 Keychain 授权框
	RequireAuth      bool // 公网云端部署模式：强制所有请求（含本机 Nginx 反代）通过口令鉴权
	DesktopManaged   bool // 是否由桌面客户端外壳托管运行（禁用单文件自替换、由宿主接管原生通知）
	AutoPortFallback bool // 默认端口被占用时自动回退至空闲回环端口 (:0)
	SeedDemo         bool // 启动时在隔离目录预置可交互示例邮箱与模板邮件
	StrictReadonly   bool // 严格只读模式（仅 OnlyIn 默认 true，Full 默认 false）：禁止一切 IMAP Flag 回写，INBOX 以只读方式 SELECT
}

// Default 返回面向 macOS 本地单机运行的默认配置（HTTP 底层绑定全网卡，由中间件默认严格拦截非 127.0.0.1 请求，开启局域网开关后支持 iOS 秒连）
func Default() (*Config, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, fmt.Errorf("获取用户主目录失败: %w", err)
	}
	host := "0.0.0.0"
	if IsLite {
		host = "127.0.0.1"
	}
	return &Config{
		Host:           host,
		Port:           18888,
		DataDir:        filepath.Join(home, ".mailbox-hub"),
		StrictReadonly: IsLite,
	}, nil
}

// EnsureDirs 创建运行所需的数据目录与附件缓存目录
func (c *Config) EnsureDirs() error {
	if err := os.MkdirAll(c.DataDir, 0o700); err != nil {
		return fmt.Errorf("创建数据目录失败: %w", err)
	}
	if err := os.MkdirAll(c.AttachmentsDir(), 0o700); err != nil {
		return fmt.Errorf("创建附件缓存目录失败: %w", err)
	}
	return nil
}

// DBPath 返回 SQLite 数据库文件路径
func (c *Config) DBPath() string {
	return filepath.Join(c.DataDir, "mailbox.db")
}

// AttachmentsDir 返回邮件附件与内联图片本地缓存目录
func (c *Config) AttachmentsDir() string {
	return filepath.Join(c.DataDir, "attachments")
}

// ListenAddr 返回 HTTP 监听地址
func (c *Config) ListenAddr() string {
	return fmt.Sprintf("%s:%d", c.Host, c.Port)
}

func normalizeDirPath(dir string) string {
	cleaned := filepath.Clean(strings.TrimSpace(dir))
	if cleaned == "" || cleaned == "." {
		if abs, err := filepath.Abs(cleaned); err == nil {
			cleaned = abs
		}
	} else if abs, err := filepath.Abs(cleaned); err == nil {
		cleaned = abs
	}

	// 尽力沿已存在的最深祖先解析符号链接（兼容目标目录尚未创建的情况）
	var tail []string
	cur := cleaned
	for {
		if resolved, err := filepath.EvalSymlinks(cur); err == nil {
			for i := len(tail) - 1; i >= 0; i-- {
				resolved = filepath.Join(resolved, tail[i])
			}
			return filepath.Clean(resolved)
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			break
		}
		tail = append(tail, filepath.Base(cur))
		cur = parent
	}
	return cleaned
}

// IsSameDirPath 判断两个目录路径是否指向同一位置（兼容相对路径、符号链接及大小写不敏感文件系统）
func IsSameDirPath(a, b string) bool {
	na := normalizeDirPath(a)
	nb := normalizeDirPath(b)
	if runtime.GOOS == "darwin" || runtime.GOOS == "windows" {
		return strings.EqualFold(na, nb)
	}
	return na == nb
}

// IsDefaultProductionDataDir 判断目标目录是否指向当前用户默认生产数据目录 (~/.mailbox-hub)
func IsDefaultProductionDataDir(dir string) bool {
	def, err := Default()
	if err != nil {
		return false
	}
	return IsSameDirPath(dir, def.DataDir)
}
