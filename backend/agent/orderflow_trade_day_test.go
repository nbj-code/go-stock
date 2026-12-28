package agent

import (
	"testing"
	"time"
)

// TestOrderFlowTradeDayClosedAt 交易时段内视为未收盘（盘中提前执行不得定稿当日），
// 15:00 之后与历史交易日视为已收盘（可写完成标记）。
func TestOrderFlowTradeDayClosedAt(t *testing.T) {
	day := time.Date(2026, 12, 28, 0, 0, 0, 0, time.Local)
	cases := []struct {
		name string
		now  time.Time
		want bool
	}{
		{"上午盘中", time.Date(2026, 12, 28, 9, 45, 0, 0, time.Local), false},
		{"午后盘中", time.Date(2026, 12, 28, 14, 30, 0, 0, time.Local), false},
		{"收盘后", time.Date(2026, 12, 28, 15, 40, 0, 0, time.Local), true},
		{"当日 15:00 整", time.Date(2026, 12, 28, 15, 0, 0, 0, time.Local), true},
	}
	for _, c := range cases {
		if got := orderFlowTradeDayClosedAt(day, c.now); got != c.want {
			t.Errorf("%s: orderFlowTradeDayClosedAt = %v, want %v", c.name, got, c.want)
		}
	}
	// 历史交易日：无论当前时刻都视为已收盘
	history := time.Date(2026, 12, 24, 0, 0, 0, 0, time.Local)
	if !orderFlowTradeDayClosedAt(history, time.Date(2026, 12, 28, 10, 0, 0, 0, time.Local)) {
		t.Errorf("历史交易日应视为已收盘")
	}
}
