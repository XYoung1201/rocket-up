/**
 * 地球（昼夜着色 / 海洋镜面反射 / 夜间灯光 / 大气辉光 / 云层）、天空穹顶（低空蓝天渐隐）、星空、太阳、月球。
 */
import * as THREE from 'three';
import { DIGITAL_GLSL } from './digital';
import { Lensflare, LensflareElement } from 'three/examples/jsm/objects/Lensflare.js';
import { canvasTex, rand, KM } from './util';

const R = 6378.137;
const FLAT = 1 - 1 / 298.257223563;

const LOGDEPTH_V = `#include <common>
#include <logdepthbuf_pars_vertex>`;
const LOGDEPTH_F = `#include <logdepthbuf_pars_fragment>`;

export class EarthSystem {
  group = new THREE.Group(); // 随地球自转（ECEF）
  earth: THREE.Mesh;
  atmo: THREE.Mesh;
  sky: THREE.Mesh;
  stars: THREE.Points;
  sun = new THREE.Group();
  moon: THREE.Mesh;
  sunLight: THREE.DirectionalLight;
  fill: THREE.HemisphereLight;
  earthUniforms: Record<string, THREE.IUniform>;
  atmoUniforms: Record<string, THREE.IUniform>;
  skyUniforms: Record<string, THREE.IUniform>;
  ready: Promise<void>;

