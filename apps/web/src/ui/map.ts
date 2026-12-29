/** 航迹、测控站、昼夜分界与落区共用一个投影，地图始终跟随当前飞行器。 */
import type { Telemetry } from '@rocket-up/core';
import { store } from '../net';
import { groundProjection, footprint, rad, deg } from './projection';
import { COMP_COLORS } from './colors';

const gold = '#ffc75a',
  pathBlue = '#bddcff',
  stationGreen = '#70e0bb',
  coreTeal = '#63d6c1';
const coord = (x: number, minus: string, plus: string) => Math.abs(x).toFixed(2) + '°' + (x < 0 ? minus : plus);

export class GroundMap {
  private ctx: CanvasRenderingContext2D;
  private mask = new Image();
  private relief = new Image();
  private base?: HTMLCanvasElement;
  constructor(private cv: HTMLCanvasElement) {
    this.ctx = cv.getContext('2d')!;
    this.mask.src = import.meta.env.BASE_URL + 'textures/land_mask.webp';
    this.relief.src = import.meta.env.BASE_URL + 'textures/earth_daymap.webp';
  }

  private buildBase(w: number) {
    // 只在分辨率变化时将本地地形图和海岸线合成一次，避免实时读回 GPU。
    const out = document.createElement('canvas');
    out.width = w;
    out.height = w / 2;
    const b = out.getContext('2d', { willReadFrequently: true })!;
    b.drawImage(this.mask, 0, 0, w, w / 2);
    const land = b.getImageData(0, 0, w, w / 2).data;
    if (this.relief.naturalWidth) b.drawImage(this.relief, 0, 0, w, w / 2);
    const image = b.getImageData(0, 0, w, w / 2);
    const d = image.data;
    for (let i = 0; i < land.length; i += 4) {
      const a = land[i] / 255;
      const slope = (d[i] * 0.3 + d[i + 1] * 0.6 + d[i + 2] * 0.1) / 255;
      const coast = Math.abs(land[i] - land[i + 4] || 0) / 255 + Math.abs(land[i] - land[i + 4 * w] || 0) / 255;
      const light = a * (0.66 + 0.64 * slope) + 0.29 * Math.min(coast, 1);
      d[i] = 19 + 59 * light;
      d[i + 1] = 40 + 64 * light;
      d[i + 2] = 65 + 52 * light;
    }
    b.putImageData(image, 0, 0);
    return out;
  }

