package mail

import (
	"reflect"
	"testing"

	"github.com/emersion/go-imap/v2"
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
