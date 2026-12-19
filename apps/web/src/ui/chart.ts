/** 轻量 Canvas 曲线：多序列、双 Y 轴、网格、图例、悬停读数、预测曲线虚线 */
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
  constructor(private cv: HTMLCanvasElement) {
    this.ctx = cv.getContext('2d')!;
    cv.addEventListener('mousemove', (e) => {
      const r = cv.getBoundingClientRect();
      this.hoverX = e.clientX - r.left;
    });
    cv.addEventListener('mouseleave', () => (this.hoverX = null));
  }

  draw(series: Series[], xLabel = 'MET') {
    const cv = this.cv;
    const dpr = Math.min(devicePixelRatio, 2);
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== W * dpr || cv.height !== H * dpr) {
      cv.width = W * dpr;
      cv.height = H * dpr;
    }
    const c = this.ctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    const L = 58, Rm = series.some((s) => s.axis === 1) ? 58 : 16, T = 26, B = 26;
    const pw = W - L - Rm, ph = H - T - B;
    let x0 = Infinity, x1 = -Infinity;
    const yr = [[Infinity, -Infinity], [Infinity, -Infinity]];
    for (const s of series)
      for (const [x, y] of s.data) {
        if (!isFinite(y)) continue;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x);
        const a = s.axis ?? 0;
        yr[a][0] = Math.min(yr[a][0], y); yr[a][1] = Math.max(yr[a][1], y);
      }
    c.font = '11px "Cascadia Mono", Consolas, monospace';
    if (!isFinite(x0) || x1 <= x0) {
      c.fillStyle = 'rgba(132,162,198,0.7)';
      c.textAlign = 'center';
      c.fillText('等待数据…（起飞后开始记录）', W / 2, H / 2);
      return;
    }
    for (const r of yr) {
      if (!isFinite(r[0])) { r[0] = 0; r[1] = 1; }
      if (r[1] - r[0] < 1e-9) { r[0] -= 1; r[1] += 1; }
      const pad = (r[1] - r[0]) * 0.08;
      r[0] -= pad; r[1] += pad;
      const t = nice(r[0], r[1]);
      r[0] = t[0]; r[1] = t[1];
    }
    const X = (x: number) => L + ((x - x0) / (x1 - x0)) * pw;
    const Y = (y: number, a: number) => T + ph - ((y - yr[a][0]) / (yr[a][1] - yr[a][0])) * ph;
    // 网格
    c.strokeStyle = 'rgba(100,196,255,0.09)';
    c.lineWidth = 1;
    c.fillStyle = 'rgba(132,162,198,0.85)';
    for (let i = 0; i <= 4; i++) {
      const y = T + (ph * i) / 4;
      c.beginPath(); c.moveTo(L, y); c.lineTo(L + pw, y); c.stroke();
      const v0 = yr[0][1] - ((yr[0][1] - yr[0][0]) * i) / 4;
      c.textAlign = 'right';
      c.fillText(fmt(v0), L - 6, y + 4);
      if (Rm > 20) {
        const v1 = yr[1][1] - ((yr[1][1] - yr[1][0]) * i) / 4;
        c.textAlign = 'left';
        c.fillText(fmt(v1), L + pw + 6, y + 4);
      }
    }
    for (let i = 0; i <= 6; i++) {
      const x = L + (pw * i) / 6;
      c.beginPath(); c.moveTo(x, T); c.lineTo(x, T + ph); c.stroke();
      c.textAlign = 'center';
      c.fillText(fmtT(x0 + ((x1 - x0) * i) / 6), x, T + ph + 16);
    }
    c.textAlign = 'right';
    c.fillStyle = 'rgba(90,122,159,0.9)';
    c.fillText(xLabel, L + pw, T - 8);
    // 曲线
    for (const s of series) {
      const a = s.axis ?? 0;
      c.strokeStyle = s.color;
      c.lineWidth = s.dashed ? 1.2 : 1.7;
      c.setLineDash(s.dashed ? [5, 4] : []);
      c.shadowColor = s.color;
      c.shadowBlur = s.dashed ? 0 : 6;
      c.beginPath();
      let first = true;
      const step = Math.max(1, Math.floor(s.data.length / (pw * 1.5)));
      for (let i = 0; i < s.data.length; i += step) {
        const [x, y] = s.data[i];
        if (!isFinite(y)) continue;
        if (first) { c.moveTo(X(x), Y(y, a)); first = false; } else c.lineTo(X(x), Y(y, a));
      }
      c.stroke();
    }
    c.setLineDash([]);
    c.shadowBlur = 0;
    // 图例
    let lx = L;
    c.textAlign = 'left';
    c.font = '600 11px Bahnschrift, "Segoe UI", sans-serif';
    for (const s of series) {
      c.fillStyle = s.color;
      c.fillRect(lx, 9, 12, 3);
      c.fillStyle = 'rgba(233,246,255,0.85)';
      const label = `${s.name}${s.unit ? ` (${s.unit})` : ''}${s.axis === 1 ? ' ▸' : ''}`;
      c.fillText(label, lx + 16, 14);
      lx += c.measureText(label).width + 34;
    }
    // 悬停读数
    if (this.hoverX !== null && this.hoverX > L && this.hoverX < L + pw) {
      const xv = x0 + ((this.hoverX - L) / pw) * (x1 - x0);
      c.strokeStyle = 'rgba(154,248,255,0.5)';
      c.beginPath(); c.moveTo(this.hoverX, T); c.lineTo(this.hoverX, T + ph); c.stroke();
      const rows: string[] = [`T+${fmtT(xv)}`];
      for (const s of series) {
        const p = nearest(s.data, xv);
        if (!p) continue;
        rows.push(`${s.name}: ${fmt(p[1])} ${s.unit}`);
        c.fillStyle = s.color;
        c.beginPath(); c.arc(X(p[0]), Y(p[1], s.axis ?? 0), 3, 0, Math.PI * 2); c.fill();
      }
      c.font = '11px "Cascadia Mono", Consolas, monospace';
      const bw = Math.max(...rows.map((r) => c.measureText(r).width)) + 16, bh = rows.length * 15 + 8;
      let bx = this.hoverX + 10;
      if (bx + bw > W - 4) bx = this.hoverX - bw - 10;
      c.fillStyle = 'rgba(4,12,26,0.92)';
      c.strokeStyle = 'rgba(100,220,255,0.36)';
      c.beginPath(); c.roundRect(bx, T + 4, bw, bh, 6); c.fill(); c.stroke();
      c.fillStyle = '#e9f6ff';
      rows.forEach((r, i) => c.fillText(r, bx + 8, T + 18 + i * 15));
    }
  }
}

