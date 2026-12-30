/** 双轴遥测图。实线为采样，虚线为预报，两者仅在各自的时间范围内读数。 */
export interface Series {
  name: string;
  color: string;
  unit: string;
  data: [number, number][];
  axis?: 0 | 1;
  dashed?: boolean;
}

export class Chart {
  private ctx: CanvasRenderingContext2D;
  private hoverX: number | null = null;
  private series: Series[] = [];
  /** 关键动作的时刻与名称 */
  marks: { t: number; name: string }[] = [];
  /** 回放位置，未回放时为 null */
  cursor: number | null = null;
  constructor(private cv: HTMLCanvasElement) {
    this.ctx = cv.getContext('2d')!;
    const move = (e: PointerEvent) => {
      this.hoverX = e.clientX - cv.getBoundingClientRect().left;
      this.draw(this.series);
    };
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerdown', move);
    cv.addEventListener('pointerleave', () => {
      this.hoverX = null;
      this.draw(this.series);
    });
  }

  draw(source: Series[]) {
    this.series = source;
    const cv = this.cv,
      c = this.ctx;
    const dpr = Math.min(devicePixelRatio, 2),
      w = cv.clientWidth,
      h = cv.clientHeight;
    if (!w || !h) return;
    const width = Math.round(w * dpr),
      height = Math.round(h * dpr);
    if (cv.width !== width || cv.height !== height) {
      cv.width = width;
      cv.height = height;
    }
    c.setTransform(width / w, 0, 0, height / h, 0, 0);
    c.clearRect(0, 0, w, h);
    const compact = w < 550;
    const series = source.filter((s) => s.data.length);
    const axes = series.some((s) => s.axis === 1) ? 2 : 1;
    const left = compact ? 46 : 66,
      right = axes === 2 ? left : compact ? 23 : 36;
    const pw = w - left - right;
    const yr = [
      [Infinity, -Infinity],
      [Infinity, -Infinity],
    ];
    let minT = Infinity,
      maxT = -Infinity;
    for (const s of series) {
      const range = yr[s.axis ?? 0];
      for (const [t, v] of s.data) {
        if (!Number.isFinite(v)) continue;
        minT = Math.min(minT, t);
        maxT = Math.max(maxT, t);
        range[0] = Math.min(range[0], v);
        range[1] = Math.max(range[1], v);
      }
    }
    c.textBaseline = 'middle';
    const numFont = (compact ? '11' : '12') + 'px Consolas, monospace';
    if (maxT <= minT || pw < 20) {
      c.font = '13px "Microsoft YaHei UI", sans-serif';
      c.fillStyle = '#acbed4';
      c.textAlign = 'center';
      c.fillText('等待飞行采样', w / 2, h / 2);
      return;
    }
    if (minT > 0 && minT < 3) minT = 0;
    c.font = '500 ' + (compact ? '11' : '12') + 'px "Microsoft YaHei UI", sans-serif';
    c.textAlign = 'left';
    let lx = compact ? 9 : left,
      ly = compact ? 14 : 17;
    const labels = series.filter((s) => !s.dashed);
    const legend = (name: string, color: string, dashed = false) => {
      const length = c.measureText(name).width + 19;
      if (lx + length > w - 6) {
        ly += 18;
        lx = compact ? 9 : left;
      }
      c.strokeStyle = color;
      c.lineWidth = 2.2;
      c.setLineDash(dashed ? [4, 3] : []);
      c.beginPath();
      c.moveTo(lx, ly);
      c.lineTo(lx + 13, ly);
      c.stroke();
      c.fillStyle = '#d5dfed';
      c.fillText(name, lx + 18, ly);
      lx += length + (compact ? 11 : 24);
    };
    for (const s of labels.length ? labels : series)
      legend((s.dashed ? '规划' : '') + s.name + ' ' + s.unit, s.color, !!s.dashed);
    if (labels.length && series.some((s) => s.dashed)) legend('规划', '#a1b6d2', true);
    c.setLineDash([]);
    const top = ly + (compact ? 16 : 20);
    const ph = h - top - (compact ? 25 : 29);
    if (ph <= 8) return;
    const rows = Math.min(6, Math.max(2, Math.round(ph / 34)));
    for (let i = 0; i < axes; i++) yr[i] = axisRange(yr[i][0], yr[i][1], rows);
    const tx = (t: number) => left + ((t - minT) / (maxT - minT)) * pw;
    const ty = (v: number, a: number) => top + (ph * (yr[a][1] - v)) / (yr[a][1] - yr[a][0]);
    const colors = yr.map((_, i) => (axes === 2 ? (series.find((s) => (s.axis ?? 0) === i)?.color ?? '#bbcada') : '#b6c6dc'));
    c.font = numFont;
    c.strokeStyle = '#2a3b50';
    c.lineWidth = 1;
    c.beginPath();
    for (let i = 0; i <= rows; i++) {
      const y = top + (ph * i) / rows;
      c.moveTo(left, y);
      c.lineTo(left + pw, y);
      for (let a = 0; a < axes; a++) {
        const [lo, hi] = yr[a];
        const value = hi - ((hi - lo) * i) / rows;
        c.fillStyle = colors[a];
        c.textAlign = a ? 'left' : 'right';
        c.fillText(tick(value, (hi - lo) / rows), a ? left + pw + 6 : left - 6, y, left - 8);
      }
    }
    const cols = Math.max(2, Math.min(12, Math.floor(pw / (maxT >= 600 ? 70 : 55))));
    c.fillStyle = '#a2b6ce';
    c.textAlign = 'center';
    for (let i = 0; i <= cols; i++) {
      const x = left + (pw * i) / cols;
      c.moveTo(x, top);
      c.lineTo(x, top + ph);
      c.fillText(fmtT(minT + ((maxT - minT) * i) / cols, (maxT - minT) / cols < 1), x, top + ph + 15);
    }
    c.stroke();
    // 动作刻度：空间不足时只留竖线，靠近指针的仍显示名称
    c.font = '11px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    let free = -Infinity;
    for (const m of this.marks) {
      if (m.t < minT || m.t > maxT) continue;
      const x = Math.round(tx(m.t)) + 0.5;
      c.strokeStyle = '#5f7895';
      c.globalAlpha = 0.6;
      c.setLineDash([2, 4]);
      c.beginPath();
      c.moveTo(x, top);
      c.lineTo(x, top + ph);
      c.stroke();
      c.globalAlpha = 1;
      const tw = c.measureText(m.name).width;
      if (ph > 90 && x > free && x + tw + 6 < left + pw) {
        c.fillStyle = '#93a9c3';
        c.textAlign = 'left';
        c.fillText(m.name, x + 4, top + ph - 9);
        free = x + tw + 12;
      }
    }
    c.setLineDash([]);
    if (this.cursor !== null && this.cursor >= minT && this.cursor <= maxT) {
      const x = tx(this.cursor);
      c.fillStyle = '#f3ba39';
      c.fillRect(x - 0.75, top, 1.5, ph);
    }
    for (const s of [...series].sort((a, b) => Number(!!b.dashed) - Number(!!a.dashed))) {
      const a = s.axis ?? 0;
      c.lineJoin = 'round';
      c.strokeStyle = s.color;
      c.lineWidth = s.dashed ? 1.5 : 2;
      c.setLineDash(s.dashed ? [5, 4] : []);
      c.globalAlpha = s.dashed && labels.length ? 0.57 : 1;
      c.beginPath();
      let first = true;
      // 窄屏仍保留极值和最后一个采样，不用固定步长抽点。
      for (const [t, v] of s.data) {
        if (!Number.isFinite(v)) {
          first = true;
          continue;
        }
        if (first) c.moveTo(tx(t), ty(v, a));
        else c.lineTo(tx(t), ty(v, a));
        first = false;
      }
      c.stroke();
      if (!s.dashed && !first) {
        const [t, v] = s.data[s.data.length - 1];
        c.fillStyle = s.color;
        c.beginPath();
        c.arc(tx(t), ty(v, a), 2.7, 0, Math.PI * 2);
        c.fill();
      }
    }
    c.globalAlpha = 1;
    c.setLineDash([]);
    c.font = numFont;
    if (this.hoverX === null || this.hoverX < left || this.hoverX > left + pw) return;
    const t = minT + ((this.hoverX - left) / pw) * (maxT - minT);
    c.strokeStyle = '#96b2cb';
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(this.hoverX, top);
    c.lineTo(this.hoverX, top + ph);
    c.stroke();
    const mark = this.marks.reduce<{ t: number; name: string } | null>((m, x) => (Math.abs(tx(x.t) - this.hoverX!) < 6 ? x : m), null);
    const lines = ['T+' + fmtT(t, true) + (mark ? '  ' + mark.name : '')];
    for (const s of series) {
      const p = nearest(s.data, t);
      if (!p || !Number.isFinite(p[1])) continue;
      lines.push((s.dashed ? '规划' : '') + s.name + '  ' + fmt(p[1]) + ' ' + s.unit);
      c.fillStyle = s.color;
      c.beginPath();
      c.arc(tx(p[0]), ty(p[1], s.axis ?? 0), 3.2, 0, Math.PI * 2);
      c.fill();
    }
    const bw = Math.max(...lines.map((s) => c.measureText(s).width)) + 18;
    const lineH = Math.min(17, (h - 14) / lines.length);
    const bh = lines.length * lineH + 10;
    let bx = this.hoverX + 11;
    if (bx + bw > w - 3) bx = Math.max(3, this.hoverX - bw - 11);
    const by = Math.max(2, Math.min(top + 5, h - bh - 3));
    c.fillStyle = '#081425f5';
    c.strokeStyle = '#47607d';
    c.beginPath();
    c.roundRect(bx, by, bw, bh, 4);
    c.fill();
    c.stroke();
    c.textAlign = 'left';
    c.fillStyle = '#f4f6fb';
    lines.forEach((s, i) => c.fillText(s, bx + 9, by + 5 + (i + 0.5) * lineH));
  }
}

