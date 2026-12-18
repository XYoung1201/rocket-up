/**
 * 发射场：以发射点为原点的高精度地表球冠（采样地球昼图 + 细节噪声，避免远距离浮点抖动）+ 发射工位
 * （导流槽、发射台、勤务塔 + 摆杆、避雷塔、贮罐、水塔）。全部在 ECEF 局部系建模，随地球自转。
 */
import * as THREE from 'three';
import { DIGITAL_GLSL } from './digital';
import { geodeticToEcef, enuBasis, DEG } from '@rocket-up/core';

const ecefToSceneAxes = (v: number[]) => new THREE.Vector3(v[0], v[2], -v[1]);

export class LaunchSite {
  frame = new THREE.Group(); // ECEF 局部（km），随地球旋转
  enu = new THREE.Group(); // 工位局部系（m）：x 东、y 天、z 南
  ground: THREE.Mesh;
  arms: THREE.Group[] = [];
  beacons: THREE.Mesh[] = [];
  padEcef: number[];
  uniforms: Record<string, THREE.IUniform>;

  constructor(lat: number, lon: number, alt: number, rocketHeight: number, rocketRadius: number, landMask: THREE.Texture | null) {
    this.padEcef = geodeticToEcef(lat * DEG, lon * DEG, alt + 0.5);
    // ---------- 地表球冠 ----------
    const N = 160, span = 0.45; // ±0.45°
    const pos: number[] = [], uv: number[] = [], nor: number[] = [], loc: number[] = [], idx: number[] = [];
    for (let i = 0; i <= N; i++)
      for (let j = 0; j <= N; j++) {
        const la = lat + (i / N - 0.5) * 2 * span;
        const lo = lon + ((j / N - 0.5) * 2 * span) / Math.cos(lat * DEG);
        const e = geodeticToEcef(la * DEG, lo * DEG, alt - 8);
        const p = ecefToSceneAxes([(e[0] - this.padEcef[0]) / 1000, (e[1] - this.padEcef[1]) / 1000, (e[2] - this.padEcef[2]) / 1000]);
        pos.push(p.x, p.y, p.z);
        const u = enuBasis(la * DEG, lo * DEG).u;
        const n = ecefToSceneAxes(u);
        nor.push(n.x, n.y, n.z);
        uv.push((lo + 180) / 360, (la + 90) / 180);
        loc.push(p.x * 1000, p.z * 1000);
      }
    for (let i = 0; i < N; i++)
      for (let j = 0; j < N; j++) {
        const a = i * (N + 1) + j, b = a + 1, c = a + N + 1, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('loc', new THREE.Float32BufferAttribute(loc, 2));
    g.setIndex(idx);
    this.uniforms = { landMask: { value: landMask }, sunDir: { value: new THREE.Vector3(0, 1, 0) }, fade: { value: 1 } };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      vertexShader: `#include <common>
        #include <logdepthbuf_pars_vertex>
        attribute vec2 loc; varying vec2 vUv; varying vec2 vLoc; varying vec3 vN;
        void main(){ vUv = uv; vLoc = loc; vN = normalize(mat3(modelMatrix)*normal); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: `#include <logdepthbuf_pars_fragment>
        ${DIGITAL_GLSL}
        uniform vec3 sunDir; uniform float fade; varying vec2 vUv; varying vec2 vLoc; varying vec3 vN;
        void main(){
          #include <logdepthbuf_fragment>
          float ndl = dot(normalize(vN), sunDir);
          vec2 ll = vec2(vUv.x * 360.0 - 180.0, vUv.y * 180.0 - 90.0);
          float footprint = max(fwidth(ll.y), 1e-7);
          vec3 col = digitalSurface(ll, footprint, ndl);
          float L = smoothstep(-0.06, 0.28, ndl);
          // 发射工位：场坪、导流槽方向道路，以发光轮廓线表达
          float d = length(vLoc);
          float fp = max(fwidth(d), 1e-3);
          float pad = 1.0 - smoothstep(180.0 - fp, 180.0 + fp, d);
          float ring = 1.0 - smoothstep(0.0, fp * 1.5 + 0.6, abs(d - 180.0));
          float ring2 = 1.0 - smoothstep(0.0, fp * 1.5 + 0.4, abs(d - 420.0));
          float rx = abs(vLoc.x + 0.35 * vLoc.y);
          float road = (1.0 - smoothstep(5.0, 5.0 + fp * 2.0, rx)) * step(180.0, d) * (1.0 - smoothstep(2500.0, 2600.0, d));
          float roadEdge = (1.0 - smoothstep(0.0, fp * 1.5 + 0.3, abs(rx - 5.0))) * step(180.0, d) * (1.0 - smoothstep(2500.0, 2600.0, d));
          vec2 gq = abs(fract(vLoc / 20.0 + 0.5) - 0.5) * 20.0;
          float grid = (1.0 - smoothstep(0.0, fp * 1.2 + 0.15, min(gq.x, gq.y))) * pad;
          col = mix(col, vec3(0.03, 0.06, 0.09) * (0.5 + 0.8 * L), max(pad, road * 0.9));
          col += vec3(0.30, 0.90, 1.0) * (ring * 0.8 + roadEdge * 0.5 + ring2 * 0.25) + vec3(0.2, 0.6, 0.85) * grid * 0.18;
          gl_FragColor = vec4(col, fade);
          #include <colorspace_fragment>
        }`,
    });
    this.ground = new THREE.Mesh(g, mat);
    this.ground.renderOrder = -1;
    this.frame.add(this.ground);

    // ---------- 工位局部系 ----------
    const b = enuBasis(lat * DEG, lon * DEG);
    const E = ecefToSceneAxes(b.e), U = ecefToSceneAxes(b.u), S = ecefToSceneAxes(b.n).negate();
    const m = new THREE.Matrix4().makeBasis(E, U, S);
    this.enu.quaternion.setFromRotationMatrix(m);
    this.enu.scale.setScalar(0.001);
    this.frame.add(this.enu);
    this.buildPad(rocketHeight, rocketRadius);
  }

  private buildPad(H: number, rr: number) {
    const conc = new THREE.MeshStandardMaterial({ color: 0x8d8f93, roughness: 0.92 });
    const concD = new THREE.MeshStandardMaterial({ color: 0x5b5d61, roughness: 0.95 });
    const steel = new THREE.MeshStandardMaterial({ color: 0x9aa3ae, roughness: 0.45, metalness: 0.8 });
    const red = new THREE.MeshStandardMaterial({ color: 0xc8352f, roughness: 0.55, metalness: 0.4 });
    const white = new THREE.MeshStandardMaterial({ color: 0xe9ecef, roughness: 0.6 });
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, ry = 0) => {
      const o = new THREE.Mesh(geo, mat);
      o.position.set(x, y, z);
      o.rotation.y = ry;
      o.castShadow = o.receiveShadow = true;
      this.enu.add(o);
      return o;
    };
    // 八边形场坪
    add(new THREE.CylinderGeometry(150, 160, 2, 8), conc, 0, -9, 0, Math.PI / 8);
    // 导流槽（两向）
    add(new THREE.BoxGeometry(14, 1, 120), concD, 0, -7.9, 30);
    add(new THREE.BoxGeometry(14, 6, 6), concD, 0, -11, 0);
    // 发射台
    const tbl = rr * 2 + 6;
    add(new THREE.BoxGeometry(tbl, 1.6, tbl), steel, 0, -0.8, 0);
    for (const sx of [-1, 1])
      for (const sz of [-1, 1]) add(new THREE.BoxGeometry(1.6, 7, 1.6), concD, (sx * tbl) / 2.4, -5, (sz * tbl) / 2.4);
    // 勤务塔：桁架
    const tx = -(rr + 9);
    const towerH = H * 1.18;
    const tw = 9;
    const tower = new THREE.Group();
    tower.position.set(tx, -8, 0);
    this.enu.add(tower);
    const beam = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, mat: THREE.Material) => {
      const a = new THREE.Vector3(x1, y1, z1), bb = new THREE.Vector3(x2, y2, z2);
      const len = a.distanceTo(bb);
      const c = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 6), mat);
      c.position.copy(a).add(bb).multiplyScalar(0.5);
      c.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), bb.clone().sub(a).normalize());
      tower.add(c);
    };
    for (const cx of [-tw / 2, tw / 2]) for (const cz of [-tw / 2, tw / 2]) beam(cx, 0, cz, cx, towerH, cz, 0.35, red);
    const levels = Math.floor(towerH / 6);
    for (let k = 0; k <= levels; k++) {
      const y = k * 6;
      beam(-tw / 2, y, -tw / 2, tw / 2, y, -tw / 2, 0.18, red);
      beam(-tw / 2, y, tw / 2, tw / 2, y, tw / 2, 0.18, red);
      beam(-tw / 2, y, -tw / 2, -tw / 2, y, tw / 2, 0.18, red);
      beam(tw / 2, y, -tw / 2, tw / 2, y, tw / 2, 0.18, red);
      if (k < levels) {
        beam(-tw / 2, y, -tw / 2, tw / 2, y + 6, -tw / 2, 0.12, steel);
        beam(-tw / 2, y, tw / 2, tw / 2, y + 6, tw / 2, 0.12, steel);
        beam(-tw / 2, y, -tw / 2, -tw / 2, y + 6, tw / 2, 0.12, steel);
      }
      if (k % 3 === 2) {
        const pl = new THREE.Mesh(new THREE.BoxGeometry(tw + 2, 0.4, tw + 2), steel);
        pl.position.y = y;
        tower.add(pl);
      }
    }
    const crane = new THREE.Mesh(new THREE.BoxGeometry(18, 1.2, 1.2), red);
    crane.position.set(5, towerH + 1, 0);
    tower.add(crane);
    // 摆杆（倒计时摆开）
    for (const fy of [0.35, 0.62, 0.86]) {
      const pivot = new THREE.Group();
      pivot.position.set(tx + tw / 2, H * fy - 0.5, tw / 2 - 1);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(-tx - tw / 2 - rr + 0.3, 1.4, 2.2), steel);
      arm.position.x = (-tx - tw / 2 - rr) / 2;
      pivot.add(arm);
      this.enu.add(pivot);
      this.arms.push(pivot);
    }
    // 避雷塔
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2 + 0.12;
      const x = Math.cos(a) * 110, z = Math.sin(a) * 110;
      add(new THREE.CylinderGeometry(0.6, 1.8, H * 1.45, 8), white, x, -8 + (H * 1.45) / 2, z);
      const bcn = add(new THREE.SphereGeometry(1.2, 12, 8), new THREE.MeshBasicMaterial({ color: 0xff2a2a }), x, -8 + H * 1.45 + 1, z);
      this.beacons.push(bcn);
    }
    // 贮罐区与水塔
    for (let k = 0; k < 3; k++) add(new THREE.SphereGeometry(9, 24, 16), white, 210 + k * 26, 1, -120);
    add(new THREE.CylinderGeometry(9, 9, 32, 24), white, -170, 8, 140);
    add(new THREE.CylinderGeometry(14, 14, 4, 24), white, -170, 26, 140);
    // 总装厂房
    add(new THREE.BoxGeometry(80, 70, 60), new THREE.MeshStandardMaterial({ color: 0xdfe3e8, roughness: 0.7 }), -420, 27, -260);
  }

  update(earthCenter: THREE.Vector3, gmst: number, sunDirScene: THREE.Vector3, met: number, camAlt: number) {
    // 局部 ECEF → 场景：先绕 y 旋转 gmst，再平移到发射点
    const rot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), gmst);
    const p = ecefToSceneAxes(this.padEcef).multiplyScalar(0.001).applyQuaternion(rot).add(earthCenter);
    this.frame.position.copy(p);
    this.frame.quaternion.copy(rot);
    this.uniforms.sunDir.value.copy(sunDirScene);
    this.uniforms.fade.value = 1 - THREE.MathUtils.smoothstep(camAlt, 120, 400);
    this.frame.visible = camAlt < 420;
    const swing = THREE.MathUtils.clamp((met + 10) / 6, 0, 1);
    this.arms.forEach((a, i) => (a.rotation.y = -swing * (1.25 - i * 0.12)));
    const blink = Math.sin(performance.now() / 300) > 0.2;
    this.beacons.forEach((b) => (b.visible = blink));
  }
}
