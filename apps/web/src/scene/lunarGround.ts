/**
 * 月面：以相机星下点为中心的极坐标网格，直接铺到月平线。高度与坡度来自同一张可平铺的月坑高度图，
 * 按六个尺度叠加，从六十公里的盆地到几米的小坑；坐标取自月固经纬度，低轨、落月和站在月面看到的是同一片地形。
 */
import * as T from 'three';
import type { Vec3 } from '@rocket-up/core';
import { noiseMap } from './noise';
import { KM, rand } from './util';
import { TAU } from './hardware';
import { ease } from './kinematics';

const R = 1737400;
const SIZE = 1024;
/** 各层的平铺尺寸 m、方向与高度系数 */
const LAYERS = [
  { size: 61000, turn: 0.35, gain: 0.3 },
  { size: 9700, turn: 1.9, gain: 0.42 },
  { size: 1450, turn: 4.1, gain: 0.5 },
  { size: 210, turn: 2.7, gain: 0.62 },
  { size: 31, turn: 5.3, gain: 0.7 },
  { size: 4.3, turn: 0.9, gain: 0.55 },
];
const RINGS = 230;
const SECTORS = 224;

let relief: { heights: Float32Array; texture: T.DataTexture } | null = null;

/** 周期性月坑高度图。R 为高度，GB 为两个方向的坡度，A 为新鲜溅射物的反照率。长度均以平铺尺寸为单位。 */
function craterMap() {
  if (relief) return relief;
  const n = SIZE;
  const h = new Float32Array(n * n);
  const ray = new Float32Array(n * n);
  const rnd = rand(19690);
  // 起伏的底面
  for (const [f, amp] of [
    [3, 0.0065],
    [7, 0.0032],
    [17, 0.0013],
    [41, 0.0005],
    [97, 0.0002],
  ] as const) {
    const g = Float32Array.from({ length: f * f }, () => rnd() - 0.5);
    for (let j = 0; j < n; j++) {
      const v = (j * f) / n,
        y = Math.floor(v),
        ty = v - y,
        sy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
      const a = y * f,
        b = ((y + 1) % f) * f;
      for (let i = 0; i < n; i++) {
        const u = (i * f) / n,
          x = Math.floor(u),
          tx = u - x,
          sx = tx * tx * tx * (tx * (tx * 6 - 15) + 10),
          x1 = (x + 1) % f;
        h[j * n + i] += amp * ((1 - sy) * ((1 - sx) * g[a + x] + sx * g[a + x1]) + sy * ((1 - sx) * g[b + x] + sx * g[b + x1]));
      }
    }
  }
  // 撞击坑：数量随半径按幂律增加，从大到小依次叠加，小坑可以落在大坑里。
  const count = 1500;
  for (let k = 0; k < count; k++) {
    const rad = 0.092 * Math.pow((k + 1.4) / 1.4, -0.52);
    const fresh = Math.pow(rnd(), 1.6);
    const cx = rnd() * n,
      cy = rnd() * n;
    const depth = rad * (0.1 + 0.24 * fresh);
    const reach = rad * (1.9 + 1.4 * fresh) * n;
    const wob = [rnd() * TAU, rnd() * TAU, 0.03 + 0.05 * rnd()];
    const x0 = Math.floor(cx - reach),
      x1 = Math.ceil(cx + reach),
      y0 = Math.floor(cy - reach),
      y1 = Math.ceil(cy + reach);
    for (let j = y0; j <= y1; j++)
      for (let i = x0; i <= x1; i++) {
        const dx = i - cx,
          dy = j - cy;
        const ang = Math.atan2(dy, dx);
        const d = Math.hypot(dx, dy) / n / rad / (1 + wob[2] * (Math.sin(ang * 3 + wob[0]) + 0.6 * Math.sin(ang * 5 + wob[1])));
        if (d > reach / n / rad) continue;
        const at = (((j % n) + n) % n) * n + (((i % n) + n) % n);
        const rim = depth * 0.24;
        if (d < 1) {
          // 碗形坑底，坑缘最陡
          const bowl = Math.max(d * d * (0.6 + 0.4 * d * d), rad > 0.05 ? 0.13 : 0);
          h[at] += (depth + rim) * bowl - depth;
        } else {
          const fall = Math.pow(d, -3.4) * (1 - ease(d, reach / n / rad - 0.6, reach / n / rad));
          h[at] += rim * fall;
          if (fresh > 0.72) ray[at] = Math.max(ray[at], (fresh - 0.72) * 3.2 * Math.pow(d, -1.7) * (0.55 + 0.45 * Math.abs(Math.sin(ang * 7 + wob[0]) * Math.sin(ang * 11 + wob[1]))));
        }
      }
  }
  const data = new Uint16Array(n * n * 4);
  const half = T.DataUtils.toHalfFloat;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const at = j * n + i;
      const gx = (h[j * n + ((i + 1) % n)] - h[j * n + ((i + n - 1) % n)]) * n * 0.5;
      const gy = (h[((j + 1) % n) * n + i] - h[((j + n - 1) % n) * n + i]) * n * 0.5;
      data[at * 4] = half(h[at] * 32);
      data[at * 4 + 1] = half(gx);
      data[at * 4 + 2] = half(gy);
      data[at * 4 + 3] = half(Math.min(1, ray[at]));
    }
  const texture = new T.DataTexture(data, n, n, T.RGBAFormat, T.HalfFloatType);
  texture.wrapS = texture.wrapT = T.RepeatWrapping;
  texture.magFilter = T.LinearFilter;
  texture.minFilter = T.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return (relief = { heights: h, texture });
}

