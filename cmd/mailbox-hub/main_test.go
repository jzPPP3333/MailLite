package main

import "testing"

func TestApplyDefaultRuntimeMemoryLimits(t *testing.T) {
	const memLimit = int64(192 << 20)
	cases := []struct {
		name         string
		env          map[string]string
		wantMemLimit bool
		wantMemValue int64
		wantGC       bool
		wantGCValue  int
	}{
		{
			name:         "未设置环境变量时应用默认值",
			env:          map[string]string{},
			wantMemLimit: true,
			wantMemValue: memLimit,
			wantGC:       true,
			wantGCValue:  75,
		},
		{
			name:         "空白环境变量视为未设置",
			env:          map[string]string{"GOMEMLIMIT": "   ", "GOGC": "\t"},
			wantMemLimit: true,
			wantMemValue: memLimit,
			wantGC:       true,
			wantGCValue:  75,
		},
		{
			name:         "已设置 GOMEMLIMIT 时不覆盖",
			env:          map[string]string{"GOMEMLIMIT": "256MiB"},
			wantMemLimit: false,
			wantGC:       true,
			wantGCValue:  75,
		},
		{
			name:         "已设置 GOGC 时不覆盖",
			env:          map[string]string{"GOGC": "100"},
			wantMemLimit: true,
			wantMemValue: memLimit,
			wantGC:       false,
		},
		{
			name:         "同时设置时均不覆盖",
			env:          map[string]string{"GOMEMLIMIT": "512MiB", "GOGC": "off"},
			wantMemLimit: false,
			wantGC:       false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			getenv := func(key string) string {
				return tc.env[key]
			}
			memCalled := 0
			var gotMemLimit int64
			setMemLimit := func(v int64) int64 {
				memCalled++
				gotMemLimit = v
				return v
			}
			gcCalled := 0
			gotGCPercent := 0
			setGCPercent := func(v int) int {
				gcCalled++
				gotGCPercent = v
				return v
			}

			applyDefaultRuntimeMemoryLimits(getenv, setMemLimit, setGCPercent)

			if tc.wantMemLimit {
				if memCalled != 1 || gotMemLimit != tc.wantMemValue {
					t.Fatalf("setMemLimit 调用异常: called=%d value=%d want=%d", memCalled, gotMemLimit, tc.wantMemValue)
				}
			} else if memCalled != 0 {
				t.Fatalf("已设置 GOMEMLIMIT 时不应调用 setMemLimit，实际调用 %d 次", memCalled)
			}

			if tc.wantGC {
				if gcCalled != 1 || gotGCPercent != tc.wantGCValue {
					t.Fatalf("setGCPercent 调用异常: called=%d value=%d want=%d", gcCalled, gotGCPercent, tc.wantGCValue)
				}
			} else if gcCalled != 0 {
				t.Fatalf("已设置 GOGC 时不应调用 setGCPercent，实际调用 %d 次", gcCalled)
			}
		})
	}
}
