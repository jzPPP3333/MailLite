package mail

import (
	"reflect"
	"testing"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
)

func TestFilterAndSortMissingUIDs(t *testing.T) {
	remote := []imap.UID{101, 105, 102, 105, 0, 109, 103}
	local := map[uint32]struct{}{
		102: {},
		109: {},
	}
	got := filterAndSortMissingUIDs(remote, local)
	want := []imap.UID{105, 103, 101}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("缺失 UID 过滤与降序排列不预期: got=%v, want=%v", got, want)
	}
}

func TestNextHistoryWindowHighSlidingCoverage(t *testing.T) {
	total := uint32(3205)
	covered := make([]bool, total+1)
	high := total
	steps := 0

	for high >= 1 {
		steps++
		if steps > 10 {
			t.Fatalf("滑动窗口出现死循环: high=%d", high)
		}
		var low uint32 = 1
		if high > uidWindowSize {
			low = high - uidWindowSize + 1
		}
		for seq := low; seq <= high; seq++ {
			covered[seq] = true
		}
		nextHigh, ok := nextHistoryWindowHigh(low, high, uidWindowOverlap)
		if !ok {
			break
		}
		if nextHigh >= high {
			t.Fatalf("窗口上限未严格递减: prev=%d, next=%d", high, nextHigh)
		}
		high = nextHigh
	}

	for seq := uint32(1); seq <= total; seq++ {
		if !covered[seq] {
			t.Fatalf("序号 %d 未被全量历史窗口覆盖", seq)
		}
	}
}

func TestFullSyncGateConcurrencyAndFIFORelay(t *testing.T) {
	var woken []int64
	gate := newFullSyncGate(2, func(accountID int64) {
		woken = append(woken, accountID)
	})

	// 10 个账号同时请求全量回填：仅前 2 个立即获得槽位，后 8 个进入 FIFO 等待队列
	for id := int64(1); id <= 10; id++ {
		got := gate.tryAcquire(id)
		want := id <= 2
		if got != want {
			t.Fatalf("账号 %d tryAcquire=%v, want=%v", id, got, want)
		}
	}
	// 重复请求同一排队账号保持幂等，不重复入队
	if gate.tryAcquire(3) {
		t.Fatalf("槽位未释放时排队账号 3 不应提前抢占成功")
	}
	if len(gate.queue) != 8 {
		t.Fatalf("排队队列长度异常: got=%d, want=8", len(gate.queue))
	}

	// 账号 1 完成并释放槽位 -> 自动唤醒队首账号 3；若新账号 99 在唤醒窗口内抢先调用 tryAcquire，不得插队抢走账号 3 的槽位
	woken = nil
	gate.release(1)
	if !reflect.DeepEqual(woken, []int64{3}) {
		t.Fatalf("账号 1 释放后唤醒目标不预期: got=%v, want=[3]", woken)
	}
	if gate.tryAcquire(99) {
		t.Fatalf("新账号 99 不应在唤醒窗口内插队抢占队首账号 3 的槽位")
	}
	if !gate.tryAcquire(3) {
		t.Fatalf("被唤醒的队首账号 3 应成功获取空闲槽位")
	}
	gate.release(99)

	// 账号 2 完成释放槽位 -> 唤醒队首账号 4；若账号 4 在醒来前断线/取消排队（release(4)），应无缝接力唤醒账号 5
	woken = nil
	gate.release(2)
	if !reflect.DeepEqual(woken, []int64{4}) {
		t.Fatalf("账号 2 释放后唤醒目标不预期: got=%v, want=[4]", woken)
	}
	woken = nil
	gate.release(4)
	if !reflect.DeepEqual(woken, []int64{5}) {
		t.Fatalf("队首等待账号 4 退出后应立即接力唤醒账号 5: got=%v, want=[5]", woken)
	}
	if !gate.tryAcquire(5) {
		t.Fatalf("接力唤醒的账号 5 应成功获取槽位")
	}

	// 依次跑完剩余排队账号 6..10
	completed := []int64{1, 2, 3, 5}
	gate.release(3)
	gate.release(5)
	for len(gate.queue) > 0 {
		nextID := gate.queue[0]
		if !gate.tryAcquire(nextID) {
			t.Fatalf("排队账号 %d 获取槽位失败", nextID)
		}
		completed = append(completed, nextID)
		gate.release(nextID)
	}
	wantCompleted := []int64{1, 2, 3, 5, 6, 7, 8, 9, 10}
	if !reflect.DeepEqual(completed, wantCompleted) {
		t.Fatalf("全量接力完成顺序不预期: got=%v, want=%v", completed, wantCompleted)
	}
}

func TestChunkNormalUIDsByBytes(t *testing.T) {
	const limit = 8 * 1024 * 1024 // 8MB

	// 场景 1：25 封 40KB 小邮件（共约 1MB）保持单批拉取，零额外网络拆分
	small := make([]*imapclient.FetchMessageBuffer, 0, 25)
	for i := 1; i <= 25; i++ {
		small = append(small, &imapclient.FetchMessageBuffer{
			UID:        imap.UID(i),
			RFC822Size: 40 * 1024,
		})
	}
	smallChunks := chunkNormalUIDsByBytes(small, limit)
	if len(smallChunks) != 1 || len(smallChunks[0]) != 25 {
		t.Fatalf("小邮件不应被拆碎: chunks=%d", len(smallChunks))
	}

	// 场景 2：多封接近 5MB 的邮件按 <= 8MB 预算自动拆分子批，杜绝单批上百 MB 峰值
	heavy := []*imapclient.FetchMessageBuffer{
		{UID: 10, RFC822Size: 3 * 1024 * 1024},
		{UID: 11, RFC822Size: 4 * 1024 * 1024}, // 3+4 = 7MB <= 8MB -> 同一子批 [10, 11]
		{UID: 12, RFC822Size: 4 * 1024 * 1024}, // +4MB > 8MB -> 新子批 [12, 13]
		{UID: 13, RFC822Size: 3 * 1024 * 1024}, // 4+3 = 7MB <= 8MB
		{UID: 14, RFC822Size: 5 * 1024 * 1024}, // +5MB > 8MB -> 新子批 [14, 15]（15 未报大小按 256KB 估算）
		{UID: 15, RFC822Size: 0},
	}
	got := chunkNormalUIDsByBytes(heavy, limit)
	want := [][]imap.UID{
		{10, 11},
		{12, 13},
		{14, 15},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("大体积常规邮件按字节预算拆批不预期: got=%v, want=%v", got, want)
	}
}

