/** 星下点地图：昼夜分界（日下点）、测控站可见圈、历史 / 预测星下点、残骸落区、发射场 */
import type { Telemetry } from '@rocket-up/core';
import { store } from '../net';

export class GroundMap {
  private ctx: CanvasRenderingContext2D;
  private img = new Image();
  private base: HTMLCanvasElement | null = null;
  constructor(private cv: HTMLCanvasElement) {
    this.ctx = cv.getContext('2d')!;
    this.img.src = '/textures/land_mask.webp';
    this.img.onload = () => (this.base = null);
  }

  private off = document.createElement('canvas');
  private octx = this.off.getContext('2d')!;
  private wctx: CanvasRenderingContext2D = this.octx;

  /** 地图以 2:1 等距圆柱投影绘制在离屏画布上，再沿经度方向循环平铺铺满停靠区，并以当前星下点居中 */
  draw(tm: Telemetry | null) {
    const cv = this.cv;
    const dpr = Math.min(devicePixelRatio, 2);
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    // 地图宽度至少占停靠区 62%，纬度方向超出部分随当前纬度平移
    const mw = Math.max(H * 2, W * 0.62), mh = mw / 2;
    if (this.off.width !== Math.round(mw * dpr)) {
      this.off.width = Math.round(mw * dpr);
      this.off.height = Math.round(mh * dpr);
      this.base = null;
    }
    this.octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawWorld(tm, mw, mh, dpr);
    const c = this.ctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = '#020812';
    c.fillRect(0, 0, W, H);
    const lonC = tm?.sat ? tm.sat.lon : tm?.rocket ? tm.rocket.lon : store.site?.lon ?? 0;
    this.centerLon = isNaN(this.centerLon) ? lonC : this.centerLon + wrap(lonC - this.centerLon) * 0.08;
    const x0 = W / 2 - ((this.centerLon + 180) / 360) * mw;
    const latC = tm?.sat ? tm.sat.lat : tm?.rocket ? tm.rocket.lat : store.site?.lat ?? 0;
    const yWant = H / 2 - ((90 - latC) / 180) * mh;
    this.yOff = this.yOff === null ? yWant : this.yOff + (yWant - this.yOff) * 0.08;
    const y0 = Math.min(0, Math.max(H - mh, this.yOff));
    for (let k = Math.floor(-x0 / mw) - 1; x0 + k * mw < W; k++) c.drawImage(this.off, x0 + k * mw, y0, mw, mh);
    // 左右渐隐，提示循环
    if (mw < W) {
      for (const [x, dir] of [[0, 1], [W, -1]] as const) {
        const g = c.createLinearGradient(x, 0, x + dir * 60, 0);
        g.addColorStop(0, 'rgba(2,8,18,0.85)');
        g.addColorStop(1, 'rgba(2,8,18,0)');
        c.fillStyle = g;
        c.fillRect(Math.min(x, x + dir * 60), 0, 60, H);
      }
    }
  }
  private centerLon = NaN;

