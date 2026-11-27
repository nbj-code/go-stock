package notify

import (
	"errors"
	"sync"
	"time"
)

// 进程级推送闸门。
// 程序启动时会立即跑一轮价格/成本价预警，而预警去重状态是纯内存的，
// 重启会重放全部历史预警；这些预警又通过 goroutine 并发发往钉钉与飞书，
// 瞬间几十条请求会撞上机器人限流（钉钉 660026 / 飞书 9499）。
// 这里做两件事：
//  1. 按机器人地址做滑动窗口限速，超出的请求排队等待而不是并发打出去；
//  2. 记住「该群不允许 @所有人」，后续消息直接不带 @all，避免每条都先失败再降级重发，请求量直接减半。

const (
	pushKindDingTalk = "dingding"
	pushKindFeishu   = "feishu"

	// 钉钉自定义机器人常见限制为 20 条/分钟，留 2 条余量
	dingTalkLimitPerMinute = 18
	dingTalkMinInterval    = 3 * time.Second
	// 飞书自定义机器人对突发更敏感（约 5 条/秒），按 1 条/秒保守发送
	feishuLimitPerMinute = 50
	feishuMinInterval    = time.Second

	pushRateWindow = time.Minute
	pushMaxWait    = 90 * time.Second
)

var errPushThrottled = errors.New("推送过于频繁，本条消息已跳过（机器人限速）")

type pushRateGate struct {
	mu          sync.Mutex
	sent        []time.Time
	last        time.Time
	limit       int
	window      time.Duration
	minInterval time.Duration
}

var pushGates sync.Map        // kind|robot -> *pushRateGate
var pushAtAllBlocked sync.Map // kind|robot -> struct{}（该群不允许 @所有人）

func pushKey(kind, robot string) string { return kind + "|" + robot }

func pushGateFor(kind, robot string) *pushRateGate {
	limit, interval := dingTalkLimitPerMinute, dingTalkMinInterval
	if kind == pushKindFeishu {
		limit, interval = feishuLimitPerMinute, feishuMinInterval
	}
	gate := &pushRateGate{limit: limit, window: pushRateWindow, minInterval: interval}
	actual, _ := pushGates.LoadOrStore(pushKey(kind, robot), gate)
	return actual.(*pushRateGate)
}

// acquire 领取一个发送名额：同时满足「距上一条 >= minInterval」与「窗口内条数 < limit」。
// 未满足时排队等待；超过 maxWait 仍拿不到名额则返回 false（调用方跳过本条，不再重试）。
func (g *pushRateGate) acquire(maxWait time.Duration) bool {
	deadline := time.Now().Add(maxWait)
	for {
		g.mu.Lock()
		now := time.Now()
		cutoff := now.Add(-g.window)
		i := 0
		for i < len(g.sent) && g.sent[i].Before(cutoff) {
			i++
		}
		if i > 0 {
			g.sent = append([]time.Time(nil), g.sent[i:]...)
		}

		wait := time.Duration(0)
		if !g.last.IsZero() && now.Sub(g.last) < g.minInterval {
			wait = g.minInterval - now.Sub(g.last)
		}
		if len(g.sent) >= g.limit {
			if w := g.window - now.Sub(g.sent[0]); w > wait {
				wait = w
			}
		}
		if wait <= 0 {
			g.sent = append(g.sent, now)
			g.last = now
			g.mu.Unlock()
			return true
		}
		g.mu.Unlock()

		if wait < time.Millisecond {
			wait = time.Millisecond
		}
		if now.Add(wait).After(deadline) {
			return false
		}
		time.Sleep(wait)
	}
}

func atAllBlockedFor(kind, robot string) bool {
	_, ok := pushAtAllBlocked.Load(pushKey(kind, robot))
	return ok
}

// markAtAllBlocked 记录该机器人所在群禁止 @所有人，返回是否为首次记录（用于只打一次日志）
func markAtAllBlocked(kind, robot string) bool {
	_, loaded := pushAtAllBlocked.LoadOrStore(pushKey(kind, robot), struct{}{})
	return !loaded
}

// ResetPushThrottleForTest 仅供单元测试清理全局状态
func ResetPushThrottleForTest(kind, robot string) {
	key := pushKey(kind, robot)
	pushGates.Delete(key)
	pushAtAllBlocked.Delete(key)
}
