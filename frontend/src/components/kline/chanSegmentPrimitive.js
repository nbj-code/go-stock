/**
 * K 线图「缠论严格线段」Primitive —— lightweight-charts v5 自定义叠加层
 *
 * 阶段 1：只绘制 chan.ts 的 strictSegments，不参与中枢/买卖点计算。
 * - 琥珀色粗线 = 线段，紫色细线仍是笔
 * - 端点大圆点 = 线段起止（相邻线段共用端点）
 * - 虚线 = 最后一个尚未确认的线段
 * - 数据由 getter 注入，与 chanPrimitive 共用同一份分析缓存
 */
const SEGMENT_COLOR = '#e8590c'

class ChanSegmentRenderer {
  constructor() {
    this._segments = []
  }

  setData(segments) {
    this._segments = segments || []
  }

  draw(target) {
    if (!this._segments.length) return
    target.useBitmapCoordinateSpace(scope => {
      const ctx = scope.context
      const hpr = scope.horizontalPixelRatio
      const vpr = scope.verticalPixelRatio

      for (const s of this._segments) {
        const x1 = s.x1 * hpr
        const y1 = s.y1 * vpr
        const x2 = s.x2 * hpr
        const y2 = s.y2 * vpr
        ctx.lineJoin = 'round'
        ctx.lineCap = 'round'
        if (s.pending) ctx.setLineDash([7 * hpr, 5 * hpr])
        ctx.strokeStyle = s.pending ? 'rgba(232,89,12,.65)' : 'rgba(232,89,12,.95)'
        ctx.lineWidth = 3.2 * vpr
        ctx.beginPath()
        ctx.moveTo(x1, y1)
        ctx.lineTo(x2, y2)
        ctx.stroke()
        ctx.setLineDash([])

        ctx.fillStyle = '#fff'
        ctx.strokeStyle = SEGMENT_COLOR
        ctx.lineWidth = 2 * vpr
        for (const [x, y] of [[x1, y1], [x2, y2]]) {
          ctx.beginPath()
          ctx.arc(x, y, 4.5 * vpr, 0, Math.PI * 2)
          ctx.fill()
          ctx.stroke()
        }
      }
    })
  }
}

class ChanSegmentPaneView {
  constructor(primitive) {
    this._primitive = primitive
    this._renderer = new ChanSegmentRenderer()
  }

  update() {
    const prim = this._primitive
    const series = prim._series
    const chart = prim._chart
    const data = prim._getData ? prim._getData() : null
    const bars = prim._getBars ? prim._getBars() : null
    if (!series || !chart || !data || !bars || !bars.times) {
      this._renderer.setData([])
      return
    }
    const ts = chart.timeScale()
    if (!ts) {
      this._renderer.setData([])
      return
    }

    const segments = []
    for (const s of data.strictSegments || []) {
      const t1 = bars.times[s.startRaw]
      const t2 = bars.times[s.endRaw]
      if (t1 == null || t2 == null) continue
      const x1 = ts.timeToCoordinate(t1)
      const x2 = ts.timeToCoordinate(t2)
      const y1 = series.priceToCoordinate(s.startPrice)
      const y2 = series.priceToCoordinate(s.endPrice)
      if (x1 == null || x2 == null || y1 == null || y2 == null) continue
      segments.push({ x1, y1, x2, y2, pending: !!s.pending })
    }
    this._renderer.setData(segments)
  }

  renderer() {
    return this._renderer
  }

  zOrder() {
    return 'top'
  }
}

class ChanSegmentPrimitive {
  constructor(getBars, getData) {
    this._chart = null
    this._series = null
    this._requestUpdate = null
    this._getBars = getBars
    this._getData = getData
    this._paneView = new ChanSegmentPaneView(this)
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

export function createChanSegmentPrimitive(series, getBars, getData) {
  const prim = new ChanSegmentPrimitive(getBars, getData)
  series.attachPrimitive(prim)
  return prim
}

export { ChanSegmentPrimitive }
