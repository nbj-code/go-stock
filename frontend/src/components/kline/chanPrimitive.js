/**
 * K 线图「缠论结构」Primitive —— lightweight-charts v5 自定义叠加层
 *
 * 绘制内容（由 chan.ts 计算，primitive 只负责视图）：
 * - 笔：紫色连线，最后一笔虚线表示 pending（仍可能延伸）
 * - 中枢：[ZD, ZG] 青色半透明矩形 + 起止日期区间
 * - 买卖点：B1/B2/B3 红色上箭头、S1/S2/S3 绿色下箭头，pending 信号虚线描边
 *
 * 与 buySellPrimitive / temaTurnPrimitive 一样，数据通过 getter 注入，
 * 不持有 K 线数据副本；切换周期或轮询新 K 线时由外部 requestRedraw 触发重绘。
 */
import { CLR_RISE, CLR_FALL } from './constants'

const FONT_FAMILY = '-apple-system, "Segoe UI", "Microsoft YaHei", sans-serif'
const FONT_SIZE = 10
const STROKE_COLOR = '#5f3dc4'
const PIVOT_COLOR = '#0b7285'
const PIVOT_FILL = 'rgba(11,114,133,.10)'
const HALF_W = 5
const HEIGHT = 9
const GAP = 12

function hexToRgba(hex, alpha) {
  let h = String(hex || '').replace('#', '')
  if (h.length === 3) h = h.split('').map(c => c + c).join('')
  const r = parseInt(h.slice(0, 2), 16) || 0
  const g = parseInt(h.slice(2, 4), 16) || 0
  const b = parseInt(h.slice(4, 6), 16) || 0
  return `rgba(${r},${g},${b},${alpha})`
}

class ChanRenderer {
  constructor() {
    this._strokes = []
    this._pivots = []
    this._signals = []
  }

  setData(data) {
    this._strokes = data?.strokes || []
    this._pivots = data?.pivots || []
    this._signals = data?.signals || []
  }

  draw(target) {
    const strokes = this._strokes
    const pivots = this._pivots
    const signals = this._signals
    if (!strokes.length && !pivots.length && !signals.length) return

    target.useBitmapCoordinateSpace(scope => {
      const ctx = scope.context
      const hpr = scope.horizontalPixelRatio
      const vpr = scope.verticalPixelRatio

      // 中枢框（先画，位于笔与信号下层）
      for (const p of pivots) {
        const x1 = p.x1 * hpr
        const x2 = p.x2 * hpr
        const y1 = p.y1 * vpr
        const y2 = p.y2 * vpr
        const w = Math.abs(x2 - x1)
        const h = Math.abs(y2 - y1)
        if (w < 1 || h < 1) continue
        ctx.fillStyle = PIVOT_FILL
        ctx.fillRect(x1, y1, w, h)
        ctx.strokeStyle = hexToRgba(PIVOT_COLOR, 0.85)
        ctx.lineWidth = 1.1 * vpr
        ctx.setLineDash([4 * hpr, 3 * hpr])
        ctx.strokeRect(x1, y1, w, h)
        ctx.setLineDash([])
      }

      // 笔
      for (const s of strokes) {
        const x1 = s.x1 * hpr
        const y1 = s.y1 * vpr
        const x2 = s.x2 * hpr
        const y2 = s.y2 * vpr
        ctx.lineJoin = 'round'
        ctx.lineCap = 'round'
        if (s.pending) ctx.setLineDash([5 * hpr, 4 * hpr])
        ctx.strokeStyle = hexToRgba(STROKE_COLOR, 0.95)
        ctx.lineWidth = 2 * vpr
        ctx.beginPath()
        ctx.moveTo(x1, y1)
        ctx.lineTo(x2, y2)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.fillStyle = '#fff'
        ctx.strokeStyle = hexToRgba(STROKE_COLOR, 1)
        ctx.lineWidth = 1.4 * vpr
        for (const [x, y] of [[x1, y1], [x2, y2]]) {
          ctx.beginPath()
          ctx.arc(x, y, 3 * vpr, 0, Math.PI * 2)
          ctx.fill()
          ctx.stroke()
        }
      }

      // 买卖点
      for (const m of signals) {
        const color = m.buy ? CLR_RISE : CLR_FALL
        const x = m.x * hpr
        const y = m.y * vpr
        const halfW = HALF_W * hpr
        const hgt = HEIGHT * vpr
        const gap = GAP * vpr
        const apex = m.buy ? y + gap : y - gap
        const base = m.buy ? apex + hgt : apex - hgt
        ctx.beginPath()
        ctx.moveTo(x, apex)
        ctx.lineTo(x - halfW, base)
        ctx.lineTo(x + halfW, base)
        ctx.closePath()
        ctx.fillStyle = hexToRgba(color, m.pending ? 0.45 : 0.9)
        ctx.fill()
        if (m.pending) {
          ctx.setLineDash([2 * hpr, 2 * hpr])
          ctx.strokeStyle = hexToRgba(color, 1)
          ctx.lineWidth = 1.2 * vpr
          ctx.stroke()
          ctx.setLineDash([])
        }
        ctx.font = `${FONT_SIZE * vpr}px ${FONT_FAMILY}`
        ctx.fillStyle = hexToRgba(color, 0.95)
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(m.label, x, m.buy ? base + 8 * vpr : base - 8 * vpr)
      }
    })
  }
}