  /** 数字风格底图：海陆掩膜采样为等间距点阵 + 海岸线描边，与三维数字地球一致 */
  private buildBase(mw: number, mh: number, dpr: number) {
    const W = Math.round(mw * dpr), H = Math.round(mh * dpr);
    const out = document.createElement('canvas');
    out.width = W;
    out.height = H;
    const b = out.getContext('2d')!;
    b.fillStyle = '#030a16';
    b.fillRect(0, 0, W, H);
    const step = Math.max(3, Math.round(3.2 * dpr));
    const cols = Math.floor(W / step), rows = Math.floor(H / step);
    const sm = document.createElement('canvas');
    sm.width = cols * 2;
    sm.height = rows * 2;
    const sx = sm.getContext('2d', { willReadFrequently: true })!;
    sx.drawImage(this.img, 0, 0, sm.width, sm.height);
    const px = sx.getImageData(0, 0, sm.width, sm.height).data;
    const at = (x: number, y: number) => px[(Math.min(sm.height - 1, Math.max(0, y)) * sm.width + Math.min(sm.width - 1, Math.max(0, x))) * 4] / 255;
    const r = step * 0.36;
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const v = at(i * 2 + 1, j * 2 + 1);
        const cx = i * step + step / 2, cy = j * step + step / 2;
        if (v > 0.5) {
          const coast = at(i * 2 - 1, j * 2 + 1) < 0.5 || at(i * 2 + 3, j * 2 + 1) < 0.5 || at(i * 2 + 1, j * 2 - 1) < 0.5 || at(i * 2 + 1, j * 2 + 3) < 0.5;
          b.fillStyle = coast ? 'rgba(130,240,255,0.95)' : 'rgba(78,200,235,0.62)';
        } else if ((i + j) % 2 === 0) b.fillStyle = 'rgba(60,120,190,0.12)';
        else continue;
        b.beginPath();
        b.arc(cx, cy, r, 0, Math.PI * 2);
        b.fill();
      }
    return out;
  }
  private yOff: number | null = null;

  private drawWorld(tm: Telemetry | null, mw: number, mh: number, dpr: number) {
    const c = this.octx;
    this.wctx = c;
    const ox = 0, oy = 0;
    const X = (lon: number) => ox + ((lon + 180) / 360) * mw;
    const Y = (lat: number) => oy + ((90 - lat) / 180) * mh;
    c.fillStyle = '#020812';
    c.fillRect(0, 0, mw, mh);
    if (this.img.complete && this.img.naturalWidth) {
      if (!this.base) this.base = this.buildBase(mw, mh, dpr);
      c.drawImage(this.base, ox, oy, mw, mh);
    }
    // 经纬网
    c.strokeStyle = 'rgba(120,200,255,0.12)';
    c.lineWidth = 1;
    for (let lon = -180; lon <= 180; lon += 30) { c.beginPath(); c.moveTo(X(lon), oy); c.lineTo(X(lon), oy + mh); c.stroke(); }
    for (let lat = -60; lat <= 60; lat += 30) { c.beginPath(); c.moveTo(ox, Y(lat)); c.lineTo(ox + mw, Y(lat)); c.stroke(); }
    if (!tm) return;
    // 昼夜：日下点
    const s = tm.sunEci;
    const decl = Math.asin(s[2]) * (180 / Math.PI);
    const ra = Math.atan2(s[1], s[0]);
    const subLon = wrap(((ra - tm.gmst) * 180) / Math.PI);
    c.fillStyle = 'rgba(0,4,16,0.5)';
    c.beginPath();
    const d = (decl * Math.PI) / 180;
    const pts: [number, number][] = [];
    for (let lon = -180; lon <= 180; lon += 2) {
      const H0 = ((lon - subLon) * Math.PI) / 180;
      const lat = (Math.atan(-Math.cos(H0) / Math.tan(d || 1e-6)) * 180) / Math.PI;
      pts.push([lon, lat]);
    }
    c.moveTo(X(-180), Y(decl > 0 ? -90 : 90));
    for (const [lo, la] of pts) c.lineTo(X(lo), Y(la));
    c.lineTo(X(180), Y(decl > 0 ? -90 : 90));
    c.closePath();
    c.fill();
    c.fillStyle = '#ffd54a';
    c.shadowColor = '#ffd54a';
    c.shadowBlur = 12;
    c.beginPath(); c.arc(X(subLon), Y(decl), 5, 0, Math.PI * 2); c.fill();
    c.shadowBlur = 0;
    // 测控站与可见圈
    const alt = tm.sat ? tm.sat.alt : tm.rocket ? tm.rocket.alt : 0;
    const lam = alt > 1000 ? Math.acos(6378e3 / (6378e3 + alt) * Math.cos(5 * Math.PI / 180)) - 5 * Math.PI / 180 : 0;
    for (const st of tm.stations) {
      c.strokeStyle = st.visible ? 'rgba(95,255,196,0.85)' : 'rgba(95,255,196,0.25)';
      c.fillStyle = st.visible ? 'rgba(95,255,196,0.12)' : 'rgba(95,255,196,0.03)';
      if (lam > 0) {
        c.beginPath();
        for (let k = 0; k <= 72; k++) {
          const az = (k / 72) * Math.PI * 2;
          const la1 = Math.asin(Math.sin(rad(st.lat)) * Math.cos(lam) + Math.cos(rad(st.lat)) * Math.sin(lam) * Math.cos(az));
          const lo1 = rad(st.lon) + Math.atan2(Math.sin(az) * Math.sin(lam) * Math.cos(rad(st.lat)), Math.cos(lam) - Math.sin(rad(st.lat)) * Math.sin(la1));
          const x = X(wrap(deg(lo1))), y = Y(deg(la1));
          if (k === 0) c.moveTo(x, y); else c.lineTo(x, y);
        }
        c.fill();
        c.stroke();
      }
      c.fillStyle = st.visible ? '#5fffc4' : 'rgba(95,255,196,0.55)';
      c.fillRect(X(st.lon) - 3, Y(st.lat) - 3, 6, 6);
      c.font = '600 10px Bahnschrift, sans-serif';
      c.fillText(st.name, X(st.lon) + 6, Y(st.lat) + 3);
    }
    // 发射场
    if (store.site) {
      c.fillStyle = '#ff7a3c';
      c.beginPath(); c.moveTo(X(store.site.lon), Y(store.site.lat) - 6); c.lineTo(X(store.site.lon) + 5, Y(store.site.lat) + 4); c.lineTo(X(store.site.lon) - 5, Y(store.site.lat) + 4); c.fill();
    }
    // 预测轨迹
    this.poly(store.groundFuture.map((p) => [p[0], p[1]]), X, Y, 'rgba(78,242,255,0.75)', [6, 5], 1.4);
    // 历史轨迹
    this.poly(store.track, X, Y, '#ffb15a', [], 2);
    // 落区
    for (const im of store.impacts) {
      c.strokeStyle = '#ff5e78';
      c.lineWidth = 1.5;
      const x = X(im.lon), y = Y(im.lat);
      c.beginPath(); c.moveTo(x - 4, y - 4); c.lineTo(x + 4, y + 4); c.moveTo(x + 4, y - 4); c.lineTo(x - 4, y + 4); c.stroke();
    }
    // 当前位置
    const cur = tm.sat ? [tm.sat.lat, tm.sat.lon] : tm.rocket ? [tm.rocket.lat, tm.rocket.lon] : null;
    if (cur) {
      const x = X(cur[1]), y = Y(cur[0]);
      c.shadowColor = '#4ef2ff';
      c.shadowBlur = 14;
      c.fillStyle = '#fff';
      c.beginPath(); c.arc(x, y, 4.5, 0, Math.PI * 2); c.fill();
      c.shadowBlur = 0;
      c.strokeStyle = 'rgba(78,242,255,0.8)';
      c.beginPath(); c.arc(x, y, 9 + 3 * Math.sin(performance.now() / 250), 0, Math.PI * 2); c.stroke();
      // 足迹圈
      if (lam > 0) {
        c.strokeStyle = 'rgba(78,242,255,0.3)';
        c.beginPath();
        const lam0 = Math.acos(6378e3 / (6378e3 + alt));
        for (let k = 0; k <= 72; k++) {
          const az = (k / 72) * Math.PI * 2;
          const la1 = Math.asin(Math.sin(rad(cur[0])) * Math.cos(lam0) + Math.cos(rad(cur[0])) * Math.sin(lam0) * Math.cos(az));
          const lo1 = rad(cur[1]) + Math.atan2(Math.sin(az) * Math.sin(lam0) * Math.cos(rad(cur[0])), Math.cos(lam0) - Math.sin(rad(cur[0])) * Math.sin(la1));
          const xx = X(wrap(deg(lo1))), yy = Y(deg(la1));
          if (k === 0) c.moveTo(xx, yy); else c.lineTo(xx, yy);
        }
        c.stroke();
      }
    }
  }

  private poly(pts: [number, number][] | number[][], X: (l: number) => number, Y: (l: number) => number, color: string, dash: number[], w: number) {
    const c = this.wctx;
    if (pts.length < 2) return;
    c.strokeStyle = color;
    c.lineWidth = w;
    c.setLineDash(dash);
    c.beginPath();
    let prev: number | null = null;
    for (const p of pts) {
      const x = X(p[1]), y = Y(p[0]);
      if (prev === null || Math.abs(p[1] - prev) > 180) c.moveTo(x, y);
      else c.lineTo(x, y);
      prev = p[1];
    }
    c.stroke();
    c.setLineDash([]);
  }
}
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const wrap = (l: number) => ((((l + 180) % 360) + 360) % 360) - 180;
