# OTP 提取基线

记录日期：2026-12-23（2026-12-29 Slice 1B 复验更新）
平台：darwin/arm64，Apple M6
Go 基准命令：`go test -run=^$ -bench=BenchmarkExtractWithHints -benchmem ./internal/otp`

## BenchmarkExtractWithHints

```text
BenchmarkExtractWithHints-12  1903  638558 ns/op  23696 B/op  234 allocs/op
```

本次基准使用 GitHub 验证邮件的 subject、纯文本、HTML 正文和两个收件人提示，`ExtractWithHints` 返回值写入包级 sink 以避免编译器消除调用。该数字用于同一平台和相近 Go 工具链下的回归比较，不作为跨平台 SLA。

## 标注回归集

`internal/otp/extractor_test.go` 中的 `TestExtractOTP` 使用显式 `otpPositive` / `otpNegative` 标注，覆盖 64 个样例。正样本要求提取结果与标注验证码完全相同，负样本要求结果为空。

| 指标 | 数值 |
| --- | ---: |
| 样本总数 | 64 |
| 正样本 | 51 |
| 负样本 | 13 |
| TP | 51 |
| TN | 13 |
| FP | 0 |
| FN | 0 |
| 准确率 `(TP+TN)/N` | 100.00% |
| 精确率 `TP/(TP+FP)` | 100.00% |
| 召回率 `TP/(TP+FN)` | 100.00% |

统计命令：`go test -v ./internal/otp -run '^TestExtractOTP$'`。测试日志中的统计行是 `samples=64 positives=51 negatives=13 TP=51 TN=13 FP=0 FN=0 accuracy=100.00% precision=100.00% recall=100.00%`。

## FuzzExtractWithHints

Fuzz harness 位于 `internal/otp/extractor_test.go` 的 `FuzzExtractWithHints`，包含中英文验证码、HTML 验证链接和空输入种子。

2026-12-23 01:57:50 CST 实际运行：

```text
go test -run=^$ -fuzz=FuzzExtractWithHints -fuzztime=60s ./internal/otp
```

结果：退出码 0，`execs=73017`，`new interesting=21`，运行结束输出 `PASS`，整个 60 秒运行无 panic。

2026-12-29 复验（Slice 1B 提码内核升级后）：短时 fuzz 10s 运行退出码 0，`execs=168878`，`new interesting=152`，无 panic；原 60 秒无 panic 基线保持有效。