export function nearest(data: [number, number][], t: number) {
  let lo = 0,
    hi = data.length - 1;
  if (!data.length || t < data[0][0] || t > data[hi][0]) return null;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (data[mid][0] < t) lo = mid;
    else hi = mid;
  }
  return t - data[lo][0] < data[hi][0] - t ? data[lo] : data[hi];
}

export function axisRange(lo: number, hi: number, rows: number) {
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) return [0, 1];
  if (hi - lo < 1e-10) {
    const margin = Math.max(0.1, Math.abs(lo) * 0.05);
    hi += margin;
    if (lo !== 0) lo -= margin;
  }
  const target = (hi - lo) / rows;
  const unit = 10 ** Math.floor(Math.log10(target));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 15, 20]) {
    const step = m * unit;
    const floor = Math.floor(lo / step) * step,
      ceil = floor + rows * step;
    if (ceil >= hi) return [floor, ceil];
  }
  return [lo, hi];
}

function tick(value: number, step: number) {
  const v = Math.abs(value) < 1e-9 ? 0 : value;
  if (Math.abs(v) >= 100000 || step < 0.0001) return v.toExponential(1);
  const digits = Math.max(0, -Math.floor(Math.log10(step))) + 2;
  return String(+v.toFixed(digits));
}
export function fmt(v: number) {
  const a = Math.abs(v);
  if (a >= 1e5 || (a > 0 && a < 0.001)) return v.toExponential(1);
  return String(+v.toFixed(a >= 100 ? 1 : a >= 1 ? 2 : 4));
}
function fmtT(t: number, precise = false) {
  if (t < 600) return t.toFixed(precise ? 1 : 0) + 's';
  if (t < 36000) return Math.floor(t / 60) + 'm' + String(Math.floor(t % 60)).padStart(2, '0') + 's';
  return (t / 3600).toFixed(2) + 'h';
}