  constructor(private scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    const loader = new THREE.TextureLoader();
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const load = (url: string, srgb = true) =>
      new Promise<THREE.Texture>((res) =>
        loader.load(url, (t) => {
          if (srgb) t.colorSpace = THREE.SRGBColorSpace;
          t.anisotropy = maxAniso;
          t.generateMipmaps = true;
          t.minFilter = THREE.LinearMipmapLinearFilter;
          res(t);
        }),
      );

    // ---------- 地表 ----------
    this.earthUniforms = {
      landMask: { value: null },
      sunDir: { value: new THREE.Vector3(1, 0, 0) },
      camPos: { value: new THREE.Vector3() },
    };
    const earthMat = new THREE.ShaderMaterial({
      uniforms: this.earthUniforms,
      vertexShader: `${LOGDEPTH_V}
        varying vec2 vUv; varying vec3 vN; varying vec3 vW;
        void main(){
          vUv = uv;
          vN = normalize(mat3(modelMatrix) * normal);
          vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: `${LOGDEPTH_F}
        ${DIGITAL_GLSL}
        uniform vec3 sunDir; uniform vec3 camPos;
        varying vec2 vUv; varying vec3 vN; varying vec3 vW;
        void main(){
          #include <logdepthbuf_fragment>
          vec3 n = normalize(vN);
          vec3 v = normalize(camPos - vW);
          float ndl = dot(n, sunDir);
          vec2 ll = vec2(vUv.x * 360.0 - 180.0, vUv.y * 180.0 - 90.0);
          float footprint = max(fwidth(ll.y), 1e-6);
          vec3 col = digitalSurface(ll, footprint, ndl);
          // 海面太阳闪烁（克制）
          float m = texture2D(landMask, vUv).r;
          vec3 h = normalize(sunDir + v);
          col += vec3(0.55, 0.85, 1.0) * pow(max(dot(n, h), 0.0), 900.0) * 0.25 * (1.0 - smoothstep(0.3, 0.6, m)) * step(0.0, ndl);
          // 大气边缘
          // 仅在地球边缘（远景）出现的薄层辉光，近地视角不叠加雾化
          float fres = pow(1.0 - max(dot(n, v), 0.0), 8.0);
          float far = smoothstep(800.0, 6000.0, length(camPos - vW));
          col += vec3(0.20, 0.55, 1.0) * fres * smoothstep(-0.2, 0.5, ndl) * 0.35 * far;
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    const geo = new THREE.SphereGeometry(R, 384, 192);
    this.earth = new THREE.Mesh(geo, earthMat);
    this.earth.scale.set(1, FLAT, 1);
    this.group.add(this.earth);

    // ---------- 大气辉光外壳 ----------
    this.atmoUniforms = { sunDir: this.earthUniforms.sunDir, camPos: this.earthUniforms.camPos, earthCenter: { value: new THREE.Vector3() } };
    const atmoMat = new THREE.ShaderMaterial({
      uniforms: this.atmoUniforms,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: `${LOGDEPTH_V}
        varying vec3 vW; varying vec3 vN;
        void main(){ vN = normalize(mat3(modelMatrix)*normal); vec4 w = modelMatrix*vec4(position,1.0); vW = w.xyz;
          gl_Position = projectionMatrix*viewMatrix*w;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: `${LOGDEPTH_F}
        uniform vec3 sunDir; uniform vec3 camPos; uniform vec3 earthCenter;
        varying vec3 vW; varying vec3 vN;
        void main(){
          #include <logdepthbuf_fragment>
          vec3 v = normalize(vW - camPos);
          vec3 up = normalize(vW - earthCenter);
          // 视线与壳层切向程度 → 光学厚度
          float rim = 1.0 - abs(dot(v, up));
          float k = pow(rim, 5.0);
          float ndl = dot(up, sunDir);
          float day = smoothstep(-0.35, 0.25, ndl);
          vec3 col = mix(vec3(1.0, 0.45, 0.15), vec3(0.32, 0.62, 1.0), smoothstep(-0.1, 0.35, ndl));
          gl_FragColor = vec4(col * k * day * 1.6, 1.0);
        }`,
    });
    this.atmo = new THREE.Mesh(new THREE.SphereGeometry(R + 95, 192, 96), atmoMat);
    this.atmo.scale.set(1, FLAT, 1);
    scene.add(this.atmo);

    // ---------- 低空天空穹顶（随高度淡出） ----------
    this.skyUniforms = { sunDir: this.earthUniforms.sunDir, up: { value: new THREE.Vector3(0, 1, 0) }, alpha: { value: 1 }, alt: { value: 0 } };
    const skyMat = new THREE.ShaderMaterial({
      uniforms: this.skyUniforms,
      side: THREE.BackSide,
      transparent: false, // 放在不透明队列最先绘制（renderOrder −10），用自定义混合实现淡出
      blending: THREE.CustomBlending,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      depthWrite: false,
      depthTest: false,
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `
        uniform vec3 sunDir; uniform vec3 up; uniform float alpha; uniform float alt; varying vec3 vDir;
        void main(){
          vec3 d = normalize(vDir);
          float h = dot(d, up);
          float sunUp = dot(sunDir, up);
          float dayK = smoothstep(-0.18, 0.15, sunUp);
          // 随高度变稀薄：天顶趋黑，地平线收窄为蓝色光带
          float thin = smoothstep(6.0, 55.0, alt);
          vec3 zen = mix(vec3(0.09, 0.25, 0.58), vec3(0.0), thin);
          vec3 hor = mix(vec3(0.52, 0.68, 0.88), vec3(0.22, 0.42, 0.85), thin);
          float dip = acos(clamp(6378.0 / (6378.0 + max(alt, 0.0)), 0.0, 1.0));
          float hh = h + sin(dip);
          vec3 col = mix(hor, zen, pow(clamp(hh, 0.0, 1.0), mix(0.45, 0.12, thin)));
          float sd = max(dot(d, sunDir), 0.0);
          col += vec3(1.0, 0.85, 0.6) * pow(sd, 18.0) * 0.8 + vec3(1.0,0.95,0.85) * pow(sd, 900.0) * 6.0;
          // 晨昏地平线橙色
          float twi = (1.0 - smoothstep(0.0, 0.25, abs(sunUp))) * pow(1.0 - clamp(h,0.0,1.0), 4.0) * smoothstep(0.2, 1.0, dot(normalize(d - up*h), normalize(sunDir - up*sunUp)));
          col = mix(col * dayK + vec3(0.004,0.008,0.02) * (1.0 - dayK), vec3(1.0, 0.45, 0.18), twi * 0.65);
          // 地平线以下：地表雾色
          col = mix(col, mix(vec3(0.02,0.03,0.05), vec3(0.42,0.52,0.6), dayK), smoothstep(0.0, -0.04, hh));
          // 高空时地平线以下透明，露出真实地表
          float below = smoothstep(0.0, -0.02, hh);
          float a = alpha * mix(1.0, 1.0 - smoothstep(0.3, 4.0, alt), below);
          gl_FragColor = vec4(col, a);
          #include <colorspace_fragment>
        }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), skyMat);
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    scene.add(this.sky);

    // ---------- 星空 ----------
    const N = 14000;
    const pos = new Float32Array(N * 3), col = new Float32Array(N * 3), size = new Float32Array(N);
    const rnd = rand(42);
    for (let i = 0; i < N; i++) {
      // 银河带集中分布
      let u = rnd() * 2 - 1, th = rnd() * Math.PI * 2;
      if (i < N * 0.45) u = (rnd() - 0.5) * 0.35;
      const s = Math.sqrt(1 - u * u);
      const v = new THREE.Vector3(s * Math.cos(th), u, s * Math.sin(th)).applyAxisAngle(new THREE.Vector3(1, 0.2, 0).normalize(), 1.05);
      pos.set([v.x, v.y, v.z], i * 3);
      const t = rnd();
      const c = t < 0.15 ? [1, 0.82, 0.65] : t < 0.35 ? [0.75, 0.85, 1] : [1, 1, 1];
      const b = 0.35 + Math.pow(rnd(), 3) * 1.4;
      col.set([c[0] * b, c[1] * b, c[2] * b], i * 3);
      size[i] = 0.8 + Math.pow(rnd(), 6) * 3.2;
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    sg.setAttribute('color', new THREE.BufferAttribute(col, 3));
    sg.setAttribute('size', new THREE.BufferAttribute(size, 1));
    const starMat = new THREE.ShaderMaterial({
      uniforms: { dim: { value: 1 } },
      transparent: false,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      vertexShader: `attribute float size; attribute vec3 color; varying vec3 vC; uniform float dim;
        void main(){ vC = color * dim; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = size * 1.6; }`,
      fragmentShader: `varying vec3 vC; void main(){ vec2 p = gl_PointCoord - 0.5; float d = length(p); float a = smoothstep(0.5, 0.0, d); gl_FragColor = vec4(vC * a, a); }`,
    });
    this.stars = new THREE.Points(sg, starMat);
    this.stars.renderOrder = -20;
    this.stars.frustumCulled = false;
    scene.add(this.stars);

    // ---------- 太阳 ----------
    const glow = canvasTex(256, 256, (c, w, h) => {
      const g = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.08, 'rgba(255,250,235,1)');
      g.addColorStop(0.2, 'rgba(255,225,170,0.45)');
      g.addColorStop(0.5, 'rgba(255,170,90,0.08)');
      g.addColorStop(1, 'rgba(255,150,60,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, w, h);
    });
    const sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, color: new THREE.Color(1.6, 1.5, 1.3) }));
    sunSprite.scale.setScalar(1);
    this.sun.add(sunSprite);
    const flareTex = canvasTex(128, 128, (c, w, h) => {
      const g = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      g.addColorStop(0, 'rgba(255,255,255,0.9)');
      g.addColorStop(0.3, 'rgba(160,200,255,0.25)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, w, h);
    });
    const ringTex = canvasTex(128, 128, (c, w, h) => {
      c.strokeStyle = 'rgba(140,200,255,0.35)';
      c.lineWidth = 3;
      c.beginPath();
      c.arc(w / 2, h / 2, w * 0.4, 0, Math.PI * 2);
      c.stroke();
    });
    const lf = new Lensflare();
    lf.addElement(new LensflareElement(flareTex, 380, 0, new THREE.Color(1, 0.95, 0.85)));
    lf.addElement(new LensflareElement(ringTex, 90, 0.35));
    lf.addElement(new LensflareElement(flareTex, 50, 0.6, new THREE.Color(0.5, 0.7, 1)));
    lf.addElement(new LensflareElement(ringTex, 140, 0.85));
    lf.addElement(new LensflareElement(flareTex, 70, 1.0, new THREE.Color(0.6, 1, 0.8)));
    this.sun.add(lf);
    scene.add(this.sun);

    this.sunLight = new THREE.DirectionalLight(0xfff4e6, 3.2);
    scene.add(this.sunLight, this.sunLight.target);
    this.fill = new THREE.HemisphereLight(0x5a8cff, 0x0b1020, 0.25);
    scene.add(this.fill);

    // ---------- 月球 ----------
    this.moon = new THREE.Mesh(new THREE.SphereGeometry(1737.4, 96, 48), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 }));
    scene.add(this.moon);
    scene.add(this.group);

    this.ready = Promise.all([load('/textures/land_mask.webp', false), load('/textures/moon.webp')]).then(([mask, moon]) => {
      mask.wrapS = THREE.RepeatWrapping;
      this.earthUniforms.landMask.value = mask;
      (this.moon.material as THREE.MeshStandardMaterial).map = moon;
      (this.moon.material as THREE.MeshStandardMaterial).needsUpdate = true;
    });
  }

