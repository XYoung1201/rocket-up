/** 冷气姿控喷流：短促、发白的低温气柱，阀门开闭带平滑包络。 */
import * as T from 'three';
import { noiseMap } from './noise';

const RCS_GAS_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform float uTime;
uniform float uSeed;
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewPos;
void main() {
vUv = uv;
float ang = vUv.x * 6.2831;
float tt = vUv.y;
float wob = sin(tt * 7.0 - uTime * 46.0 + uSeed * 6.2831 + ang * 2.0) * 0.05 * tt
          + sin(tt * 13.0 + uTime * 60.0 + uSeed * 11.0 - ang * 3.0) * 0.028 * tt * tt;
vec3 p = position;
p.xz *= 1.0 + wob;
p.x += sin(tt * 5.0 - uTime * 35.0 + uSeed * 4.0) * 0.018 * tt * tt;
p.z += cos(tt * 4.3 + uTime * 32.0 + uSeed * 7.0) * 0.018 * tt * tt;
vec4 mv = modelViewMatrix * vec4(p, 1.0);
vViewPos = mv.xyz;
vNormalV = normalize(normalMatrix * normal);
gl_Position = projectionMatrix * mv;
#include <logdepthbuf_vertex>
}`;

const RCS_GAS_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uColor0;
uniform vec3 uColor1;
uniform vec3 uColor2;
uniform float uPower;
uniform float uTime;
uniform float uSeed;
uniform float uBaseAlpha;
uniform float uTailPow;
uniform float uShock;
uniform float uTurb;
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewPos;
float hash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float noise(vec3 p) {
vec3 i = floor(p);
vec3 f = fract(p);
f = f * f * (3.0 - 2.0 * f);
return mix(
  mix(mix(hash(i), hash(i + vec3(1.0, 0.0, 0.0)), f.x), mix(hash(i + vec3(0.0, 1.0, 0.0)), hash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
  mix(mix(hash(i + vec3(0.0, 0.0, 1.0)), hash(i + vec3(1.0, 0.0, 1.0)), f.x), mix(hash(i + vec3(0.0, 1.0, 1.0)), hash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
  f.z
);
}
void main() {
#include <logdepthbuf_fragment>
float t = clamp(vUv.y, 0.0, 1.0);
vec3 N = normalize(vNormalV);
vec3 V = normalize(-vViewPos);
// 径向投影厚度：正对镜头处最实，轮廓边缘自然淡出，没有硬边
float radial = pow(clamp(abs(dot(N, V)), 0.0, 1.0), 1.35);
float rise = smoothstep(0.0, 0.035, t);
float tail = pow(max(0.0, 1.0 - t), uTailPow);
// 云团湍流：沿流向高速滚动、逐团明暗断续（不是均匀渐隐的锥面）
float ang = vUv.x * 6.28318;
vec3 q = vec3(t * 5.6 - uTime * 25.0 + uSeed * 9.0, cos(ang) * 1.15, sin(ang) * 1.15);
float n = noise(q) * 0.64 + noise(q * 2.35 + 7.1) * 0.36;
float clump = smoothstep(0.22, 0.78, n);
float turb = mix(1.0, 0.10 + 1.75 * clump, uTurb);
// 绕轴高速细丝条纹，增强喷流方向感
float streak = 1.0 + uTurb * 0.32 * sin(ang * 5.0 + t * 9.0 - uTime * 38.0 + n * 5.0 + uSeed * 13.0);
// 近喷口弱激波胞格：沿轴向交替明暗节，向下游快速衰减
float shock = 1.0 + uShock * 2.4 * sin(t * 38.0 - uTime * 10.0 + uSeed * 5.0) * exp(-t * 6.0);
// 冷气色温：喷口纯白 → 淡冰蓝白中段 → 远段淡蓝（无暖色火焰）
vec3 col = mix(uColor0, uColor1, smoothstep(0.0, 0.26, t));
col = mix(col, uColor2, smoothstep(0.32, 0.95, t) * 0.52);
float a = rise * tail * radial * turb * streak * shock * uBaseAlpha * (0.55 + 0.55 * uPower);
// 喷口根部纯白亮核，越靠出口越亮
float hot = exp(-t * 9.0) * 0.35 * uBaseAlpha;
col += vec3(0.94, 0.97, 1.0) * hot * 1.9;
gl_FragColor = vec4(col * (0.95 + 0.4 * uPower), clamp(a, 0.0, 1.0));
}`;

interface Gas {
  core: number;
  mid: number;
  tail: number;
  baseAlpha: number;
  tailPow: number;
  shock: number;
  turb: number;
}