function nearest(d: [number, number][], x: number) {
  if (!d.length) return null;
  let lo = 0, hi = d.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (d[m][0] < x) lo = m; else hi = m;
  }
  return Math.abs(d[lo][0] - x) < Math.abs(d[hi][0] - x) ? d[lo] : d[hi];
}
function nice(a: number, b: number): [number, number] {
  const span = b - a;
  const step = Math.pow(10, Math.floor(Math.log10(span / 4)));
  const k = span / 4 / step;
  const s = (k > 5 ? 10 : k > 2 ? 5 : k > 1 ? 2 : 1) * step;
  return [Math.floor(a / s) * s, Math.ceil(b / s) * s];
}
export function fmt(v: number) {
  const a = Math.abs(v);
  if (a >= 1e5) return v.toExponential(1);
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1);
  if (a >= 1) return v.toFixed(2);
  if (a === 0) return '0';
  if (a >= 0.01) return v.toFixed(3);
  return v.toExponential(1);
}
function fmtT(t: number) {
  const a = Math.abs(t);
  if (a < 600) return `${t.toFixed(0)}s`;
  if (a < 36000) return `${Math.floor(t / 60)}m${String(Math.floor(a % 60)).padStart(2, '0')}s`;
  return `${(t / 3600).toFixed(2)}h`;
}
