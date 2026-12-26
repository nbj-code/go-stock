package signal

/**
 * 缠论买卖点扫描计算（与前端 frontend/src/components/kline/calc/chan.ts 严格同口径）。
 *
 * 只实现买卖点链路：包含关系合并 → 分型 → 严格笔 → MACD 面积/成交量 → 一二三类买卖点。
 * 缠论买卖点不依赖中枢（chan.ts chanFindSignals 中 void pivots），全市场选股无需计算中枢。
 * 口径常量与 chan.ts 一致：分型间隔 4 根合并 K 线、面积收缩 0.95、量能收缩 1.0、MACD 12/26/9。
 */

import (
	"math"
	"sort"
)

const (
	chanMinStrokeGap    = 4
	chanAreaShrinkRatio = 0.95
	chanVolShrinkRatio  = 1.0
	chanMACDFast        = 12
	chanMACDSlow        = 26
	chanMACDSignal      = 9
)

type chanMBar struct {
	s, e            int
	high, low       float64
	highRaw, lowRaw int
}

type chanFractal struct {
	kind   string // "T" / "B"
	m, raw int
	price  float64
}

type chanStroke struct {
	start, end chanFractal
	direction  int // +1 上涨 / -1 下跌
	area       float64
	volume     float64
	low        float64
	high       float64
}

// ChanSignal 缠论买卖点（用于全市场扫描命中）
type ChanSignal struct {
	Kind    string  // B1/B2/B3/S1/S2/S3
	Side    string  // buy / sell
	Level   int     // 1/2/3
	RawIdx  int     // 信号所在 K 线原始下标
	Price   float64 // 信号价：买=笔低点，卖=笔高点
	Note      string
	Pending   bool // 落在最后一笔（未确认）
	strokeIdx int  // 仅用于与 chan.ts 同口径排序
}

func chanContains(aHigh, aLow, bHigh, bLow float64) bool {
	return (aHigh >= bHigh && aLow <= bLow) || (aHigh <= bHigh && aLow >= bLow)
}

func chanMergeInclusion(closes, highs, lows []float64) []chanMBar {
	n := len(highs)
	if n == 0 {
		return nil
	}
	merged := []chanMBar{{s: 0, e: 0, high: highs[0], low: lows[0], highRaw: 0, lowRaw: 0}}
	direction := 0
	for k := 1; k < n; k++ {
		prev := &merged[len(merged)-1]
		if chanContains(prev.high, prev.low, highs[k], lows[k]) {
			if direction == 0 {
				if highs[k] > prev.high && lows[k] > prev.low {
					direction = 1
				} else if highs[k] < prev.high && lows[k] < prev.low {
					direction = -1
				} else if closes[k] >= closes[k-1] {
					direction = 1
				} else {
					direction = -1
				}
			}
			if direction > 0 {
				if highs[k] >= prev.high {
					prev.high, prev.highRaw = highs[k], k
				}
				if lows[k] >= prev.low {
					prev.low, prev.lowRaw = lows[k], k
				}
			} else {
				if highs[k] <= prev.high {
					prev.high, prev.highRaw = highs[k], k
				}
				if lows[k] <= prev.low {
					prev.low, prev.lowRaw = lows[k], k
				}
			}
			prev.e = k
		} else {
			if highs[k] > prev.high {
				direction = 1
			} else if highs[k] < prev.high {
				direction = -1
			}
			merged = append(merged, chanMBar{s: k, e: k, high: highs[k], low: lows[k], highRaw: k, lowRaw: k})
		}
	}
	return merged
}

func chanFindFractals(merged []chanMBar) []chanFractal {
	out := []chanFractal{}
	for i := 1; i < len(merged)-1; i++ {
		a, m, c := merged[i-1], merged[i], merged[i+1]
		if m.high > a.high && m.high > c.high && m.low > a.low && m.low > c.low {
			out = append(out, chanFractal{kind: "T", m: i, raw: m.highRaw, price: m.high})
		} else if m.low < a.low && m.low < c.low && m.high < a.high && m.high < c.high {
			out = append(out, chanFractal{kind: "B", m: i, raw: m.lowRaw, price: m.low})
		}
	}
	return out
}