function gasMaterial(o: Gas) {
  return new T.ShaderMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: T.DoubleSide,
    blending: T.AdditiveBlending,
    uniforms: {
      uColor0: { value: new T.Color(o.core) },
      uColor1: { value: new T.Color(o.mid) },
      uColor2: { value: new T.Color(o.tail) },
      uPower: { value: 1 },
      uTime: { value: 0 },
      uSeed: { value: 0 },
      uBaseAlpha: { value: o.baseAlpha },
      uTailPow: { value: o.tailPow },
      uShock: { value: o.shock },
      uTurb: { value: o.turb }
    },
    vertexShader: RCS_GAS_VERT,
    fragmentShader: RCS_GAS_FRAG
  });
}

function plumeGeometry(exitR: number) {
  const pts = [];
  const n = 30;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const r = exitR * (1 + 0.45 * Math.pow(t, 0.5) + 3 * Math.pow(t, 2));
    pts.push(new T.Vector2(r, -t));
  }
  return new T.LatheGeometry(pts, 36);
}

let glowTex: T.CanvasTexture | null = null;

function whiteGlowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, "rgba(255,255,255,.96)");
  grd.addColorStop(0.26, "rgba(238,247,255,.52)");
  grd.addColorStop(0.58, "rgba(206,231,255,.12)");
  grd.addColorStop(1, "rgba(190,220,255,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  glowTex = new T.CanvasTexture(c);
  glowTex.colorSpace = T.SRGBColorSpace;
  return glowTex;
}

export class ColdGasJet {
  group = new T.Group();
  private outerMat: T.ShaderMaterial;
  private coreMat: T.ShaderMaterial;
  private glowMat: T.SpriteMaterial;
  private outer: T.Mesh;
  private core: T.Mesh;
  private glow: T.Sprite;
  private power = 0;
  private length: number;
  private exitR: number;
  private phase: number;
  constructor(exitR: number, length: number, seed: number) {
    this.length = length;
    this.exitR = exitR;
    this.phase = seed * 11;
    const geometry = plumeGeometry(exitR);
    this.outerMat = gasMaterial({ core: 16186367, mid: 14544639, tail: 12573951, baseAlpha: 0.34, tailPow: 1.9, shock: 0.15, turb: 0.72 });
    this.coreMat = gasMaterial({ core: 16777215, mid: 15792383, tail: 13953791, baseAlpha: 0.62, tailPow: 2.35, shock: 0.4, turb: 0.42 });
    this.outerMat.uniforms.uSeed.value = seed * 0.371 + 0.17;
    this.coreMat.uniforms.uSeed.value = seed * 0.371 + 0.23;
    this.outer = new T.Mesh(geometry, this.outerMat);
    this.outer.renderOrder = 4;
    this.outer.frustumCulled = false;
    this.core = new T.Mesh(geometry, this.coreMat);
    this.core.renderOrder = 5;
    this.core.frustumCulled = false;
    this.glowMat = new T.SpriteMaterial({
      map: whiteGlowTexture(),
      color: 15398143,
      transparent: true,
      opacity: 0,
      depthTest: true,
      depthWrite: false,
      blending: T.AdditiveBlending
    });
    this.glow = new T.Sprite(this.glowMat);
    this.glow.renderOrder = 6;
    this.glow.position.set(0, 0, 0);
    this.glow.visible = false;
    this.group.add(this.outer, this.core, this.glow);
    this.group.visible = false;
  }
  /** 设置当前喷管推力比例（0..1）；以较快的平滑包络模拟阀门开启/关闭，避免单帧闪烁。 */
  setLevel(level: number, t: number, dt = 0.016) {
    const target = T.MathUtils.clamp(level, 0, 1);
    const step = Math.max(1e-3, Math.min(dt, 0.06));
    const k = 1 - Math.exp(-step * (target > this.power ? 24 : 12));
    this.power += (target - this.power) * k;
    const vis = this.power > 0.012;
    this.group.visible = vis;
    if (!vis) return;
    const f1 = 0.5 + 0.5 * Math.sin(t * 96 + this.phase);
    const f2 = 0.5 + 0.5 * Math.sin(t * 154 + this.phase * 2.7);
    const flick = 0.85 + 0.09 * f1 + 0.06 * f2;
    const lpf = 0.52 + 0.48 * this.power;
    const lenOuter = this.length * (0.78 + 0.22 * flick) * lpf;
    const lenCore = this.length * (0.36 + 0.14 * flick) * lpf;
    this.outer.visible = true;
    this.outer.scale.set(0.96, lenOuter, 0.96);
    this.core.visible = true;
    this.core.scale.set(0.54, lenCore, 0.54);
    const uPow = (0.62 + 0.38 * this.power) * (0.78 + 0.22 * flick);
    for (const m2 of [this.outerMat, this.coreMat]) {
      m2.uniforms.uTime.value = t;
      m2.uniforms.uPower.value = uPow;
    }
    this.glow.visible = true;
    const gs = this.exitR * 3 * (0.78 + 0.3 * flick) * (0.65 + 0.35 * this.power);
    this.glow.scale.set(gs, gs, 1);
    this.glowMat.opacity = Math.min(1, this.power * (0.42 + 0.2 * flick));
  }
}
