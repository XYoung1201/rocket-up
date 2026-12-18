/**
 * 卫星程序化模型：多层隔热膜本体、三折太阳翼（SADA 驱动 + 展开动画）、对地高增益天线、双头星敏、
 * 主发动机与 RCS 羽流、本体坐标轴 / 太阳 / 天底 / 地磁 / 推力方向矢量与目标姿态虚影。
 */
import * as THREE from 'three';
import type { Vec3 } from '@rocket-up/core';
import { STAR_TRACKER_BORES } from '@rocket-up/core';
import { canvasTex } from './util';

function foilTex() {
  return canvasTex(512, 512, (c, w, h) => {
    const g = c.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#b8862b');
    g.addColorStop(0.5, '#f1c45a');
    g.addColorStop(1, '#9a6a1c');
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
    for (let i = 0; i < 160; i++) {
      c.strokeStyle = `rgba(${Math.random() > 0.5 ? '255,235,170' : '90,55,10'},${0.08 + Math.random() * 0.18})`;
      c.lineWidth = 1 + Math.random() * 3;
      c.beginPath();
      const x = Math.random() * w, y = Math.random() * h;
      c.moveTo(x, y);
      c.bezierCurveTo(x + Math.random() * 120 - 60, y + Math.random() * 120 - 60, x + Math.random() * 120 - 60, y + Math.random() * 120 - 60, x + Math.random() * 200 - 100, y + Math.random() * 200 - 100);
      c.stroke();
    }
    c.strokeStyle = 'rgba(80,50,10,0.5)';
    c.lineWidth = 3;
    c.strokeRect(6, 6, w - 12, h - 12);
  });
}
function cellTex() {
  return canvasTex(512, 1024, (c, w, h) => {
    c.fillStyle = '#0a1534';
    c.fillRect(0, 0, w, h);
    const cw = w / 8, ch = h / 20;
    for (let i = 0; i < 8; i++)
      for (let j = 0; j < 20; j++) {
        const g = c.createLinearGradient(i * cw, j * ch, (i + 1) * cw, (j + 1) * ch);
        g.addColorStop(0, '#1b3a8f');
        g.addColorStop(1, '#0d1f5c');
        c.fillStyle = g;
        c.fillRect(i * cw + 2, j * ch + 2, cw - 4, ch - 4);
        c.strokeStyle = 'rgba(160,190,255,0.25)';
        c.beginPath();
        c.moveTo(i * cw + cw / 2, j * ch + 2);
        c.lineTo(i * cw + cw / 2, (j + 1) * ch - 2);
        c.stroke();
      }
  });
}

export class SatelliteModel {
  root = new THREE.Group(); // 本体系，单位 m
  wings: THREE.Group[] = [];
  panels: THREE.Mesh[][] = [];
  plume: THREE.Mesh;
  rcs: THREE.Mesh[] = [];
  vectors = new THREE.Group();
  axes = new THREE.Group();
  arrows: Record<string, THREE.ArrowHelper> = {};
  bus: Vec3;
  private wingLen: number;
  private wingW: number;
  private plumeMat: THREE.MeshBasicMaterial;