  /**
   * @param center 地心在场景中的位置（浮动原点下）
   * @param gmst 格林尼治恒星时
   * @param sunDir 太阳方向（场景系单位向量）
   * @param moonPos 月球场景位置
   * @param camAlt 相机海拔 km
   */
  update(center: THREE.Vector3, gmst: number, sunDir: THREE.Vector3, moonPos: THREE.Vector3, camera: THREE.Camera, camAlt: number, _timeSec: number) {
    this.group.position.copy(center);
    this.group.rotation.set(0, gmst, 0);
    this.atmo.position.copy(center);
    this.atmoUniforms.earthCenter.value.copy(center);
    this.earthUniforms.sunDir.value.copy(sunDir);
    this.earthUniforms.camPos.value.copy(camera.position);
    // 天空穹顶跟随相机
    this.sky.position.copy(camera.position);
    this.sky.scale.setScalar(50);
    const up = camera.position.clone().sub(center).normalize();
    this.skyUniforms.up.value.copy(up);
    const a = 1 - THREE.MathUtils.smoothstep(camAlt, 18, 75);
    this.skyUniforms.alpha.value = a;
    this.skyUniforms.alt.value = camAlt;
    this.sky.visible = a > 0.01;
    // 星空：低空白天被天空遮蔽
    const sunUp = sunDir.dot(up);
    (this.stars.material as THREE.ShaderMaterial).uniforms.dim.value = THREE.MathUtils.lerp(1, 0.03, a * THREE.MathUtils.smoothstep(sunUp, -0.2, 0.1));
    this.stars.position.copy(camera.position);
    this.stars.scale.setScalar(1e6);
    // 太阳 / 光源
    const dist = 4e5;
    this.sun.position.copy(camera.position).addScaledVector(sunDir, dist);
    (this.sun.children[0] as THREE.Sprite).scale.setScalar(dist * 0.055);
    this.sunLight.position.copy(camera.position).addScaledVector(sunDir, 50);
    this.sunLight.target.position.copy(camera.position);
    this.fill.position.copy(up);
    this.fill.intensity = 0.12 + 0.3 * Math.max(0, sunUp) * (1 - THREE.MathUtils.smoothstep(camAlt, 30, 400) * 0.6);
    this.moon.position.copy(moonPos);
  }
}

export { KM };
