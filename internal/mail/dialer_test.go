package mail

import (
	"errors"
	"testing"

	"github.com/emersion/go-imap/v2"
)

func TestPresetsAndProxyRouting(t *testing.T) {
	gmail := InferPreset("my.sub.acc@gmail.com")
	if gmail.Provider != "gmail" || gmail.DefaultProxyMode != "auto_proxy" || gmail.IMAPHost != "imap.gmail.com" {
		t.Fatalf("Gmail 预设异常: %+v", gmail)
	}

	qq := InferPreset("123456@qq.com")
	if qq.Provider != "qq" || qq.DefaultProxyMode != "direct" || qq.IMAPHost != "imap.qq.com" {
		t.Fatalf("QQ 预设异常: %+v", qq)
	}

	n163 := InferPreset("hello@163.com")
	if n163.Provider != "163" || !n163.NeedsIMAPID || n163.DefaultProxyMode != "direct" {
		t.Fatalf("163 预设异常: %+v", n163)
	}

	// 验证 QQ/163 默认 direct 策略下绝不误走全局海外代理
	if got := ResolveEffectiveProxy("direct", "", "http://127.0.0.1:7890"); got != "" {
		t.Fatalf("direct 模式不应返回代理地址: got %q", got)
	}

	// 验证 Gmail auto_proxy 策略自动使用全局代理并规范化协议头
	if got := ResolveEffectiveProxy("auto_proxy", "", "127.0.0.1:7890"); got != "http://127.0.0.1:7890" {
		t.Fatalf("auto_proxy 解析异常: got %q", got)
	}

	// 验证 UIDRange 通配符生成 "101:*"
	var uSet imap.UIDSet
	uSet.AddRange(101, 0)
	if uSet.String() != "101:*" {
		t.Fatalf("UIDSet 通配符格式不匹配: got %q", uSet.String())
	}

	// 验证鉴权熔断错误识别
	if !IsAuthFailure(errors.New("imap: NO [AUTHENTICATIONFAILED] Login fail")) {
		t.Fatalf("未能识别 QQ AUTHENTICATIONFAILED 错误")
	}
	if IsAuthFailure(errors.New("dial tcp: i/o timeout")) {
		t.Fatalf("网络超时不应被误判为永久鉴权错误")
	}
}
