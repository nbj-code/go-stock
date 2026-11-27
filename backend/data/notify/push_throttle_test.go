package notify

import (
	"testing"
	"time"
)

func TestPushRateGateAcquire(t *testing.T) {
	g := &pushRateGate{limit: 2, window: 120 * time.Millisecond, minInterval: 0}
	if !g.acquire(20 * time.Millisecond) {
		t.Fatal("第 1 条应立即放行")
	}
	if !g.acquire(20 * time.Millisecond) {
		t.Fatal("第 2 条应立即放行")
	}
	if g.acquire(20 * time.Millisecond) {
		t.Fatal("窗口已满且等待上限很短时应跳过，而不是无限排队")
	}
	time.Sleep(140 * time.Millisecond)
	if !g.acquire(20 * time.Millisecond) {
		t.Fatal("窗口滑出后应重新放行")
	}
}

func TestPushRateGateMinInterval(t *testing.T) {
	g := &pushRateGate{limit: 10, window: time.Minute, minInterval: 60 * time.Millisecond}
	if !g.acquire(20 * time.Millisecond) {
		t.Fatal("首条应立即放行")
	}
	if g.acquire(10 * time.Millisecond) {
		t.Fatal("未达到最小间隔且等待上限不足时应跳过")
	}
	start := time.Now()
	if !g.acquire(200 * time.Millisecond) {
		t.Fatal("等待到最小间隔后应放行")
	}
	if elapsed := time.Since(start); elapsed < 40*time.Millisecond {
		t.Fatalf("应排队等待而非立即放行，实际等待 %v", elapsed)
	}
}

func TestPushAtAllBlockedOnce(t *testing.T) {
	robot := "unit-test-robot-at-all"
	ResetPushThrottleForTest(pushKindDingTalk, robot)
	defer ResetPushThrottleForTest(pushKindDingTalk, robot)

	if atAllBlockedFor(pushKindDingTalk, robot) {
		t.Fatal("初始状态不应被标记为禁止 @所有人")
	}
	if !markAtAllBlocked(pushKindDingTalk, robot) {
		t.Fatal("首次记录应返回 true")
	}
	if !atAllBlockedFor(pushKindDingTalk, robot) {
		t.Fatal("记录后应返回禁止 @所有人")
	}
	if markAtAllBlocked(pushKindDingTalk, robot) {
		t.Fatal("重复记录应返回 false（避免重复打日志）")
	}
	if atAllBlockedFor(pushKindFeishu, robot) {
		t.Fatal("不同通道的状态应互不影响")
	}
}

func TestFeishuIsRateLimited(t *testing.T) {
	cases := []struct {
		code int
		body string
		want bool
	}{
		{9499, `{"code":9499,"msg":"too many request"}`, true},
		{1234, `{"code":1234,"msg":"Too Many Request"}`, true},
		{0, `{"code":0,"msg":"success"}`, false},
		{230002, `{"code":230002,"msg":"bot not in chat"}`, false},
	}
	for _, c := range cases {
		if got := feishuIsRateLimited(c.code, c.body); got != c.want {
			t.Errorf("feishuIsRateLimited(%d, %s) = %v, want %v", c.code, c.body, got, c.want)
		}
	}
}
