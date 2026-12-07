//go:build !custom_agent_cli

package main

// runCustomSubcommand 为高阶用户本地自行构建自定义子命令预留的编译期扩展桩。
// 为防止重要隐私邮件泄露，MailLite 官方 Full / Lite 发行版默认不内置任何 AI Agent 读信/接码 CLI 子命令。
// 详见 docs/local-agent-extension.md。
func runCustomSubcommand(_ string, _ []string) bool {
	return false
}