class ChanPaneView {
  constructor(primitive) {
    this._primitive = primitive
    this._renderer = new ChanRenderer()
  }

  update() {
    const prim = this._primitive
    const series = prim._series
    const chart = prim._chart
    const data = prim._getData ? prim._getData() : null
    const bars = prim._getBars ? prim._getBars() : null
    if (!series || !chart || !data || !bars || !bars.times) {
      this._renderer.setData({ strokes: [], pivots: [], signals: [] })
      return
    }
    const ts = chart.timeScale()
    if (!ts) {
      this._renderer.setData({ strokes: [], pivots: [], signals: [] })
      return
    }

    const strokes = []
    for (const s of data.strokes || []) {
      const t1 = bars.times[s.start?.raw]
      const t2 = bars.times[s.end?.raw]
      if (t1 == null || t2 == null) continue
      const x1 = ts.timeToCoordinate(t1)
      const x2 = ts.timeToCoordinate(t2)
      const y1 = series.priceToCoordinate(s.start.price)
      const y2 = series.priceToCoordinate(s.end.price)
      if (x1 == null || x2 == null || y1 == null || y2 == null) continue
      strokes.push({ x1, y1, x2, y2, pending: !!s.pending })
    }

    const pivots = []
    for (const p of data.pivots || []) {
      const t1 = bars.times[p.startIdx]
      const t2 = bars.times[p.endIdx]
      if (t1 == null || t2 == null) continue
      const x1 = ts.timeToCoordinate(t1)
      const x2 = ts.timeToCoordinate(t2)
      const y1 = series.priceToCoordinate(p.zg)
      const y2 = series.priceToCoordinate(p.zd)
      if (x1 == null || x2 == null || y1 == null || y2 == null) continue
      pivots.push({ x1, x2, y1, y2 })
    }

    const signals = []
    for (const sg of data.signals || []) {
      const t = bars.times[sg.rawIdx]
      if (t == null) continue
      const x = ts.timeToCoordinate(t)
      const y = series.priceToCoordinate(sg.price)
      if (x == null || y == null) continue
      signals.push({ x, y, buy: sg.side === 'buy', label: sg.kind, pending: !!sg.pending })
    }

    this._renderer.setData({ strokes, pivots, signals })
  }

  renderer() {
    return this._renderer
  }

  zOrder() {
    return 'top'
  }
}

class ChanPrimitive {
  /**
   * @param {() => {times:Array, highs:number[], lows:number[], closes:number[]}|null} getBars
   * @param {() => {strokes:Array, pivots:Array, signals:Array}|null} getData
   */
  constructor(getBars, getData) {
    this._chart = null
    this._series = null
    this._requestUpdate = null
    this._getBars = getBars
    this._getData = getData
    this._paneView = new ChanPaneView(this)
  }

  attached(param) {
    this._chart = param.chart
    this._series = param.series
    this._requestUpdate = param.requestUpdate
  }

  detached() {
    this._chart = null
    this._series = null
    this._requestUpdate = null
  }

  updateAllViews() {
    this._paneView.update()
  }

  paneViews() {
    return [this._paneView]
  }

  requestRedraw() {
    if (this._requestUpdate) {
      try { this._requestUpdate() } catch (e) { /* ignore */ }
    }
  }
}

export function createChanPrimitive(series, getBars, getData) {
  const prim = new ChanPrimitive(getBars, getData)
  series.attachPrimitive(prim)
  return prim
}

export { ChanPrimitive }
