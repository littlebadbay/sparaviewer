/**
 * 通用 Canvas 图表引擎（零依赖）
 * 特性：多曲线、对数/线性 X 轴、悬停十字线+读数、拖拽框选缩放、图例、PNG 导出
 *
 * 用法：
 *   const chart = new ChartEngine(canvas);
 *   chart.setData({ x: Float64Array, series: [{name, color, y: Float64Array, visible}] });
 *   chart.setMetricLabel('幅度 (dB)');
 *   chart.setXLog(true);
 *   chart.render();
 */
(function (global) {
  'use strict';

  const DPR = () => (global.devicePixelRatio || 1);

  // 色板（深色主题下高对比）
  const PALETTE = [
    '#4da3ff', '#22c58b', '#ffb648', '#ff6b9d', '#a78bfa',
    '#4dd0e1', '#ff8a65', '#9ccc65', '#f06292', '#81d4fa',
    '#d4e157', '#ba68c8', '#ffd54f', '#4db6ac', '#ef5350'
  ];

  // 简单格式化：千分位 / 科学计数
  function fmtNum(v, digits) {
    digits = digits == null ? 3 : digits;
    if (!isFinite(v)) return '∞';
    const abs = Math.abs(v);
    if (abs !== 0 && (abs >= 1e6 || abs < 1e-4)) {
      return v.toExponential(2);
    }
    return String(Number(v.toFixed(digits)));
  }

  function fmtFreq(Hz) {
    if (Hz >= 1e9) return (Hz / 1e9).toFixed(3) + ' GHz';
    if (Hz >= 1e6) return (Hz / 1e6).toFixed(3) + ' MHz';
    if (Hz >= 1e3) return (Hz / 1e3).toFixed(3) + ' kHz';
    return Hz.toFixed(1) + ' Hz';
  }

  class ChartEngine {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.data = null;        // { x, series[] }
      this.metricLabel = '幅度 (dB)';
      this.xLog = false;
      this.yLog = false;
      this.legendVisible = true;
      this.markers = [];      // 垂直标记线 [{x: Hz, color?, label?}]

      // 视口（数据坐标）
      this.xMin = null; this.xMax = null; // null = 自动
      this.yMin = null; this.yMax = null;

      this.hover = null;       // 悬停点 {x, y, px, py}
      this.drag = null;        // 拖拽 {x0,y0,x1,y1}（像素）
      this.dragging = false;

      this._bindEvents();
      this._resize();
    }

    /* ---------- 事件 ---------- */
    _bindEvents() {
      const c = this.canvas;
      this._onMove = (e) => this._handleMove(e);
      this._onDown = (e) => this._handleDown(e);
      this._onUp = (e) => this._handleUp(e);
      this._onLeave = () => { this.hover = null; if (!this.dragging) this.render(); };

      c.addEventListener('mousemove', this._onMove);
      c.addEventListener('mousedown', this._onDown);
      c.addEventListener('mouseup', this._onUp);
      c.addEventListener('mouseleave', this._onLeave);

      // 触摸
      c.addEventListener('touchstart', (e) => this._touchStart(e), { passive: false });
      c.addEventListener('touchmove', (e) => this._touchMove(e), { passive: false });
      c.addEventListener('touchend', (e) => this._touchEnd(e), { passive: false });
    }

    _pos(e) {
      const r = this.canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    _handleMove(e) {
      if (this.dragging) {
        this.drag.x1 = this._pos(e).x;
        this.drag.y1 = this._pos(e).y;
        this.render();
        return;
      }
      this._updateHover(this._pos(e));
    }

    _handleDown(e) {
      if (e.button !== 0) return;
      const p = this._pos(e);
      this.drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
      this.dragging = true;
      this.canvas.style.cursor = 'grabbing';
      e.preventDefault();
    }

    _handleUp(e) {
      if (!this.dragging) return;
      const p = this._pos(e);
      this.drag.x1 = p.x; this.drag.y1 = p.y;
      this.dragging = false;
      this.canvas.style.cursor = 'crosshair';
      this._applyZoom();
      this.drag = null;
      this.render();
    }

    _touchStart(e) {
      if (e.touches.length !== 1) return;
      const p = this._pos(e.touches[0]);
      this.drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
      this.dragging = true;
      e.preventDefault();
    }
    _touchMove(e) {
      if (!this.dragging || e.touches.length !== 1) return;
      const p = this._pos(e.touches[0]);
      this.drag.x1 = p.x; this.drag.y1 = p.y;
      this.render();
      e.preventDefault();
    }
    _touchEnd() {
      if (!this.dragging) return;
      this.dragging = false;
      this._applyZoom();
      this.drag = null;
      this.render();
    }

    /* ---------- 数据 ---------- */
    setData(data) {
      this.data = data;
      // 为系列分配颜色
      if (data && data.series) {
        data.series.forEach((s, i) => {
          if (!s.color) s.color = PALETTE[i % PALETTE.length];
        });
      }
      if (!this.xMin && data && data.x && data.x.length) {
        this.xMin = data.x[0]; this.xMax = data.x[data.x.length - 1];
      }
      return this;
    }

    setMetricLabel(l) { this.metricLabel = l; return this; }
    setXLog(v) { this.xLog = !!v; return this; }
    setYLog(v) { this.yLog = !!v; return this; }
    setLegendVisible(v) { this.legendVisible = !!v; return this; }

    /** 设置垂直标记线 [{x: Hz, color?, label?}]，null/[] 清除 */
    setMarkers(markers) {
      this.markers = Array.isArray(markers) ? markers.filter(m => m && isFinite(m.x)) : [];
      return this;
    }

    resetZoom() {
      if (!this.data) return;
      const xs = this.data.x;
      this.xMin = xs[0]; this.xMax = xs[xs.length - 1];
      this.yMin = null; this.yMax = null;
      this.render();
    }

    /* ---------- 坐标变换 ---------- */
    _autoBounds() {
      const d = this.data;
      let xmin = this.xMin != null ? this.xMin : d.x[0];
      let xmax = this.xMax != null ? this.xMax : d.x[d.x.length - 1];
      if (this.xLog && xmin <= 0) xmin = d.x[0] > 0 ? d.x[0] : 1e-9;

      let ymin = this.yMin, ymax = this.yMax;
      if (ymin == null || ymax == null) {
        ymin = Infinity; ymax = -Infinity;
        for (const s of d.series) {
          if (!s.visible) continue;
          for (const v of s.y) {
            if (!isFinite(v)) continue;
            if (v < ymin) ymin = v;
            if (v > ymax) ymax = v;
          }
        }
        if (!isFinite(ymin)) { ymin = -1; ymax = 1; }
        const pad = (ymax - ymin) * 0.06 || Math.max(Math.abs(ymax) * 0.06, 0.1);
        if (this.yMin == null) ymin -= pad;
        if (this.yMax == null) ymax += pad;
      }
      return { xmin, xmax, ymin, ymax };
    }

    _xToPx(x, b, plot) {
      if (this.xLog) {
        const l = (v) => Math.log10(v);
        return plot.x + (l(x) - l(b.xmin)) / (l(b.xmax) - l(b.xmin)) * plot.w;
      }
      return plot.x + (x - b.xmin) / (b.xmax - b.xmin) * plot.w;
    }

    _yToPx(y, b, plot) {
      if (this.yLog) {
        const l = (v) => Math.log10(Math.max(v, 1e-12));
        return plot.y + plot.h - (l(y) - l(b.ymin)) / (l(b.ymax) - l(b.ymin)) * plot.h;
      }
      return plot.y + plot.h - (y - b.ymin) / (b.ymax - b.ymin) * plot.h;
    }

    _pxToX(px, b, plot) {
      if (this.xLog) {
        const l = (v) => Math.log10(v);
        return Math.pow(10, l(b.xmin) + (px - plot.x) / plot.w * (l(b.xmax) - l(b.xmin)));
      }
      return b.xmin + (px - plot.x) / plot.w * (b.xmax - b.xmin);
    }

    _pxToY(py, b, plot) {
      if (this.yLog) {
        const l = (v) => Math.log10(Math.max(v, 1e-12));
        return Math.pow(10, l(b.ymin) + (plot.y + plot.h - py) / plot.h * (l(b.ymax) - l(b.ymin)));
      }
      return b.ymin + (plot.y + plot.h - py) / plot.h * (b.ymax - b.ymin);
    }

    /* ---------- 渲染 ---------- */
    render() {
      const c = this.canvas;
      const ctx = this.ctx;
      if (!c.width || !c.height) return;
      ctx.setTransform(DPR(), 0, 0, DPR(), 0, 0);
      const W = c.width / DPR(), H = c.height / DPR();

      // 背景
      ctx.fillStyle = '#161d26';
      ctx.fillRect(0, 0, W, H);

      if (!this.data || !this.data.series.length) {
        ctx.fillStyle = '#8b99ab';
        ctx.font = '14px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('暂无数据', W / 2, H / 2);
        return;
      }

      const b = this._autoBounds();
      const plot = this._plotRect(W, H);

      this._drawGrid(ctx, b, plot);
      this._drawMarkers(ctx, b, plot);
      this._drawSeries(ctx, b, plot);

      if (this.drag) this._drawDragRect(ctx, plot);
      if (this.hover && !this.dragging) this._drawHover(ctx, b, plot);

      this._drawLegend(ctx, plot, W);
    }

    _plotRect(W, H) {
      const legendH = this.legendVisible && this.data.series.length > 0 ? 26 : 6;
      const margin = { l: 74, r: 18, t: 12, b: 46 };
      const x = margin.l, y = margin.t;
      const w = W - margin.l - margin.r;
      const h = H - margin.t - margin.b - legendH;
      return { x, y, w, h };
    }

    _niceStep(range, targetTicks) {
      const rough = range / targetTicks;
      const mag = Math.pow(10, Math.floor(Math.log10(rough)));
      const norm = rough / mag;
      let step;
      if (norm < 1.5) step = 1;
      else if (norm < 3) step = 2;
      else if (norm < 7) step = 5;
      else step = 10;
      return step * mag;
    }

    _drawGrid(ctx, b, plot) {
      const { x, y, w, h } = plot;
      ctx.lineWidth = 1;

      // X 轴刻度
      let xTicks = [];
      if (this.xLog) {
        const l0 = Math.ceil(Math.log10(b.xmin));
        const l1 = Math.floor(Math.log10(b.xmax));
        for (let e = l0; e <= l1; e++) {
          const base = Math.pow(10, e);
          for (const m of [1, 2, 5]) {
            const v = m * base;
            if (v >= b.xmin && v <= b.xmax) xTicks.push(v);
          }
        }
      } else {
        const step = this._niceStep(b.xmax - b.xmin, 8);
        for (let v = Math.ceil(b.xmin / step) * step; v <= b.xmax + step * 0.5; v += step) {
          xTicks.push(v);
        }
      }

      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.font = '11px ui-monospace, Consolas, monospace';
      for (const v of xTicks) {
        const px = this._xToPx(v, b, plot);
        if (px < x - 1 || px > x + w + 1) continue;
        ctx.strokeStyle = '#232e3d';
        ctx.beginPath();
        ctx.moveTo(px, y);
        ctx.lineTo(px, y + h);
        ctx.stroke();
        ctx.fillStyle = '#7c8ba0';
        ctx.fillText(fmtFreq(v), px, y + h + 7);
      }

      // Y 轴刻度
      let yTicks = [];
      if (this.yLog) {
        const l0 = Math.ceil(Math.log10(Math.max(b.ymin, 1e-12)));
        const l1 = Math.floor(Math.log10(b.ymax));
        for (let e = l0; e <= l1; e++) {
          const base = Math.pow(10, e);
          for (const m of [1, 2, 5]) {
            const v = m * base;
            if (v >= b.ymin && v <= b.ymax) yTicks.push(v);
          }
        }
      } else {
        const step = this._niceStep(b.ymax - b.ymin, 6);
        for (let v = Math.ceil(b.ymin / step) * step; v <= b.ymax + step * 0.5; v += step) {
          yTicks.push(v);
        }
      }
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (const v of yTicks) {
        const py = this._yToPx(v, b, plot);
        if (py < y - 1 || py > y + h + 1) continue;
        ctx.strokeStyle = '#232e3d';
        ctx.beginPath();
        ctx.moveTo(x, py);
        ctx.lineTo(x + w, py);
        ctx.stroke();
        ctx.fillStyle = '#7c8ba0';
        ctx.fillText(fmtNum(v, 2), x - 6, py);
      }

      // 轴线
      ctx.strokeStyle = '#7c8ba0';
      ctx.beginPath();
      ctx.moveTo(x, y); ctx.lineTo(x, y + h);
      ctx.moveTo(x, y + h); ctx.lineTo(x + w, y + h);
      ctx.stroke();

      // Y 轴标题（旋转）
      ctx.save();
      ctx.translate(12, y + h / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = '#8b99ab';
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(this.metricLabel, 0, 0);
      ctx.restore();
    }

    /** 绘制垂直标记线 */
    _drawMarkers(ctx, b, plot) {
      if (!this.markers.length) return;
      const { x, y, w, h } = plot;
      for (const m of this.markers) {
        if (m.x < b.xmin || m.x > b.xmax) continue;
        const px = this._xToPx(m.x, b, plot);
        ctx.strokeStyle = m.color || '#ff5c5c';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(px, y);
        ctx.lineTo(px, y + h);
        ctx.stroke();
        ctx.setLineDash([]);
        if (m.label) {
          ctx.font = '10px ui-monospace, Consolas, monospace';
          ctx.fillStyle = m.color || '#ff5c5c';
          ctx.textAlign = 'left';
          ctx.fillText(m.label, px + 4, y + 10);
        }
      }
    }

    _drawSeries(ctx, b, plot) {
      const { x, y, w, h } = plot;
      for (const s of this.data.series) {
        if (!s.visible || !s.y) continue;
        ctx.strokeStyle = s.color;
        ctx.lineWidth = s.width || 1.6;
        ctx.beginPath();
        let pen = false;
        const N = this.data.x.length;
        for (let i = 0; i < N; i++) {
          const xv = this.data.x[i];
          if (xv < b.xmin || xv > b.xmax) { pen = false; continue; }
          const yv = s.y[i];
          if (!isFinite(yv)) { pen = false; continue; }
          const px = this._xToPx(xv, b, plot);
          const py = this._yToPx(yv, b, plot);
          if (py < y - 40 || py > y + h + 40) { pen = false; continue; }
          if (!pen) { ctx.moveTo(px, py); pen = true; }
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }

    _drawLegend(ctx, plot, W) {
      if (!this.legendVisible) return;
      const series = this.data.series.filter(s => s.visible);
      if (!series.length) return;
      let ly = plot.y + plot.h + 32;
      let lx = plot.x + 6;
      ctx.font = '11px sans-serif';
      for (const s of series) {
        const label = s.name;
        const tw = ctx.measureText(label).width;
        const sw = 14 + tw + 14;
        if (lx + sw > W - 10) { lx = plot.x + 6; ly += 16; }
        ctx.fillStyle = s.color;
        ctx.fillRect(lx, ly - 8, 12, 2.5);
        ctx.fillStyle = '#dce3ec';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, lx + 16, ly);
        lx += sw;
      }
    }

    _drawDragRect(ctx, plot) {
      const { x, y, w, h } = plot;
      const d = this.drag;
      const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1);
      const y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
      // 限制在绘图区
      const cx0 = Math.max(x0, x), cx1 = Math.min(x1, x + w);
      const cy0 = Math.max(y0, y), cy1 = Math.min(y1, y + h);
      ctx.fillStyle = 'rgba(77,163,255,0.12)';
      ctx.strokeStyle = 'rgba(77,163,255,0.8)';
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 4]);
      ctx.fillRect(cx0, cy0, cx1 - cx0, cy1 - cy0);
      ctx.strokeRect(cx0, cy0, cx1 - cx0, cy1 - cy0);
      ctx.setLineDash([]);
    }

    _applyZoom() {
      if (!this.data || !this.drag) return;
      const b = this._autoBounds();
      const plot = this._plotRect(this.canvas.width / DPR(), this.canvas.height / DPR());
      const d = this.drag;
      let x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1);
      let y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
      const w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
      if (w < 5 || h < 5) return; // 单击不缩放
      x0 = Math.max(x0, plot.x); x1 = Math.min(x1, plot.x + plot.w);
      y0 = Math.max(y0, plot.y); y1 = Math.min(y1, plot.y + plot.h);
      if (x1 <= x0 || y1 <= y0) return;
      this.xMin = this._pxToX(x0, b, plot);
      this.xMax = this._pxToX(x1, b, plot);
      this.yMax = this._pxToY(y0, b, plot);
      this.yMin = this._pxToY(y1, b, plot);
    }

    /* ---------- 悬停 ---------- */
    _updateHover(pos) {
      const prev = this.hover;
      this.hover = null;
      if (!this.data) { this.render(); return; }
      const b = this._autoBounds();
      const plot = this._plotRect(this.canvas.width / DPR(), this.canvas.height / DPR());
      const px = pos.x, py = pos.y;
      if (px < plot.x || px > plot.x + plot.w || py < plot.y || py > plot.y + plot.h) {
        if (prev) this.render();
        this._emitHover(null);
        return;
      }
      const xv = this._pxToX(px, b, plot);
      // 最近数据点
      const xs = this.data.x;
      let lo = 0, hi = xs.length - 1;
      while (lo < hi - 1) {
        const mid = (lo + hi) >> 1;
        if (xs[mid] <= xv) lo = mid;
        else hi = mid;
      }
      const i = Math.abs(xs[lo] - xv) <= Math.abs(xs[hi] - xv) ? lo : hi;
      const snapX = xs[i];
      const snapPx = this._xToPx(snapX, b, plot);
      this.hover = { x: snapX, y: py, px: snapPx, py, index: i };
      this.render();
      this._emitHover(this.hover);
    }

    _emitHover(h) {
      if (this.onHover) this.onHover(h);
    }

    _drawHover(ctx, b, plot) {
      const h = this.hover;
      ctx.strokeStyle = 'rgba(124,139,160,0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(h.px, plot.y);
      ctx.lineTo(h.px, plot.y + plot.h);
      ctx.moveTo(plot.x, h.py);
      ctx.lineTo(plot.x + plot.w, h.py);
      ctx.stroke();
      ctx.setLineDash([]);

      // 各系列在该 x 点的值
      let yy = 0;
      for (const s of this.data.series) {
        if (!s.visible) continue;
        const val = s.y[h.index];
        if (!isFinite(val)) continue;
        const py = this._yToPx(val, b, plot);
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(h.px, py, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#0f1419';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        yy = py;
      }

      // 顶部指示条
      ctx.fillStyle = 'rgba(15,20,25,0.85)';
      ctx.fillRect(h.px - 40, plot.y, 80, 18);
      ctx.strokeStyle = 'rgba(124,139,160,0.5)';
      ctx.strokeRect(h.px - 40, plot.y, 80, 18);
      ctx.fillStyle = '#dce3ec';
      ctx.font = '10px ui-monospace, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(fmtFreq(h.x), h.px, plot.y + 12);
    }

    /* ---------- 导出 ---------- */
    exportPNG() {
      return this.canvas.toDataURL('image/png');
    }

    /* ---------- 尺寸 ---------- */
    _resize() {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const dpr = DPR();
      if (this.canvas.width !== Math.round(rect.width * dpr) ||
          this.canvas.height !== Math.round(rect.height * dpr)) {
        this.canvas.width = Math.round(rect.width * dpr);
        this.canvas.height = Math.round(rect.height * dpr);
        this.render();
      }
    }
  }

  global.ChartEngine = ChartEngine;
  global.ChartPalette = PALETTE;

})(typeof window !== 'undefined' ? window : globalThis);
