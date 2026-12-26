/**
 * 缠论结构计算（纯函数，无 I/O / 无图表依赖）。
 *
 * 移植自 chan_tdx/engine/chan.py 的严格口径：
 *   包含关系合并 → 分型 → 严格笔 → 中枢 → 背驰与一/二/三类买卖点 → 同级别分解
 *
 * 输入直接沿用 extractOHLCV(mergedRawRows) 的 opens/highs/lows/closes/vols，
 * 输出中的 raw / rawIdx 均为输入数组下标，供 lightweight-charts primitive 映射 time。
 */

export interface ChanBar {
  idx: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

export interface ChanMBar {
  s: number
  e: number
  high: number
  low: number
  highRaw: number
  lowRaw: number
}

export interface ChanFractal {
  kind: 'T' | 'B'
  m: number
  raw: number
  price: number
  confirmed: boolean
}

export interface ChanStroke {
  i: number
  start: ChanFractal
  end: ChanFractal
  direction: number
  high: number
  low: number
  area: number
  absArea: number
  volume: number
  bars: number
  pending: boolean
}

export interface ChanPivot {
  i: number
  startStroke: number
  endStroke: number
  zg: number
  zd: number
  gg: number
  dd: number
  startIdx: number
  endIdx: number
  leavingStroke: number
}

export interface ChanSignal {
  kind: string
  side: 'buy' | 'sell'
  level: number
  rawIdx: number
  price: number
  strokeIdx: number
  area: number
  prevArea: number
  volume: number
  prevVolume: number
  note: string
  pending: boolean
}

export interface ChanSegment {
  kind: string
  startStroke: number
  endStroke: number
  startIdx: number
  endIdx: number
  zg: number
  zd: number
  pivotCount: number
}

/**
 * 严格线段（阶段 1：仅计算与绘制，不参与中枢/买卖点）。
 * 采用特征序列分型法：上涨段的特征序列取向下笔，向下处理包含；下跌段反之。
 */
export interface ChanStrictSegment {
  i: number
  direction: 1 | -1
  startStroke: number
  endStroke: number
  startRaw: number
  endRaw: number
  startPrice: number
  endPrice: number
  pending: boolean
  featureKind: 'T' | 'B'
}

/**
 * 线段中枢（阶段 2）：由至少三个严格线段重叠构成，不参与买卖点。
 */
export interface ChanStrictPivot {
  i: number
  startSegment: number
  endSegment: number
  zg: number
  zd: number
  gg: number
  dd: number
  startIdx: number
  endIdx: number
  leavingSegment: number
  pending: boolean
}

export interface ChanAnalysis {
  bars: ChanBar[]
  merged: ChanMBar[]
  fractals: ChanFractal[]
  strokes: ChanStroke[]
  pivots: ChanPivot[]
  signals: ChanSignal[]
  segments: ChanSegment[]
  strictSegments: ChanStrictSegment[]
  strictPivots: ChanStrictPivot[]
  dif: number[]
  dea: number[]
  hist: number[]
}

export interface ChanInput {
  opens: number[]
  highs: number[]
  lows: number[]
  closes: number[]
  vols?: number[]
  volumes?: number[]
}

export const CHAN_MIN_STROKE_GAP = 4
export const CHAN_AREA_SHRINK_RATIO = 0.95
export const CHAN_VOL_SHRINK_RATIO = 1.0
export const CHAN_MACD_FAST = 12
export const CHAN_MACD_SLOW = 26
export const CHAN_MACD_SIGNAL = 9
/**
 * 中枢离开判定阈值：走势穿出中枢区间后，超出幅度需达到区间宽度的该比例，
 * 才算“吞掉中枢的第三段离开”，中枢立即断开；仅擦边（小幅越界）仍按中枢震荡延伸处理。
 */
export const CHAN_PIVOT_LEAVE_MARGIN = 0.5

/**
 * 线段中枢：整段吞掉中枢的离开判定。
 *
 * 缠论口径：中枢由连续三个次级别走势重叠构成；后续走势仍在中枢区间附近震荡则中枢延伸，
 * 出现“第三段离开”则中枢结束，其后另起中枢。这里落地为两条可判定规则：
 * 1) 后续走势区间与中枢区间完全无重叠 → 已离开中枢；
 * 2) 后续走势从中枢区间下方穿到上方（或反向）把中枢整段吞掉，且穿出幅度达到区间宽度的一定比例
 *    → 典型的第三段离开，中枢结构被破坏，中枢立即断开；
 * 3) 穿出幅度不足 → 视为中枢区间附近的正常震荡，中枢继续延伸。
 *
 * 注意：只对中枢的“延伸段”生效；构成中枢的前三段必然跨越中枢区间，不能据此判离开。
 *
 * @param zd 中枢下沿
 * @param zg 中枢上沿
 * @param low 后续走势区间下沿
 * @param high 后续走势区间上沿
 */
export function chanIsPivotLeaving(zd: number, zg: number, low: number, high: number): boolean {
  if (!(low <= zg && high >= zd)) return true
  const width = zg - zd
  if (!(width > 0)) return true
  const margin = width * CHAN_PIVOT_LEAVE_MARGIN
  const through = low <= zd && high >= zg
  if (!through) return false
  return (high - zg) >= margin || (zd - low) >= margin
}

/**
 * 线段中枢专用：有效离开判定。
 *
 * 经典口径要等“回抽不回中枢区间”才确认中枢结束，但线段级别的离开幅度本身就是结构性行情，
 * 等回抽会让中枢框横跨整段单边行情（把一段大涨整个圈在框里），实盘判读会被严重误导。
 * 这里放宽为：延伸段终点离开中枢区间的幅度达到区间宽度的一半即视为有效离开，中枢立即断开，
 * 其后另起中枢。
 *
 * 笔中枢仍沿用经典口径（回抽回中枢区间即延续）：笔是更细一级的结构，过度收紧会把笔中枢
 * 切成一堆 3 笔小框，反而更难用。
 *
 * @param zd 中枢下沿
 * @param zg 中枢上沿
 * @param endPrice 延伸段终点价格
 */
export function chanIsSegmentPivotLeaving(zd: number, zg: number, endPrice: number): boolean {
  const width = zg - zd
  if (!(width > 0)) return true
  const margin = width * CHAN_PIVOT_LEAVE_MARGIN
  if (endPrice > zg) return (endPrice - zg) >= margin
  if (endPrice < zd) return (zd - endPrice) >= margin
  return false
}

function contains(aHigh: number, aLow: number, bHigh: number, bLow: number): boolean {
  return (aHigh >= bHigh && aLow <= bLow) || (aHigh <= bHigh && aLow >= bLow)
}

export function chanMergeInclusion(bars: ChanBar[]): ChanMBar[] {
  if (!bars.length) return []
  const b0 = bars[0]
  const merged: ChanMBar[] = [{ s: 0, e: 0, high: b0.high, low: b0.low, highRaw: 0, lowRaw: 0 }]
  let direction = 0
  for (let k = 1; k < bars.length; k++) {
    const b = bars[k]
    const prev = merged[merged.length - 1]
    if (contains(prev.high, prev.low, b.high, b.low)) {
      if (direction === 0) {
        if (b.high > prev.high && b.low > prev.low) direction = 1
        else if (b.high < prev.high && b.low < prev.low) direction = -1
        else direction = b.close >= bars[k - 1].close ? 1 : -1
      }
      if (direction > 0) {
        if (b.high >= prev.high) { prev.high = b.high; prev.highRaw = k }
        if (b.low >= prev.low) { prev.low = b.low; prev.lowRaw = k }
      } else {
        if (b.high <= prev.high) { prev.high = b.high; prev.highRaw = k }
        if (b.low <= prev.low) { prev.low = b.low; prev.lowRaw = k }
      }
      prev.e = k
    } else {
      if (b.high > prev.high) direction = 1
      else if (b.high < prev.high) direction = -1
      merged.push({ s: k, e: k, high: b.high, low: b.low, highRaw: k, lowRaw: k })
    }
  }
  return merged
}

export function chanFindFractals(merged: ChanMBar[]): ChanFractal[] {
  const out: ChanFractal[] = []
  for (let i = 1; i < merged.length - 1; i++) {
    const a = merged[i - 1]
    const m = merged[i]
    const c = merged[i + 1]
    if (m.high > a.high && m.high > c.high && m.low > a.low && m.low > c.low) {
      out.push({ kind: 'T', m: i, raw: m.highRaw, price: m.high, confirmed: true })
    } else if (m.low < a.low && m.low < c.low && m.high < a.high && m.high < c.high) {
      out.push({ kind: 'B', m: i, raw: m.lowRaw, price: m.low, confirmed: true })
    }
  }
  return out
}

export function chanBuildStrokeEndpoints(
  fractals: ChanFractal[],
  minGap: number = CHAN_MIN_STROKE_GAP,
): ChanFractal[] {
  const eps: ChanFractal[] = []
  for (const f of fractals) {
    if (!eps.length) { eps.push(f); continue }
    const last = eps[eps.length - 1]
    if (f.kind === last.kind) {
      if ((f.kind === 'T' && f.price >= last.price) || (f.kind === 'B' && f.price <= last.price)) {
        eps[eps.length - 1] = f
      }
      continue
    }
    if (f.m - last.m < minGap) continue
    if ((last.kind === 'B' && f.price > last.price) || (last.kind === 'T' && f.price < last.price)) {
      eps.push(f)
    }
  }
  return eps
}

export function chanStrokesFromEndpoints(eps: ChanFractal[]): ChanStroke[] {
  const strokes: ChanStroke[] = []
  for (let i = 0; i < eps.length - 1; i++) {
    const a = eps[i]
    const b = eps[i + 1]
    strokes.push({
      i,
      start: a,
      end: b,
      direction: a.kind === 'B' ? 1 : -1,
      high: Math.max(a.price, b.price),
      low: Math.min(a.price, b.price),
      area: 0,
      absArea: 0,
      volume: 0,
      bars: 0,
      pending: i === eps.length - 2,
    })
  }
  return strokes
}

function ema(values: number[], period: number): number[] {
  if (!values.length) return []
  const k = 2 / (period + 1)
  const out = [values[0]]
  for (let i = 1; i < values.length; i++) out.push(out[i - 1] + k * (values[i] - out[i - 1]))
  return out
}

export function chanMacd(bars: ChanBar[]): { dif: number[]; dea: number[]; hist: number[] } {
  const closes = bars.map(b => b.close)
  const e1 = ema(closes, CHAN_MACD_FAST)
  const e2 = ema(closes, CHAN_MACD_SLOW)
  const dif = e1.map((v, i) => v - e2[i])
  const dea = ema(dif, CHAN_MACD_SIGNAL)
  const hist = dif.map((v, i) => 2 * (v - dea[i]))
  return { dif, dea, hist }
}

export function chanAttachStrokeMetrics(strokes: ChanStroke[], bars: ChanBar[], hist: number[]): void {
  for (const s of strokes) {
    const a = Math.min(s.start.raw, s.end.raw)
    const b = Math.max(s.start.raw, s.end.raw)
    let area = 0
    let absArea = 0
    let volume = 0
    for (let i = a; i <= b; i++) {
      const h = hist[i] || 0
      if (s.direction > 0) { if (h > 0) area += h }
      else if (h < 0) area += -h
      absArea += Math.abs(h)
      volume += bars[i]?.volume || 0
    }
    s.area = area
    s.absArea = absArea
    s.volume = volume
    s.bars = b - a + 1
  }
}

export function chanBuildPivots(strokes: ChanStroke[], bars: ChanBar[]): ChanPivot[] {
  const pivots: ChanPivot[] = []
  const n = strokes.length
  let i = 0
  while (i + 2 < n) {
    const triple = strokes.slice(i, i + 3)
    const zg = Math.min(...triple.map(s => s.high))
    const zd = Math.max(...triple.map(s => s.low))
    if (!(zg > zd)) { i++; continue }
    let gg = Math.max(...triple.map(s => s.high))
    let dd = Math.min(...triple.map(s => s.low))
    const startStroke = i
    let endStroke = i + 2
    let j = i + 3
    while (j < n) {
      const s = strokes[j]
      // 笔中枢沿用经典口径：与中枢区间无重叠即离开；离开后回抽不回到中枢区间，中枢结束
      if (!(s.low <= zg && s.high >= zd)) break
      if (!(zd <= s.end.price && s.end.price <= zg)) {
        const next = strokes[j + 1]
        if (j + 1 >= n || !next || !(next.low <= zg && next.high >= zd)) break
      }
      endStroke = j
      gg = Math.max(gg, s.high)
      dd = Math.min(dd, s.low)
      j++
    }
    const leaving = j < n ? j : -1
    const st = strokes[startStroke].start.raw
    const en = strokes[endStroke].end.raw
    pivots.push({
      i: pivots.length,
      startStroke,
      endStroke,
      zg,
      zd,
      gg,
      dd,
      startIdx: st,
      endIdx: en,
      leavingStroke: leaving,
    })
    if (leaving < 0) break
    i = leaving
  }
  return pivots
}

export function chanFindSignals(
  strokes: ChanStroke[],
  pivots: ChanPivot[],
  bars: ChanBar[],
  eps: ChanFractal[],
): ChanSignal[] {
  void pivots
  void eps
  const signals: ChanSignal[] = []
  const n = strokes.length
  if (n < 3) return signals
  const isPending = (i: number) => i === n - 1

  const b1Strokes: Record<number, boolean> = {}
  const s1Strokes: Record<number, boolean> = {}

  for (let i = 2; i < n; i++) {
    const s = strokes[i]
    const ps = strokes[i - 2]
    if (s.direction !== ps.direction) continue
    const areaShrink = s.area < ps.area * CHAN_AREA_SHRINK_RATIO
    const volShrink = s.volume < ps.volume * CHAN_VOL_SHRINK_RATIO
    if (s.direction < 0) {
      const lowerLow = s.end.price < ps.end.price
      const lowerHigh = s.start.price < ps.start.price
      if (lowerLow && lowerHigh && areaShrink && volShrink) {
        signals.push({
          kind: 'B1', side: 'buy', level: 1, rawIdx: s.end.raw, price: s.low,
          strokeIdx: i, area: s.area, prevArea: ps.area, volume: s.volume, prevVolume: ps.volume,
          note: '下跌背驰：新低+高点下移，MACD面积与成交量同步收缩', pending: isPending(i),
        })
        b1Strokes[i] = true
      }
    } else {
      const higherHigh = s.end.price > ps.end.price
      const higherLow = s.start.price > ps.start.price
      if (higherHigh && higherLow && areaShrink && volShrink) {
        signals.push({
          kind: 'S1', side: 'sell', level: 1, rawIdx: s.end.raw, price: s.high,
          strokeIdx: i, area: s.area, prevArea: ps.area, volume: s.volume, prevVolume: ps.volume,
          note: '上涨背驰：新高+低点上移，MACD面积与成交量同步收缩', pending: isPending(i),
        })
        s1Strokes[i] = true
      }
    }
  }

  const kindAtStroke: Record<number, string> = {}
  for (const sg of signals) kindAtStroke[sg.strokeIdx] = sg.kind

  for (let i = 2; i < n; i++) {
    const s = strokes[i]
    const ps = strokes[i - 2]
    if (i in kindAtStroke) continue
    if (s.direction < 0 && (i - 2) in b1Strokes && s.end.price > ps.end.price) {
      signals.push({
        kind: 'B2', side: 'buy', level: 2, rawIdx: s.end.raw, price: s.low,
        strokeIdx: i, area: s.area, prevArea: ps.area, volume: s.volume, prevVolume: ps.volume,
        note: '一买后首次回抽不创新低', pending: isPending(i),
      })
      kindAtStroke[i] = 'B2'
    } else if (s.direction > 0 && (i - 2) in s1Strokes && s.end.price < ps.end.price) {
      signals.push({
        kind: 'S2', side: 'sell', level: 2, rawIdx: s.end.raw, price: s.high,
        strokeIdx: i, area: s.area, prevArea: ps.area, volume: s.volume, prevVolume: ps.volume,
        note: '一卖后首次反抽不创新高', pending: isPending(i),
      })
      kindAtStroke[i] = 'S2'
    }
  }

  for (let i = 2; i < n; i++) {
    const s = strokes[i]
    const ps = strokes[i - 2]
    if (s.direction !== ps.direction || i in kindAtStroke) continue
    if (s.direction < 0) {
      const prevTop = ps.start.price
      const curTop = s.start.price
      const curLow = s.end.price
      if (curTop > prevTop && curLow > prevTop) {
        signals.push({
          kind: 'B3', side: 'buy', level: 3, rawIdx: s.end.raw, price: s.low,
          strokeIdx: i, area: s.area, prevArea: ps.area, volume: s.volume, prevVolume: ps.volume,
          note: `突破前高 ${prevTop.toFixed(3)} 后回踩不破`, pending: isPending(i),
        })
        kindAtStroke[i] = 'B3'
      }
    } else {
      // 修正原 Python 引擎笔误：S3 的“前低”取前一同向笔起点 ps.start，而非 ps.end（终点是顶）。
      const prevBottom = ps.start.price
      const curBottom = s.start.price
      const curTop = s.end.price
      if (curBottom < prevBottom && curTop < prevBottom) {
        signals.push({
          kind: 'S3', side: 'sell', level: 3, rawIdx: s.end.raw, price: s.high,
          strokeIdx: i, area: s.area, prevArea: ps.area, volume: s.volume, prevVolume: ps.volume,
          note: `跌破前低 ${prevBottom.toFixed(3)} 后反抽不过`, pending: isPending(i),
        })
        kindAtStroke[i] = 'S3'
      }
    }
  }

  signals.sort((a, b) => a.rawIdx - b.rawIdx || a.strokeIdx - b.strokeIdx || a.kind.localeCompare(b.kind))
  return signals
}

export function chanDecomposeSameLevel(
  strokes: ChanStroke[],
  pivots: ChanPivot[],
  bars: ChanBar[],
): ChanSegment[] {
  void bars
  if (!pivots.length) {
    if (!strokes.length) return []
    const s0 = strokes[0]
    const s1 = strokes[strokes.length - 1]
    return [{
      kind: '盘整', startStroke: 0, endStroke: strokes.length - 1,
      startIdx: s0.start.raw, endIdx: s1.end.raw,
      zg: Math.max(...strokes.map(s => s.high)),
      zd: Math.min(...strokes.map(s => s.low)),
      pivotCount: 0,
    }]
  }

  const segments: ChanSegment[] = []
  let group: ChanPivot[] = [pivots[0]]
  const relation = (p1: ChanPivot, p2: ChanPivot): string => {
    if (p2.zg > p1.zg && p2.zd > p1.zd) return '上涨'
    if (p2.zg < p1.zg && p2.zd < p1.zd) return '下跌'
    return '盘整'
  }
  const flush = (ps: ChanPivot[]) => {
    const first = ps[0]
    const last = ps[ps.length - 1]
    let kind = '盘整'
    if (ps.length >= 2) {
      const rel = relation(ps[0], ps[1])
      const allSame = rel !== '盘整' && ps.every((p, k) => k === 0 || relation(ps[k - 1], p) === rel)
      kind = allSame ? rel : '盘整'
    }
    let ss = first.startStroke
    let es = last.endStroke
    if (last.leavingStroke >= 0) es = Math.max(es, last.leavingStroke)
    ss = Math.max(0, Math.min(ss, strokes.length - 1))
    es = Math.max(0, Math.min(es, strokes.length - 1))
    segments.push({
      kind,
      startStroke: ss,
      endStroke: es,
      startIdx: strokes[ss].start.raw,
      endIdx: strokes[es].end.raw,
      zg: Math.min(...ps.map(p => p.zg)),
      zd: Math.max(...ps.map(p => p.zd)),
      pivotCount: ps.length,
    })
  }

  for (const p of pivots.slice(1)) {
    const rel = relation(group[group.length - 1], p)
    if (group.length === 1) { group.push(p); continue }
    const curKind = relation(group[0], group[1])
    const same = curKind !== '盘整' && group.every((g, k) => k === 0 || relation(group[k - 1], g) === curKind)
    if ((same && rel === curKind) || (!same && curKind === '盘整' && rel === '盘整')) {
      group.push(p)
    } else {
      flush(group)
      group = [p]
    }
  }
  flush(group)
  return segments
}

interface ChanFeature {
  high: number
  low: number
  highRaw: number
  lowRaw: number
  highStroke: number
  lowStroke: number
  strokeIdx: number
}

function chanMakeFeature(stroke: ChanStroke, dir: number): ChanFeature {
  if (dir > 0) {
    // 上涨段：特征序列取向下笔，特征高点=该笔起点（顶），低点=该笔终点（底）
    return {
      high: stroke.start.price, low: stroke.end.price,
      highRaw: stroke.start.raw, lowRaw: stroke.end.raw,
      highStroke: stroke.i, lowStroke: stroke.i, strokeIdx: stroke.i,
    }
  }
  // 下跌段：特征序列取向上笔，特征高点=该笔终点（顶），低点=该笔起点（底）
  return {
    high: stroke.end.price, low: stroke.start.price,
    highRaw: stroke.end.raw, lowRaw: stroke.start.raw,
    highStroke: stroke.i, lowStroke: stroke.i, strokeIdx: stroke.i,
  }
}

function chanMergeFeatures(feats: ChanFeature[], dir: number): ChanFeature[] {
  const out: ChanFeature[] = []
  for (const f of feats) {
    if (!out.length) { out.push({ ...f }); continue }
    const prev = out[out.length - 1]
    const inc = (prev.high >= f.high && prev.low <= f.low) || (prev.high <= f.high && prev.low >= f.low)
    if (!inc) { out.push({ ...f }); continue }
    if (dir > 0) {
      // 上涨段特征序列方向向下：包含处理取低低
      if (f.high < prev.high) { prev.high = f.high; prev.highRaw = f.highRaw; prev.highStroke = f.highStroke }
      if (f.low < prev.low) { prev.low = f.low; prev.lowRaw = f.lowRaw; prev.lowStroke = f.lowStroke }
    } else {
      // 下跌段特征序列方向向上：包含处理取高高
      if (f.high > prev.high) { prev.high = f.high; prev.highRaw = f.highRaw; prev.highStroke = f.highStroke }
      if (f.low > prev.low) { prev.low = f.low; prev.lowRaw = f.lowRaw; prev.lowStroke = f.lowStroke }
    }
  }
  return out
}

function chanFeatureFractal(merged: ChanFeature[], idx: number, dir: number): ChanFeature | null {
  const a = merged[idx - 1]
  const m = merged[idx]
  const c = merged[idx + 1]
  if (!a || !m || !c) return null
  if (dir > 0) {
    if (m.high > a.high && m.high > c.high && m.low > a.low && m.low > c.low) return m
  } else {
    if (m.low < a.low && m.low < c.low && m.high < a.high && m.high < c.high) return m
  }
  return null
}

/**
 * 特征序列分型法划分严格线段。
 * 阶段 1 只产出 strictSegments，不参与 chanBuildPivots / chanFindSignals。
 */
export function chanBuildStrictSegments(strokes: ChanStroke[]): ChanStrictSegment[] {
  const segs: ChanStrictSegment[] = []
  const n = strokes.length
  if (n < 3) return segs
  let start = 0
  while (start < n - 2) {
    const dir: 1 | -1 = strokes[start].direction > 0 ? 1 : -1
    const feats: ChanFeature[] = []
    let endFeature: ChanFeature | null = null
    let endStroke = n - 1
    let endRaw = strokes[n - 1].end.raw
    let endPrice = strokes[n - 1].end.price
    let pending = true

    for (let k = start + 1; k < n; k++) {
      if (strokes[k].direction === dir) continue
      feats.push(chanMakeFeature(strokes[k], dir))
      if (feats.length < 3) continue
      const merged = chanMergeFeatures(feats, dir)
      for (let j = 1; j < merged.length - 1; j++) {
        const f = chanFeatureFractal(merged, j, dir)
        if (!f) continue
        const strokeIdx = dir > 0 ? f.highStroke : f.lowStroke
        if (strokeIdx < start + 2) continue
        endFeature = f
        endStroke = strokeIdx
        endRaw = dir > 0 ? f.highRaw : f.lowRaw
        endPrice = dir > 0 ? f.high : f.low
        pending = false
        break
      }
      if (endFeature) break
    }

    const s0 = strokes[start]
    segs.push({
      i: segs.length,
      direction: dir,
      startStroke: start,
      endStroke,
      startRaw: s0.start.raw,
      endRaw,
      startPrice: s0.start.price,
      endPrice,
      pending,
      featureKind: dir > 0 ? 'T' : 'B',
    })
    if (pending) break
    start = endStroke
  }
  return segs
}

/**
 * 用严格线段构建中枢：连续三线段重叠，延伸/离开笔规则与笔中枢一致。
 * 阶段 2 只产出 strictPivots，不参与 chanFindSignals。
 */
export function chanBuildStrictPivots(segments: ChanStrictSegment[]): ChanStrictPivot[] {
  const pivots: ChanStrictPivot[] = []
  const n = segments.length
  let i = 0
  while (i + 2 < n) {
    const triple = segments.slice(i, i + 3)
    const highs = triple.map(s => Math.max(s.startPrice, s.endPrice))
    const lows = triple.map(s => Math.min(s.startPrice, s.endPrice))
    const zg = Math.min(...highs)
    const zd = Math.max(...lows)
    if (!(zg > zd)) { i++; continue }
    let gg = Math.max(...highs)
    let dd = Math.min(...lows)
    const startSegment = i
    let endSegment = i + 2
    let j = i + 3
    while (j < n) {
      const s = segments[j]
      const sHigh = Math.max(s.startPrice, s.endPrice)
      const sLow = Math.min(s.startPrice, s.endPrice)
      // 延伸段判定：无重叠、或整段吞掉中枢（第三段离开）→ 中枢立即断开，其后另起中枢
      if (chanIsPivotLeaving(zd, zg, sLow, sHigh)) break
      // 有效离开：线段终点离开中枢区间半个区间宽度以上 → 不等回抽，中枢立即断开
      if (chanIsSegmentPivotLeaving(zd, zg, s.endPrice)) break
      if (!(zd <= s.endPrice && s.endPrice <= zg)) {
        const next = segments[j + 1]
        if (!next) break
        const nHigh = Math.max(next.startPrice, next.endPrice)
        const nLow = Math.min(next.startPrice, next.endPrice)
        if (!(nLow <= zg && nHigh >= zd)) break
      }
      endSegment = j
      gg = Math.max(gg, sHigh)
      dd = Math.min(dd, sLow)
      j++
    }
    const leaving = j < n ? j : -1
    const last = segments[endSegment]
    pivots.push({
      i: pivots.length,
      startSegment,
      endSegment,
      zg,
      zd,
      gg,
      dd,
      startIdx: segments[startSegment].startRaw,
      endIdx: last.endRaw,
      leavingSegment: leaving,
      pending: !!last.pending,
    })
    if (leaving < 0) break
    i = leaving
  }
  return pivots
}

/** 由 OHLCV 构造缠论 K 线数组（chanAnalyze 与 chanSignalsOnly 共用） */
function chanBuildBars(input: ChanInput): ChanBar[] {
  const n = Math.min(
    input.opens?.length || 0,
    input.highs?.length || 0,
    input.lows?.length || 0,
    input.closes?.length || 0,
  )
  const volumes = input.vols || input.volumes || []
  const bars: ChanBar[] = []
  for (let i = 0; i < n; i++) {
    bars.push({
      idx: i,
      open: Number(input.opens[i]) || 0,
      high: Number(input.highs[i]) || 0,
      low: Number(input.lows[i]) || 0,
      close: Number(input.closes[i]) || 0,
      volume: Number(volumes[i]) || 0,
    })
  }
  return bars
}

/**
 * 只计算买卖点：跳过中枢、同级别分解与线段（chanFindSignals 本就不依赖中枢），
 * 供信号监控等高频扫描场景使用；与 chanAnalyze().signals 及全市场扫描 Go 版完全同口径。
 */
export function chanSignalsOnly(input: ChanInput): ChanSignal[] {
  const bars = chanBuildBars(input)
  if (!bars.length) return []
  const merged = chanMergeInclusion(bars)
  const fractals = chanFindFractals(merged)
  const eps = chanBuildStrokeEndpoints(fractals)
  const strokes = chanStrokesFromEndpoints(eps)
  const { hist } = chanMacd(bars)
  chanAttachStrokeMetrics(strokes, bars, hist)
  return chanFindSignals(strokes, [], bars, eps)
}

export function chanAnalyze(input: ChanInput): ChanAnalysis {
  const bars = chanBuildBars(input)
  if (!bars.length) {
    return { bars: [], merged: [], fractals: [], strokes: [], pivots: [], signals: [], segments: [], strictSegments: [], strictPivots: [], dif: [], dea: [], hist: [] }
  }
  const merged = chanMergeInclusion(bars)
  const fractals = chanFindFractals(merged)
  const eps = chanBuildStrokeEndpoints(fractals)
  const strokes = chanStrokesFromEndpoints(eps)
  const { dif, dea, hist } = chanMacd(bars)
  chanAttachStrokeMetrics(strokes, bars, hist)
  const pivots = chanBuildPivots(strokes, bars)
  const signals = chanFindSignals(strokes, pivots, bars, eps)
  const segments = chanDecomposeSameLevel(strokes, pivots, bars)
  const strictSegments = chanBuildStrictSegments(strokes)
  const strictPivots = chanBuildStrictPivots(strictSegments)
  return { bars, merged, fractals, strokes, pivots, signals, segments, strictSegments, strictPivots, dif, dea, hist }
}

export function chanSummary(ana: ChanAnalysis): Record<string, number> {
  return {
    bars: ana.bars.length,
    merged: ana.merged.length,
    fractals: ana.fractals.length,
    strokes: ana.strokes.length,
    pivots: ana.pivots.length,
    signals: ana.signals.length,
    segments: ana.segments.length,
    strictSegments: ana.strictSegments.length,
    strictPivots: ana.strictPivots.length,
  }
}
