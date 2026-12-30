package store

import (
	"path/filepath"
	"testing"
	"time"
)

func openCalendarTestStore(t *testing.T) *Store {
	t.Helper()
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "calendar.db"), mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	t.Cleanup(func() {
		_ = st.Close()
	})
	return st
}

func TestUpdateCalendarEventStartAtResetsRemindedAt(t *testing.T) {
	st := openCalendarTestStore(t)
	now := time.Now().Unix()
	ev, err := st.CreateCalendarEvent(CalendarEventInput{
		Title:   "改期重置提醒",
		StartAt: now + 600,
		EndAt:   now + 1200,
	})
	if err != nil {
		t.Fatalf("创建日程失败: %v", err)
	}

	claimed, err := st.ClaimDueEventReminders(now+100, 600)
	if err != nil {
		t.Fatalf("认领提醒失败: %v", err)
	}
	if len(claimed) != 1 || claimed[0].ID != ev.ID || claimed[0].RemindedAt <= 0 {
		t.Fatalf("日程提醒认领异常: %+v", claimed)
	}

	title := "仅修改标题"
	updated, err := st.UpdateCalendarEvent(ev.ID, CalendarEventPatch{Title: &title})
	if err != nil {
		t.Fatalf("仅修改标题失败: %v", err)
	}
	if updated.RemindedAt != claimed[0].RemindedAt {
		t.Fatalf("仅修改标题不应重置 reminded_at: got=%d want=%d", updated.RemindedAt, claimed[0].RemindedAt)
	}

	newStart := ev.StartAt + 1800
	updated, err = st.UpdateCalendarEvent(ev.ID, CalendarEventPatch{StartAt: &newStart})
	if err != nil {
		t.Fatalf("修改开始时间失败: %v", err)
	}
	if updated.StartAt != newStart {
		t.Fatalf("StartAt 未更新: got=%d want=%d", updated.StartAt, newStart)
	}
	if updated.RemindedAt != 0 {
		t.Fatalf("修改 StartAt 后 reminded_at 应重置为 0，实际=%d", updated.RemindedAt)
	}
}

func TestAttachCalendarConflictsDetectsOverlapWithinWindow(t *testing.T) {
	st := openCalendarTestStore(t)
	base := time.Now().Add(24 * time.Hour).Unix()

	create := func(title string, start, end int64) CalendarEvent {
		t.Helper()
		ev, err := st.CreateCalendarEvent(CalendarEventInput{
			Title:   title,
			StartAt: start,
			EndAt:   end,
		})
		if err != nil {
			t.Fatalf("创建日程 %q 失败: %v", title, err)
		}
		return *ev
	}

	// 窗口外的历史与远期日程不应干扰窗口内冲突检测
	_ = create("历史日程", base-100000, base-96400)
	_ = create("远期日程", base+100000, base+103600)
	evA := create("冲突A", base, base+3600)
	evB := create("冲突B", base+1800, base+5400)
	evC := create("无冲突C", base+7200, base+9000)

	items, err := st.ListCalendarEvents(CalendarEventQuery{
		FromUnix: base - 3600,
		ToUnix:   base + 9000,
		Limit:    50,
	})
	if err != nil {
		t.Fatalf("ListCalendarEvents 失败: %v", err)
	}
	if len(items) != 3 {
		t.Fatalf("窗口内应仅有 A/B/C 三条日程，实际 %d: %+v", len(items), items)
	}
	byID := make(map[int64]CalendarEvent, len(items))
	for _, item := range items {
		byID[item.ID] = item
	}
	conflictIDs := func(ev CalendarEvent) map[int64]bool {
		out := make(map[int64]bool, len(ev.Conflicts))
		for _, c := range ev.Conflicts {
			out[c.ID] = true
		}
		return out
	}
	conflictsA := conflictIDs(byID[evA.ID])
	if len(conflictsA) != 1 || !conflictsA[evB.ID] {
		t.Fatalf("冲突A 应仅与冲突B 重叠: %+v", byID[evA.ID].Conflicts)
	}
	conflictsB := conflictIDs(byID[evB.ID])
	if len(conflictsB) != 1 || !conflictsB[evA.ID] {
		t.Fatalf("冲突B 应仅与冲突A 重叠: %+v", byID[evB.ID].Conflicts)
	}
	if len(byID[evC.ID].Conflicts) != 0 {
		t.Fatalf("无冲突C 不应检测到冲突: %+v", byID[evC.ID].Conflicts)
	}
}