func chanBuildStrokeEndpoints(fractals []chanFractal) []chanFractal {
	eps := []chanFractal{}
	for _, f := range fractals {
		if len(eps) == 0 {
			eps = append(eps, f)
			continue
		}
		last := &eps[len(eps)-1]
		if f.kind == last.kind {
			if (f.kind == "T" && f.price >= last.price) || (f.kind == "B" && f.price <= last.price) {
				*last = f
			}
			continue
		}
		if f.m-last.m < chanMinStrokeGap {
			continue
		}
		if (last.kind == "B" && f.price > last.price) || (last.kind == "T" && f.price < last.price) {
			eps = append(eps, f)
		}
	}
	return eps
}

func chanEMA(values []float64, period int) []float64 {
	if len(values) == 0 {
		return nil
	}
	k := 2.0 / float64(period+1)
	out := make([]float64, len(values))
	out[0] = values[0]
	for i := 1; i < len(values); i++ {
		out[i] = out[i-1] + k*(values[i]-out[i-1])
	}
	return out
}

func chanHist(closes []float64) []float64 {
	e1 := chanEMA(closes, chanMACDFast)
	e2 := chanEMA(closes, chanMACDSlow)
	dif := make([]float64, len(closes))
	for i := range closes {
		dif[i] = e1[i] - e2[i]
	}
	dea := chanEMA(dif, chanMACDSignal)
	hist := make([]float64, len(closes))
	for i := range closes {
		hist[i] = 2 * (dif[i] - dea[i])
	}
	return hist
}

func chanAttachStrokeMetrics(strokes []chanStroke, vols, hist []float64) {
	n := len(vols)
	for i := range strokes {
		s := &strokes[i]
		a, b := s.start.raw, s.end.raw
		if a > b {
			a, b = b, a
		}
		if a < 0 {
			a = 0
		}
		if b >= n {
			b = n - 1
		}
		var area, volume float64
		for j := a; j <= b; j++ {
			h := hist[j]
			if s.direction > 0 {
				if h > 0 {
					area += h
				}
			} else if h < 0 {
				area += -h
			}
			volume += vols[j]
		}
		s.area, s.volume = area, volume
	}
}