const common = /* glsl */ `
uniform sampler2D craters;
uniform vec4 layer[6]; // 中心在该层内的 uv、1/尺寸、高度系数
uniform vec2 turn[6];
uniform vec2 site;
uniform float level;
uniform vec4 origin; // sin φ0, cos φ0, λ0, 东西向比例
varying vec2 ground;
varying float range;
varying vec3 upLocal;
varying float lonRel;
varying float latRel;
vec2 layerUv(int k,vec2 p){
  vec2 t=turn[k];
  return layer[k].xy+vec2(t.x*p.x-t.y*p.y,t.y*p.x+t.x*p.y)*layer[k].z;
}
float settle(vec2 p){
  return mix(1.,smoothstep(16.,420.,distance(p,site)),level);
}`;

const dustVertex = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec2 p;
varying float shell;
uniform float slope;
void main(){
  p=position.xz;
  shell=position.y;
  float r=length(p);
  vec3 q=vec3(p.x,.08+r*(.012+.05*shell)*slope+shell*.25,p.y);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(q,1.);
  #include <logdepthbuf_vertex>
}`;
const dustFragment = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform sampler2D noiseMap;
uniform float time,power,sunny;
varying vec2 p;
varying float shell;
void main(){
  #include <logdepthbuf_fragment>
  float r=length(p);
  float a=atan(p.y,p.x)/6.2831853;
  // 真空中没有空气阻滞，尘粒沿直线高速掠出，只形成放射状条纹，不会翻卷成云。
  float s=texture2D(noiseMap,vec2(a*6.+shell*.37,r*.006-time*1.7)).b;
  float f=texture2D(noiseMap,vec2(a*19.+shell*.61,r*.011-time*2.6)).g;
  float w=texture2D(noiseMap,vec2(a*2.,time*.21+shell*.3)).r;
  float body=smoothstep(.28,.72,s*.55+f*.35+w*.22);
  float fade=smoothstep(1.2,4.5,r)*(1.-smoothstep(16.+36.*power,34.+62.*power,r));
  float alpha=clamp(power*fade*(.2+.95*body)*(.62-.13*shell),0.,.86);
  if(alpha<.004)discard;
  vec3 c=vec3(.56,.535,.5)*(.05+1.25*sunny)*(.8+.45*f);
  gl_FragColor=vec4(c,alpha);
}`;

export interface LunarView {
  /** 月心（场景系 km）与月固系到场景的旋转 */
  center: T.Vector3;
  turn: T.Quaternion;
}

export class LunarGround {
  readonly group = new T.Group();
  /** 相机星下点的当地天顶，场景系 */
  readonly up = new T.Vector3(0, 1, 0);
  readonly site = new T.Group();
  private mesh: T.Mesh;
  private rocks: T.InstancedMesh;
  private dust: T.Mesh<T.BufferGeometry, T.ShaderMaterial>;
  private uniforms = {
    craters: { value: null as T.Texture | null },
    layer: { value: LAYERS.map(() => new T.Vector4()) },
    turn: { value: LAYERS.map((l) => new T.Vector2(Math.cos(l.turn), Math.sin(l.turn))) },
    site: { value: new T.Vector2() },
    level: { value: 0 },
    origin: { value: new T.Vector4() },
    outer: { value: 1000 },
    grainMap: { value: noiseMap },
    toSun: { value: new T.Vector3(0, 1, 0) },
    moonMap: { value: null as T.Texture | null },
    scour: { value: 0 },
  };
  private stretch = 1;
  private home: { lat: number; lon: number } | null = null;
  private rocksAt = '';
  private power = 0;
  private lat0 = 0;
  private lon0 = 0;
  private inv = new T.Quaternion();
  private v = new T.Vector3();

