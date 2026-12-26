/**
 * K 线图「缠论线段中枢」Primitive —— lightweight-charts v5 自定义叠加层
 *
 * 阶段 2：只绘制 chan.ts 的 strictPivots，不参与买卖点。
 * 与笔中枢区分：笔中枢青色，线段中枢紫色；虚线框=中枢延伸到 pending 线段。
 */
const PIVOT_COLOR = '#7048e8'
const PIVOT_FILL = 'rgba(112,72,232,.11)'
const FONT_FAMILY = '-apple-system, "Segoe UI", "Microsoft YaHei", sans-serif'

class ChanSegPivotRenderer {
  constructor() {
    this._pivots = []
  }

  setData(pivots) {
    this._pivots = pivots || []
  }

  draw(target) {
    if (!this._pivots.length) return
    target.useBitmapCoordinateSpace(scope => {
      const ctx = scope.context
      const hpr = scope.horizontalPixelRatio
      const vpr = scope.verticalPixelRatio

      for (const p of this._pivots) {
        const x1 = p.x1 * hpr
        const x2 = p.x2 * hpr
        const y1 = p.y1 * vpr
        const y2 = p.y2 * vpr
        const w = Math.abs(x2 - x1)
        const h = Math.abs(y2 - y1)
        if (w < 1 || h < 1) continue
        ctx.fillStyle = PIVOT_FILL
        ctx.fillRect(x1, y1, w, h)
        ctx.strokeStyle = PIVOT_COLOR
        ctx.lineWidth = 1.4 * vpr
        ctx.setLineDash(p.pending ? [6 * hpr, 4 * hpr] : [4 * hpr, 3 * hpr])
        ctx.strokeRect(x1, y1, w, h)
        ctx.setLineDash([])
        if (w > 70) {
          ctx.fillStyle = PIVOT_COLOR
          ctx.font = `600 ${10 * vpr}px ${FONT_FAMILY}`
          ctx.textAlign = 'left'
          ctx.textBaseline = 'bottom'
          ctx.fillText('线段中枢' + (p.i + 1), x1 + 5 * hpr, y1 - 3 * vpr)
        }
      }
    })
  }
}

class ChanSegPivotPaneView {
  constructor(primitive) {
    this._primitive = primitive
    this._renderer = new ChanSegPivotRenderer()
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

    const pivots = []
    for (const p of data.strictPivots || []) {
      const t1 = bars.times[p.startIdx]
      const t2 = bars.times[p.endIdx]
      if (t1 == null || t2 == null) continue
      const x1 = ts.timeToCoordinate(t1)
      const x2 = ts.timeToCoordinate(t2)
      const y1 = series.priceToCoordinate(p.zg)
      const y2 = series.priceToCoordinate(p.zd)
      if (x1 == null || x2 == null || y1 == null || y2 == null) continue
      pivots.push({ x1, x2, y1, y2, i: p.i, pending: !!p.pending })
    }
    this._renderer.setData(pivots)
  }

  renderer() {
    return this._renderer
  }

  zOrder() {
    return 'top'
  }
}

class ChanSegPivotPrimitive {
  constructor(getBars, getData) {
    this._chart = null
    this._series = null
    this._requestUpdate = null
    this._getBars = getBars
    this._getData = getData
    this._paneView = new ChanSegPivotPaneView(this)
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

export function createChanSegPivotPrimitive(series, getBars, getData) {
  const prim = new ChanSegPivotPrimitive(getBars, getData)
  series.attachPrimitive(prim)
  return prim
}

export { ChanSegPivotPrimitive }