// ChanSignals 计算给定 OHLCV 的缠论买卖点（与 chan.ts chanAnalyze().signals 一致）
func ChanSignals(highs, lows, closes, vols []float64) []ChanSignal {
	n := len(closes)
	if n == 0 || len(highs) != n || len(lows) != n || len(vols) != n {
		return nil
	}
	merged := chanMergeInclusion(closes, highs, lows)
	fractals := chanFindFractals(merged)
	eps := chanBuildStrokeEndpoints(fractals)
	if len(eps) < 3 {
		return nil
	}
	strokes := make([]chanStroke, 0, len(eps)-1)
	for i := 0; i < len(eps)-1; i++ {
		a, b := eps[i], eps[i+1]
		dir := -1
		if a.kind == "B" {
			dir = 1
		}
		strokes = append(strokes, chanStroke{
			start: a, end: b, direction: dir,
			low: math.Min(a.price, b.price), high: math.Max(a.price, b.price),
		})
	}
	chanAttachStrokeMetrics(strokes, vols, chanHist(closes))

	signals := []ChanSignal{}
	nStrokes := len(strokes)
	isPending := func(i int) bool { return i == nStrokes-1 }
	b1Strokes := map[int]bool{}
	s1Strokes := map[int]bool{}
	kindAtStroke := map[int]string{}

	// 一买/一卖：同向隔一笔背驰（MACD 面积 + 成交量双缩）
	for i := 2; i < nStrokes; i++ {
		s, ps := strokes[i], strokes[i-2]
		if s.direction != ps.direction {
			continue
		}
		areaShrink := s.area < ps.area*chanAreaShrinkRatio
		volShrink := s.volume < ps.volume*chanVolShrinkRatio
		if s.direction < 0 {
			if s.end.price < ps.end.price && s.start.price < ps.start.price && areaShrink && volShrink {
				signals = append(signals, ChanSignal{
					Kind: "B1", Side: "buy", Level: 1, RawIdx: s.end.raw, Price: s.low,
					Note: "下跌背驰：新低+高点下移，MACD面积与成交量同步收缩", Pending: isPending(i), strokeIdx: i,
				})
				b1Strokes[i] = true
				kindAtStroke[i] = "B1"
			}
		} else {
			if s.end.price > ps.end.price && s.start.price > ps.start.price && areaShrink && volShrink {
				signals = append(signals, ChanSignal{
					Kind: "S1", Side: "sell", Level: 1, RawIdx: s.end.raw, Price: s.high,
					Note: "上涨背驰：新高+低点上移，MACD面积与成交量同步收缩", Pending: isPending(i), strokeIdx: i,
				})
				s1Strokes[i] = true
				kindAtStroke[i] = "S1"
			}
		}
	}

	// 二买/二卖：一买后首次回抽不创新低 / 一卖后首次反抽不创新高
	for i := 2; i < nStrokes; i++ {
		s, ps := strokes[i], strokes[i-2]
		if _, ok := kindAtStroke[i]; ok {
			continue
		}
		if s.direction < 0 && b1Strokes[i-2] && s.end.price > ps.end.price {
			signals = append(signals, ChanSignal{
				Kind: "B2", Side: "buy", Level: 2, RawIdx: s.end.raw, Price: s.low,
				Note: "一买后首次回抽不创新低", Pending: isPending(i), strokeIdx: i,
			})
			kindAtStroke[i] = "B2"
		} else if s.direction > 0 && s1Strokes[i-2] && s.end.price < ps.end.price {
			signals = append(signals, ChanSignal{
				Kind: "S2", Side: "sell", Level: 2, RawIdx: s.end.raw, Price: s.high,
				Note: "一卖后首次反抽不创新高", Pending: isPending(i), strokeIdx: i,
			})
			kindAtStroke[i] = "S2"
		}
	}

	// 三买/三卖：突破前高后回踩不破 / 跌破前低后反抽不过
	for i := 2; i < nStrokes; i++ {
		s, ps := strokes[i], strokes[i-2]
		if s.direction != ps.direction {
			continue
		}
		if _, ok := kindAtStroke[i]; ok {
			continue
		}
		if s.direction < 0 {
			prevTop, curTop, curLow := ps.start.price, s.start.price, s.end.price
			if curTop > prevTop && curLow > prevTop {
				signals = append(signals, ChanSignal{
					Kind: "B3", Side: "buy", Level: 3, RawIdx: s.end.raw, Price: s.low,
					Note: "突破前高后回踩不破", Pending: isPending(i), strokeIdx: i,
				})
				kindAtStroke[i] = "B3"
			}
		} else {
			prevBottom, curBottom, curTop := ps.start.price, s.start.price, s.end.price
			if curBottom < prevBottom && curTop < prevBottom {
				signals = append(signals, ChanSignal{
					Kind: "S3", Side: "sell", Level: 3, RawIdx: s.end.raw, Price: s.high,
					Note: "跌破前低后反抽不过", Pending: isPending(i), strokeIdx: i,
				})
				kindAtStroke[i] = "S3"
			}
		}
	}

	sort.SliceStable(signals, func(a, b int) bool {
		x, y := signals[a], signals[b]
		if x.RawIdx != y.RawIdx {
			return x.RawIdx < y.RawIdx
		}
		if x.strokeIdx != y.strokeIdx {
			return x.strokeIdx < y.strokeIdx
		}
		return x.Kind < y.Kind
	})
	return signals
}