  constructor() {
    const { texture } = craterMap();
    this.uniforms.craters.value = texture;
    const pos = new Float32Array((RINGS + 1) * (SECTORS + 1) * 3);
    const idx: number[] = [];
    for (let i = 0; i <= RINGS; i++)
      for (let j = 0; j <= SECTORS; j++) {
        const k = (i * (SECTORS + 1) + j) * 3;
        // 相邻圈错开半格，减少放射状网格感
        const a = ((j + (i % 2) * 0.5) / SECTORS) * TAU;
        pos[k] = i / RINGS;
        pos[k + 1] = Math.sin(a);
        pos[k + 2] = Math.cos(a);
        if (i < RINGS && j < SECTORS) {
          const p = i * (SECTORS + 1) + j,
            q = p + SECTORS + 1;
          idx.push(p, q, p + 1, p + 1, q, q + 1);
        }
      }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(pos, 3));
    g.setAttribute('normal', new T.BufferAttribute(new Float32Array(pos.length).fill(0), 3));
    g.setIndex(idx);
    const mat = new T.MeshLambertMaterial({ color: 0xffffff, side: T.DoubleSide, fog: false });
    mat.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.uniforms);
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float outer;' + common)
        .replace(
          '#include <beginnormal_vertex>',
          /* glsl */ `
          float k=9.;
          float rho=outer*(exp(k*position.x)-1.)/(exp(k)-1.);
          float th=rho/${R}.;
          float st=sin(th),e=st*position.y,n=st*position.z,c=cos(th);
          // 以小量形式求经纬度差，近处保持厘米级精度。
          float A=c*origin.y-n*origin.x;
          float H=length(vec2(A,e));
          lonRel=atan(e,A);
          latRel=atan(n-origin.x*e*e/(H+A),H*origin.y+(c*origin.x+n*origin.y)*origin.x);
          ground=vec2(lonRel*origin.w,latRel)*${R}.;
          range=rho;
          upLocal=vec3(e,c,-n);
          vec3 objectNormal=upLocal;`,
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          float gap=max(rho*k/${RINGS}.,.02);
          float lift=0.;
          for(int i=0;i<5;i++){
            float lod=log2(max(1.,gap*layer[i].z*${SIZE}.*1.3));
            if(lod<8.)lift+=textureLod(craters,layerUv(i,ground),lod).r/32.*layer[i].w/layer[i].z;
          }
          lift*=settle(ground);
          vec3 transformed=vec3(${R}.*e,-2.*${R}.*pow(sin(th*.5),2.),-${R}.*n)+upLocal*lift;`,
        );
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D grainMap,moonMap;uniform mat3 normalMatrix;uniform vec3 toSun;uniform float scour;\nvec3 bumpy;float sunlit;\n' + common)
        .replace(
          '#include <map_fragment>',
          /* glsl */ `
          vec2 slope=vec2(0.);
          float bright=0.,shadeK=1.;
          vec3 U=normalize(upLocal);
          vec3 E=normalize(vec3(1.,0.,0.)-U*U.x),S=cross(E,U);
          vec3 sunL=vec3(dot(toSun,E),dot(toSun,U),dot(toSun,S));
          vec2 sunXY=vec2(sunL.x,-sunL.z);
          float flatLen=max(1e-4,length(sunXY));
          float rise=sunL.y/flatLen;
          vec2 az=sunXY/flatLen;
          float soften=settle(ground);
          for(int i=0;i<6;i++){
            vec2 uv=layerUv(i,ground);
            float texels=length(fwidth(ground))*layer[i].z*${SIZE}.;
            float seen=1.-smoothstep(45.,220.,texels);
            if(seen<=0.)continue;
            float gain=layer[i].w*seen*(i<3?mix(.45,1.,soften):1.);
            vec4 m=texture2D(craters,uv);
            vec2 t=turn[i];
            slope+=gain*vec2(t.x*m.g+t.y*m.b,-t.y*m.g+t.x*m.b);
            bright+=m.a*seen*(i>3?.5:1.);
            // 沿太阳方向在高度图里步进，得到坑壁和坑缘投下的长影。
            if(rise<1.2&&rise>-.05&&texels<40.){
              vec2 d=vec2(t.x*az.x-t.y*az.y,t.y*az.x+t.x*az.y);
              float h0=m.r/32.*layer[i].w,block=-1.;
              float jitter=.6+.8*texture2D(grainMap,gl_FragCoord.xy/512.).a;
              for(int j=1;j<=9;j++){
                float x=.0011*pow(1.72,float(j))*jitter;
                float hh=textureLod(craters,uv+d*x,max(0.,log2(texels))).r/32.*layer[i].w;
                block=max(block,(hh-h0-x*max(rise,.015))/(x*.09+.0004));
              }
              shadeK*=1.-smoothstep(0.,1.,block)*seen;
            }
          }
          vec2 mapUv=vec2((origin.z+lonRel)/6.2831853+.5,(asin(clamp(origin.x,-1.,1.))+latRel)/3.14159265+.5);
          vec3 tone=texture2D(moonMap,mapUv).rgb;
          float lum=dot(tone,vec3(.33));
          // 全球底图自带阴影，贴近时只取其平均明暗。
          float albedo=mix(.055,.2,smoothstep(.02,.52,lum));
          float g1=texture2D(grainMap,ground*.0021).r,g2=texture2D(grainMap,ground*.037).g,g3=texture2D(grainMap,ground*.61).b,g4=texture2D(grainMap,ground*5.3).a;
          float closeUp=1.-smoothstep(20.,160.,length(vViewPosition)*1000.);
          albedo*=.82+.36*g1+.14*(g2-.5)+closeUp*(.3*(g3-.5)+.24*(g4-.5));
          albedo*=1.+.75*min(bright,1.);
          float blast=scour*(1.-smoothstep(3.,19.,distance(ground,site)*(1.+.5*(g2-.5))));
          albedo*=1.+.28*blast;
          slope*=1.-.55*blast;
          slope+=closeUp*.34*(vec2(texture2D(grainMap,ground*.61+.13).b,texture2D(grainMap,ground*.61+.57).b)-.5);
          bumpy=normalize(U-E*slope.x+S*slope.y);
          // 月壤近似 Lommel–Seeliger 反射：没有临边昏暗，背光回视方向更亮。
          vec3 V=normalize(vViewPosition);
          vec3 Nv=normalize(normalMatrix*bumpy);
          float mu=max(.04,dot(Nv,V)),mu0=max(.0,dot(bumpy,toSun));
          float phase=dot(V,normalize(normalMatrix*toSun));
          sunlit=shadeK*smoothstep(-.012,.02,sunL.y);
          float ls=3.1/(mu+mu0+.09)*(.62+.62*pow(max(0.,phase*.5+.5),3.));
          diffuseColor.rgb=mix(tone/max(.05,lum),vec3(1.,.972,.925),.6)*albedo*ls*sunlit;`,
        )
        .replace('#include <normal_fragment_begin>', 'vec3 normal=normalize(normalMatrix*bumpy);vec3 nonPerturbedNormal=normal;float faceDirection=1.;')
        .replace('#include <normal_fragment_maps>', '');
    };
    this.mesh = new T.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = -900;
    this.mesh.scale.setScalar(KM);
    const stone = new T.IcosahedronGeometry(1, 2);
    const sp = stone.attributes.position as T.BufferAttribute;
    const lump = (x: number, y: number, z: number) => 1 + 0.2 * Math.sin(x * 3.1 + 1) * Math.cos(z * 2.7) + 0.14 * Math.sin(y * 5.3 + x * 2.2) + 0.06 * Math.sin(z * 11 + y * 7);
    for (let i = 0; i < sp.count; i++) {
      const [x, y, z] = [sp.getX(i), sp.getY(i), sp.getZ(i)];
      const k = lump(x, y, z);
      sp.setXYZ(i, x * k, y * k, z * k);
    }
    stone.computeVertexNormals();
    this.rocks = new T.InstancedMesh(stone, new T.MeshStandardMaterial({ color: 0x77736d, roughness: 0.97, metalness: 0, fog: false, envMapIntensity: 0.12 }), 420);
    this.rocks.castShadow = this.rocks.receiveShadow = true;
    this.rocks.frustumCulled = false;
    const pts: number[] = [],
      ids: number[] = [];
    for (let s = 0; s < 4; s++)
      for (let i = 0; i <= 26; i++)
        for (let j = 0; j <= 72; j++) {
          const r = 0.8 + 96 * (i / 26) ** 1.7,
            a = (j / 72) * TAU;
          const at = pts.length / 3;
          pts.push(Math.cos(a) * r, s, Math.sin(a) * r);
          if (i < 26 && j < 72) ids.push(at, at + 73, at + 1, at + 1, at + 73, at + 74);
        }
    const dg = new T.BufferGeometry();
    dg.setAttribute('position', new T.Float32BufferAttribute(pts, 3));
    dg.setIndex(ids);
    this.dust = new T.Mesh(
      dg,
      new T.ShaderMaterial({
        uniforms: { noiseMap: { value: noiseMap }, time: { value: 0 }, power: { value: 0 }, sunny: { value: 1 }, slope: { value: 1 } },
        vertexShader: dustVertex,
        fragmentShader: dustFragment,
        transparent: true,
        depthWrite: false,
        side: T.DoubleSide,
      }),
    );
    this.dust.frustumCulled = false;
    this.dust.renderOrder = 6;
    this.dust.visible = false;
    this.site.scale.setScalar(KM);
    this.site.add(this.rocks, this.dust);
    this.group.add(this.mesh, this.site);
    this.group.visible = false;
  }

  setMap(map: T.Texture | null) {
    this.uniforms.moonMap.value = map;
  }

  reset() {
    this.home = null;
    this.rocksAt = '';
    this.power = 0;
    this.uniforms.scour.value = 0;
    this.uniforms.level.value = 0;
    this.group.visible = false;
  }

  /** 着陆区周围逐渐过渡到平坦月面，与物理模型的触月高度一致。 */
  setHome(lat: number, lon: number, level: number) {
    this.home = { lat, lon };
    this.uniforms.level.value = level;
  }

  /** 某点（弧度）的月面起伏 m，与着色器使用同一张高度图 */
  heightAt(lat: number, lon: number) {
    const x = wrap(lon - this.lon0) * this.stretch * R,
      y = (lat - this.lat0) * R;
    const { heights } = craterMap();
    let z = 0;
    for (let i = 0; i < 5; i++) {
      const L = this.uniforms.layer.value[i],
        t = this.uniforms.turn.value[i];
      const u = (L.x + (t.x * x - t.y * y) * L.z) * SIZE - 0.5,
        v = (L.y + (t.y * x + t.x * y) * L.z) * SIZE - 0.5;
      const i0 = Math.floor(u),
        j0 = Math.floor(v),
        fu = u - i0,
        fv = v - j0;
      const at = (a: number, b: number) => heights[(((b % SIZE) + SIZE) % SIZE) * SIZE + (((a % SIZE) + SIZE) % SIZE)];
      z += ((1 - fv) * ((1 - fu) * at(i0, j0) + fu * at(i0 + 1, j0)) + fv * ((1 - fu) * at(i0, j0 + 1) + fu * at(i0 + 1, j0 + 1))) * LAYERS[i].gain * LAYERS[i].size;
    }
    if (!this.home) return z;
    const s = this.uniforms.site.value;
    const k = ease(Math.hypot(x - s.x, y - s.y), 16, 420);
    return z * (1 + (k - 1) * this.uniforms.level.value);
  }

  /** 相机不低于月面 */
  clamp(camera: T.Vector3, view: LunarView, clearance = 0.9) {
    const v = this.v.copy(camera).sub(view.center).applyQuaternion(this.inv.copy(view.turn).invert());
    const r = v.length();
    if (r > 1737.4 + 12) return;
    const lat = Math.asin(v.z / r),
      lon = Math.atan2(v.y, v.x);
    this.centre(lat, lon);
    const low = 1737.4 + (this.heightAt(lat, lon) + clearance) * KM;
    if (r < low) camera.addScaledVector(camera.clone().sub(view.center).normalize(), low - r);
  }

  private centre(lat: number, lon: number) {
    this.lat0 = lat;
    this.lon0 = lon;
    const x = lon * this.stretch * R,
      y = lat * R;
    LAYERS.forEach((l, i) => {
      const c = Math.cos(l.turn),
        s = Math.sin(l.turn);
      const u = (c * x - s * y) / l.size,
        w = (s * x + c * y) / l.size;
      this.uniforms.layer.value[i].set(u - Math.floor(u), w - Math.floor(w), 1 / l.size, l.gain);
    });
    if (this.home) this.uniforms.site.value.set(wrap((this.home.lon - lon)) * this.stretch * R, (this.home.lat - lat) * R);
  }

  /** wash 为尾焰吹尘强度 0..1 */
  update(view: LunarView, camera: T.PerspectiveCamera, sun: T.Vector3, dt: number, wash: number, landed: boolean) {
    this.group.visible = true;
    const inv = this.inv.copy(view.turn).invert();
    const v = this.v.copy(camera.position).sub(view.center).applyQuaternion(inv);
    const r = v.length();
    const lat = Math.asin(v.z / r),
      lon = Math.atan2(v.y, v.x);
    this.centre(lat, lon);
    const place = (o: T.Object3D, la: number, lo: number) => {
      const U = new T.Vector3(Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la));
      const E = new T.Vector3(-Math.sin(lo), Math.cos(lo), 0);
      const S = new T.Vector3().crossVectors(E, U);
      o.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(E, U, S)).premultiply(view.turn);
      o.position.copy(U).multiplyScalar(R * KM).applyQuaternion(view.turn).add(view.center);
    };
    place(this.mesh, lat, lon);
    this.up.set(0, 1, 0).applyQuaternion(this.mesh.quaternion);
    const u = this.uniforms;
    u.origin.value.set(Math.sin(lat), Math.cos(lat), lon, this.stretch);
    const h = Math.max(3, (r - 1737.4) * 1000);
    // 覆盖到月平线之外，并为远处高地留出余量。
    u.outer.value = Math.min(1.5, Math.acos(R / (R + h)) + 0.035) * R;
    u.toSun.value.copy(sun).applyQuaternion(this.inv.copy(this.mesh.quaternion).invert()).normalize();
    this.power += (wash - this.power) * (1 - Math.exp(-dt * (wash > this.power ? 5 : 1.6)));
    if (wash > 0.35) u.scour.value = Math.min(1, u.scour.value + dt * 0.14);
    const show = !!this.home && (landed || this.power > 0.01 || u.level.value > 0.5) && h < 60000;
    this.site.visible = show;
    if (!show) return;
    place(this.site, this.home!.lat, this.home!.lon);
    this.layRocks();
    const d = this.dust;
    d.visible = this.power > 0.01;
    d.material.uniforms.time.value += Math.min(dt, 0.05);
    d.material.uniforms.power.value = this.power;
    d.material.uniforms.sunny.value = Math.max(0, sun.dot(this.up)) * 0.8 + 0.2 * +(sun.dot(this.up) > 0);
  }

  /** 着陆点四周散落的岩块，压在同一份高度上 */
  private layRocks() {
    const { lat, lon } = this.home!;
    const key = `${(lat * R).toFixed(0)},${(lon * R).toFixed(0)},${this.uniforms.level.value.toFixed(1)}`;
    if (key === this.rocksAt) return;
    this.rocksAt = key;
    const rnd = rand(4021);
    const m = new T.Matrix4(),
      q = new T.Quaternion(),
      e = new T.Euler(),
      p = new T.Vector3(),
      s = new T.Vector3();
    for (let i = 0; i < this.rocks.count; i++) {
      const a = rnd() * TAU,
        d = 6.5 + 230 * rnd() ** 1.9;
      const size = 0.05 + 0.5 * rnd() ** 5 + (d > 30 ? 1.1 * rnd() ** 14 : 0);
      const x = Math.cos(a) * d,
        z = Math.sin(a) * d;
      const y = this.heightAt(lat - z / R, lon + x / R / this.stretch);
      p.set(x, y + size * 0.18, z);
      s.set(size * (0.8 + 0.6 * rnd()), size * (0.5 + 0.4 * rnd()), size * (0.8 + 0.6 * rnd()));
      this.rocks.setMatrixAt(i, m.compose(p, q.setFromEuler(e.set(rnd() * 0.6, rnd() * TAU, rnd() * 0.6)), s));
    }
    this.rocks.instanceMatrix.needsUpdate = true;
  }
}

function wrap(a: number) {
  return a - TAU * Math.round(a / TAU);
}
export const moonPoint = (r: Vec3, frame: T.Quaternion) => {
  const v = new T.Vector3(r[0], r[2], -r[1]).applyQuaternion(frame.clone().invert());
  const n = v.length();
  return { lat: Math.asin(v.z / n), lon: Math.atan2(v.y, v.x) };
};