  draw(tm: Telemetry | null) {
    const cv = this.cv,
      c = this.ctx;
    const dpr = Math.min(devicePixelRatio, 2);
    const w = cv.clientWidth,
      h = cv.clientHeight;
    if (!w || !h) return;
    const pw = Math.round(w * dpr),
      ph = Math.round(h * dpr);
    if (cv.width !== pw || cv.height !== ph) {
      cv.width = pw;
      cv.height = ph;
    }
    const focus = tm?.sat ?? tm?.rocket ?? store.site;
    const lat = focus?.lat ?? 0,
      lon = focus?.lon ?? 0;
    const { span, x, y, scale } = groundProjection(w, h, lat, lon);
    c.setTransform(pw / w, 0, 0, ph / h, 0, 0);
    c.fillStyle = '#132841';
    c.fillRect(0, 0, w, h);
    if (this.mask.naturalWidth && this.relief.complete) {
      const res = Math.min(3072, Math.ceil((span * dpr) / 64) * 64);
      if (!this.base || this.base.width !== res) this.base = this.buildBase(res);
      const left = x(-180);
      for (let origin = left > 0 ? left - span : left; origin < w; origin += span) {
        const l = (Math.round((origin * pw) / w) * w) / pw;
        c.drawImage(this.base, l, y(90), span, span / 2);
      }
    }
    c.beginPath();
    for (let i = -180; i < 180; i += 30) {
      c.moveTo(x(i), 0);
      c.lineTo(x(i), h);
    }
    for (let i = -60; i <= 60; i += 30) {
      c.moveTo(0, y(i));
      c.lineTo(w, y(i));
    }
    c.strokeStyle = 'rgba(195,219,252,.15)';
    c.lineWidth = 1;
    c.stroke();
    if (!tm) return;

    const sun = tm.sunEci;
    const decl = Math.asin(sun[2]);
    const sub = deg(Math.atan2(sun[1], sun[0]) - tm.gmst);
    const pole = y(decl > 0 ? -90 : 90);
    c.beginPath();
    c.moveTo(0, pole);
    for (let i = 0; i <= w + 2; i += 2) {
      const a = rad(lon + (i - w / 2) / scale - sub);
      c.lineTo(i, y(deg(Math.atan(-Math.cos(a) / Math.tan(decl || 1e-7)))));
    }
    c.lineTo(w, pole);
    c.closePath();
    c.fillStyle = 'rgba(3,11,26,.52)';
    c.fill();
    const disc = (u: number, v: number, r: number, tint: string) => {
      c.beginPath();
      c.arc(u, v, r, 0, Math.PI * 2);
      c.fillStyle = tint;
      c.fill();
    };
    disc(x(sub), y(deg(decl)), 5, '#ffd885');

    // 当前中央经线的对面为图幅边界，跨缝段在两侧各画一小段，禁止贯穿整张地图。
    const line = (pts: readonly number[][], color: string, weight: number, dashed = false) => {
      if (pts.length < 2) return;
      c.strokeStyle = color;
      c.lineWidth = weight;
      if (dashed) c.setLineDash([6, 5]);
      c.beginPath();
      let ax = x(pts[0][1]),
        ay = y(pts[0][0]);
      c.moveTo(ax, ay);
      for (let i = 1; i < pts.length; i++) {
        const bx = x(pts[i][1]),
          by = y(pts[i][0]);
        if (Math.abs(ax - bx) > span / 2) {
          const delta = ax > bx ? span : -span;
          c.lineTo(bx + delta, by);
          c.moveTo(ax - delta, ay);
        }
        c.lineTo(bx, by);
        ax = bx;
        ay = by;
      }
      c.stroke();
      c.setLineDash([]);
    };
    const alt = tm.sat?.alt ?? tm.rocket?.alt ?? 0;
    if (alt > 1000) {
      const ratio = 6378e3 / (6378e3 + alt);
      const range = Math.acos(ratio * Math.cos(rad(5))) - rad(5);
      for (const st of tm.stations) {
        line(footprint(st.lat, st.lon, range), st.visible ? '#6bcdb2a8' : '#98c8e344', 1);
      }
      line(footprint(lat, lon, Math.acos(ratio)), '#ffcf7266', 1.1);
    }
    line(store.groundFuture, pathBlue, 1.75, true);
    line(store.track, gold, 2.1);
    line(store.coreTrack, coreTeal, 1.8);
    for (const im of store.impacts) {
      const u = x(im.lon),
        v = y(im.lat);
      c.strokeStyle = '#ffa294';
      c.lineWidth = 1.8;
      c.beginPath();
      c.moveTo(u - 4, v - 4);
      c.lineTo(u + 4, v + 4);
      c.moveTo(u + 4, v - 4);
      c.lineTo(u - 4, v + 4);
      c.stroke();
    }
    // 标签优先级：当前位置、发射场、已联通测控站、其他站。
    const compact = w < 600;
    const px = x(lon),
      py = y(lat);
    type Rect = [number, number, number, number];
    const occupied: Rect[] = [
      [px - 11, py - 11, px + 11, py + 11],
      [0, h - 30, compact ? 179 : 194, h],
    ];
    const showKey = (store.track.length > 1 || store.groundFuture.length > 1) && w >= 340;
    if (showKey) occupied.push([w - 149, h - 30, w, h]);
    c.font = '500 ' + (compact ? 11 : 12) + 'px "Microsoft YaHei UI", sans-serif';
    c.textBaseline = 'middle';
    const label = (text: string, u: number, v: number, color: string) => {
      const width = c.measureText(text).width + 6;
      for (const [l, t] of [
        [u + 12, v - 10],
        [u - width - 12, v - 10],
        [u - width / 2, v - 32],
        [u - width / 2, v + 12],
      ]) {
        if (l < 2 || l + width > w - 2 || t < 1 || t + 20 > h - 1) continue;
        if (occupied.some((b) => b[0] < l + width && b[2] > l && b[1] < t + 20 && b[3] > t)) continue;
        occupied.push([l, t, l + width, t + 20]);
        c.lineWidth = 3.3;
        c.lineJoin = 'round';
        c.strokeStyle = '#0a182bcc';
        c.strokeText(text, l + 3, t + 10);
        c.fillStyle = color;
        c.fillText(text, l + 3, t + 10);
        return;
      }
    };
    if (store.site) {
      const u = x(store.site.lon),
        v = y(store.site.lat);
      if (Math.hypot(px - u, py - v) > 13) {
        c.fillStyle = '#ffbf76';
        c.beginPath();
        c.moveTo(u, v - 5);
        c.lineTo(u + 5, v + 4);
        c.lineTo(u - 5, v + 4);
        c.fill();
      }
      label(store.site.name, u, v, '#fff3d5');
    }
    const C = tm.recovery;
    if (C) {
      // 着陆场为双环靶标，飞行中的芯一级为青色圆点。
      const u = x(C.site.lon),
        v = y(C.site.lat);
      if (Math.hypot(px - u, py - v) > 13) {
        c.strokeStyle = coreTeal;
        c.lineWidth = 1.5;
        for (const r of [3, 6.5]) {
          c.beginPath();
          c.arc(u, v, r, 0, Math.PI * 2);
          c.stroke();
        }
        label(C.site.type === 'sea' ? '回收船' : '着陆场', u, v, coreTeal);
      }
      if (C.active && !C.landed) {
        disc(x(C.lon), y(C.lat), 5.4, '#0b172c');
        disc(x(C.lon), y(C.lat), 4, coreTeal);
        label('芯一级', x(C.lon), y(C.lat), coreTeal);
      }
    }
    for (const st of [...tm.stations].sort((a, b) => Number(b.visible) - Number(a.visible))) {
      const u = x(st.lon),
        v = y(st.lat);
      if (u < 0 || u > w || v < 0 || v > h || Math.hypot(px - u, py - v) < 10) continue;
      c.fillStyle = st.visible ? stationGreen : '#b0c9da';
      c.fillRect(u - 2.5, v - 2.5, 5, 5);
      label(st.name, u, v, st.visible ? stationGreen : '#d6e6f1');
    }
    (tm.companions ?? []).forEach((cp, i) => {
      const u = x(cp.lon),
        v = y(cp.lat);
      disc(u, v, 5, '#0b172c');
      disc(u, v, 3.8, COMP_COLORS[i]);
      label(cp.name, u, v, COMP_COLORS[i]);
    });
    disc(px, py, 8, '#0b172c');
    disc(px, py, 6.7, gold);
    disc(px, py, 4, '#ffffff');
    const coords = coord(lat, 'S', 'N') + '  ' + coord(lon, 'W', 'E');
    cv.setAttribute('aria-label', '地面航迹，当前位置 ' + coords);
    c.font = '12px Consolas,monospace';
    const tw = c.measureText(coords).width;
    c.fillStyle = '#0d192aee';
    c.fillRect(8, h - 29, tw + 16, 22);
    c.fillStyle = '#e1ecf7';
    c.fillText(coords, 16, h - 18);
    if (showKey) {
      const key = (text: string, u: number, tint: string, dashed: boolean) => {
        c.fillStyle = '#0d192aee';
        c.fillRect(u, h - 29, 68, 22);
        c.strokeStyle = tint;
        c.lineWidth = 2;
        c.setLineDash(dashed ? [4, 3] : []);
        c.beginPath();
        c.moveTo(u + 8, h - 18);
        c.lineTo(u + 29, h - 18);
        c.stroke();
        c.setLineDash([]);
        c.fillStyle = '#e1ecf7';
        c.fillText(text, u + 35, h - 18);
      };
      if (store.track.length > 1) key('已飞', w - (store.groundFuture.length > 1 ? 144 : 76), gold, false);
      if (store.groundFuture.length > 1) key('预测', w - 76, pathBlue, true);
    }
  }
}