  constructor(bus: Vec3, wingLength: number, wingWidth: number) {
    this.bus = bus;
    this.wingLen = wingLength;
    this.wingW = wingWidth;
    const [bx, by, bz] = bus;
    const foil = foilTex();
    const mFoil = new THREE.MeshStandardMaterial({ map: foil, roughness: 0.28, metalness: 0.85, envMapIntensity: 1.2 });
    const mWhite = new THREE.MeshStandardMaterial({ color: 0xe8ecf2, roughness: 0.5, metalness: 0.1 });
    const mDark = new THREE.MeshStandardMaterial({ color: 0x20242c, roughness: 0.5, metalness: 0.5 });
    const mMetal = new THREE.MeshStandardMaterial({ color: 0xb9c0cc, roughness: 0.25, metalness: 0.95 });
    const mRad = new THREE.MeshStandardMaterial({ color: 0xf4f6fa, roughness: 0.15, metalness: 0.2 });
    // 本体
    const body = new THREE.Mesh(new THREE.BoxGeometry(bx, by, bz), [mFoil, mFoil, mRad, mRad, mFoil, mFoil]);
    this.root.add(body);
    // 边框
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(bx * 1.002, by * 1.002, bz * 1.002)), new THREE.LineBasicMaterial({ color: 0x3a2a10 }));
    this.root.add(edges);
    // 对地面（+Z）载荷：高增益天线 + 相机
    const dishPts: THREE.Vector2[] = [];
    const dr = Math.min(bx, by) * 0.38;
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;
      dishPts.push(new THREE.Vector2(t * dr, (t * t * dr) / 2.2));
    }
    const dish = new THREE.Mesh(new THREE.LatheGeometry(dishPts, 48), new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.35, metalness: 0.4, side: THREE.DoubleSide }));
    dish.rotation.x = -Math.PI / 2; // 开口朝 +Z
    dish.position.set(bx * 0.18, 0, bz / 2 + 0.25);
    dish.rotation.z = 0;
    this.root.add(dish);
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.3, 8), mMetal);
    mast.rotation.x = Math.PI / 2;
    mast.position.set(bx * 0.18, 0, bz / 2 + 0.12);
    this.root.add(mast);
    const feed = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.18, 12), mDark);
    feed.rotation.x = -Math.PI / 2;
    feed.position.set(bx * 0.18, 0, bz / 2 + 0.25 + dr * 0.55);
    this.root.add(feed);
    const cam = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.45, 32), mDark);
    cam.rotation.x = Math.PI / 2;
    cam.position.set(-bx * 0.25, by * 0.2, bz / 2 + 0.22);
    this.root.add(cam);
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.13, 32), new THREE.MeshStandardMaterial({ color: 0x0b1a3a, roughness: 0.05, metalness: 1 }));
    lens.position.set(-bx * 0.25, by * 0.2, bz / 2 + 0.451);
    this.root.add(lens);
    // 星敏感器（按真实光轴安装）
    for (const b of STAR_TRACKER_BORES) {
      const st = new THREE.Group();
      const baffle = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.13, 0.32, 20, 1, true), new THREE.MeshStandardMaterial({ color: 0x111316, roughness: 0.8, side: THREE.DoubleSide }));
      baffle.position.y = 0.16;
      st.add(baffle);
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.12, 0.18), mWhite);
      st.add(box);
      st.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...b));
      st.position.set(Math.sign(b[0]) * bx * 0.32, Math.sign(b[1]) * by * 0.32, -bz / 2 - 0.05);
      this.root.add(st);
    }
    // 主发动机（−X 面，推力 +X）
    const nozPts: THREE.Vector2[] = [];
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      nozPts.push(new THREE.Vector2(0.05 + 0.17 * Math.pow(t, 1.5), -t * 0.45));
    }
    const noz = new THREE.Mesh(new THREE.LatheGeometry(nozPts, 32), new THREE.MeshStandardMaterial({ color: 0x5a4c44, roughness: 0.3, metalness: 0.9, side: THREE.DoubleSide }));
    noz.rotation.z = Math.PI / 2; // 喷管沿 −X
    noz.position.set(-bx / 2, 0, 0);
    this.root.add(noz);
    this.plumeMat = new THREE.MeshBasicMaterial({ color: 0xffc98a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    const pg = new THREE.ConeGeometry(0.5, 3.6, 24, 1, true);
    pg.translate(0, -1.8, 0);
    this.plume = new THREE.Mesh(pg, this.plumeMat);
    this.plume.rotation.z = Math.PI / 2;
    this.plume.position.set(-bx / 2 - 0.45, 0, 0);
    this.root.add(this.plume);
    // RCS（八角）
    const rcsMat = new THREE.MeshBasicMaterial({ color: 0xbfe6ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    for (const sx of [-1, 1])
      for (const sy of [-1, 1])
        for (const sz of [-1, 1]) {
          const pod = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), mMetal);
          pod.position.set((sx * bx) / 2, (sy * by) / 2, (sz * bz) / 2);
          this.root.add(pod);
          const puff = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.6, 12, 1, true), rcsMat.clone());
          puff.position.set((sx * bx) / 2 + sx * 0.3, (sy * by) / 2, (sz * bz) / 2);
          puff.rotation.z = (sx * Math.PI) / 2;
          this.rcs.push(puff);
          this.root.add(puff);
        }
    // 太阳翼
    const cells = cellTex();
    const mCell = new THREE.MeshStandardMaterial({ map: cells, roughness: 0.25, metalness: 0.6, envMapIntensity: 1.4 });
    const mBack = new THREE.MeshStandardMaterial({ color: 0x2a2f38, roughness: 0.7, metalness: 0.2 });
    for (const side of [1, -1]) {
      const wing = new THREE.Group();
      wing.position.set(0, (side * by) / 2, 0);
      const yoke = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.6, 8), mMetal);
      yoke.position.y = side * 0.3;
      wing.add(yoke);
      const ps: THREE.Mesh[] = [];
      for (let k = 0; k < 3; k++) {
        const p = new THREE.Mesh(new THREE.BoxGeometry(wingWidth, wingLength / 3 - 0.04, 0.035), [mBack, mBack, mBack, mBack, mBack, mCell]);
        wing.add(p);
        ps.push(p);
      }
      this.wings.push(wing);
      this.panels.push(ps);
      this.root.add(wing);
    }
    // 矢量
    const mk = (name: string, color: number, len: number) => {
      const a = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), len, color, len * 0.12, len * 0.06);
      (a.line.material as THREE.LineBasicMaterial).depthTest = false;
      (a.cone.material as THREE.MeshBasicMaterial).depthTest = false;
      a.renderOrder = 10;
      this.arrows[name] = a;
      this.vectors.add(a);
    };
    const L = Math.max(bx, by, bz) * 2.2;
    mk('sun', 0xffd54a, L * 1.3);
    mk('nadir', 0x5fffc4, L * 1.2);
    mk('mag', 0xb38cff, L);
    mk('thrust', 0xff7a3c, L * 1.4);
    mk('target', 0x4ef2ff, L * 1.4);
    this.root.add(this.vectors);
    const ax = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
    [0xff5e78, 0x5fffc4, 0x4c9dff].forEach((c, i) => {
      const a = new THREE.ArrowHelper(ax[i], new THREE.Vector3(), L * 0.8, c, L * 0.1, L * 0.05);
      (a.line.material as THREE.LineBasicMaterial).depthTest = false;
      a.renderOrder = 10;
      this.axes.add(a);
    });
    this.root.add(this.axes);
  }

  /** deploy∈[0,1]，sada 弧度 */
  setDeploy(deploy: number, sada: number) {
    const [, by] = this.bus;
    const seg = this.wingLen / 3;
    this.wings.forEach((w, i) => {
      const side = i === 0 ? 1 : -1;
      w.rotation.y = sada;
      const d = THREE.MathUtils.smoothstep(deploy, 0, 1);
      this.panels[i].forEach((p, k) => {
        // 收拢：三块面板叠放贴在侧壁；展开：沿 ±Y 依次拉直
        const folded = new THREE.Vector3(0, side * (0.08 + k * 0.05), 0);
        const open = new THREE.Vector3(0, side * (0.6 + seg * (k + 0.5)), 0);
        p.position.lerpVectors(folded, open, d);
        p.rotation.set(((1 - d) * Math.PI) / 2 * (k % 2 === 0 ? 1 : -1), 0, 0);
        if (d < 0.02) p.position.y = side * (0.05 + k * 0.045), p.rotation.x = Math.PI / 2;
      });
      w.children[0].visible = d > 0.05;
      void by;
    });
  }

  setThrust(burning: boolean, rcs: Vec3 | null, t: number) {
    this.plumeMat.opacity = burning ? 0.55 + 0.15 * Math.sin(t * 40) : 0;
    this.plume.visible = burning;
    const mag = rcs ? Math.hypot(rcs[0], rcs[1], rcs[2]) : 0;
    this.rcs.forEach((p, i) => {
      const on = mag > 0.05 && ((i + Math.floor(t * 12)) % 3 === 0);
      (p.material as THREE.MeshBasicMaterial).opacity = on ? 0.7 : 0;
    });
  }

  setVector(name: string, dirBody: Vec3 | null) {
    const a = this.arrows[name];
    if (!a) return;
    if (!dirBody) {
      a.visible = false;
      return;
    }
    a.visible = true;
    a.setDirection(new THREE.Vector3(dirBody[0], dirBody[1], dirBody[2]).normalize());
  }
}
