/** 芯一级着陆场：内陆混凝土场坪与海上驳船，含周边地表、海面、植被和夜间泛光灯。 */
import * as T from 'three';
import { DEG, enuBasis, geodeticToEcef, type RecoverySite as RecoverySiteInfo } from '@rocket-up/core';
import { noiseMap } from './noise';
import { canvasTex, rand } from './util';

const canopyVertex = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec4 tree;
attribute vec3 variation;
uniform vec3 sunDir;
uniform vec4 weather;
uniform float clock;
varying vec2 plane;
varying vec3 leaf,light;
varying float range;
varying vec2 vLocal;
void main(){
leaf=variation;
plane=position.xy*2.;
light=mat3(viewMatrix)*sunDir;
float radius=tree.w;
vec3 center=tree.xyz;
vLocal=center.xz;
// 风致树冠摆动：沿主风向做低频大摆 + 高频枝叶抖动，阵风由 weather.y 的阵风包络驱动；地面阴影同步摇曳
float wind=clamp(weather.y,0.,1.35);
float phase=clock*(1.85+wind*.55)+tree.x*.083+tree.z*.117;
float gust=.62+.38*sin(clock*.73+tree.x*.008+tree.z*.006);
float sway=wind*gust*(.34*sin(phase)+.14*sin(phase*2.17+tree.y*.37)+.07*sin(phase*4.3+variation.z*6.28));
center.x+=sway*.92*radius*.42;
center.z+=sway*.38*radius*.42;
center.y+=wind*gust*.055*sin(phase*1.7+tree.z*.2);
vec4 eye;
#ifdef GROUND
  center.y+=.087;
  center.xz+=plane*radius*1.46;
  eye=modelViewMatrix*vec4(center,1.);
#else
  center.y+=radius*(.57+.29*variation.y);
  eye=modelViewMatrix*vec4(center,1.);
  vec3 up=normalize(mat3(modelViewMatrix)[1]);
  vec2 vertical=up.xy/max(.001,length(up.xy));
  if(length(vertical)<.85)vertical=vec2(0.,1.);
  vec2 side=vec2(vertical.y,-vertical.x);
  float width=radius*(1.03+variation.z*.36);
  float height=mix(radius*(.98+.31*variation.y),width,up.z*up.z);
  eye.xy+=(side*width*plane.x+vertical*height*plane.y)*.00132;
#endif
range=length(eye.xyz);
gl_Position=projectionMatrix*eye;
#include <logdepthbuf_vertex>
}`;

const canopyFragment = /* glsl */ `
#include <logdepthbuf_pars_fragment>
varying vec2 plane;
varying vec3 leaf,light;
varying float range;
varying vec2 vLocal;
uniform sampler2D noiseMap;
uniform float day,arid,mistK,fade,lamp;
uniform vec2 farFade;
uniform vec4 weather;
uniform float flash;
void main(){
float r=length(plane);
float farAlpha=1.-smoothstep(farFade.x,farFade.y,range);
#ifdef GROUND
  if(r>.98)discard;
  gl_FragColor=vec4(.008,.016,.011,.64*(1.-smoothstep(.21,.98,r))*(1.-smoothstep(.59,1.84,range))*farAlpha*fade);
#else
  vec2 uv=plane*.269+leaf.yz*3.46;
  vec3 n=texture2D(noiseMap,uv).rgb-.5;
  vec3 detail=texture2D(noiseMap,3.87*uv).gba-.5;
  float d=r+dot(n,vec3(.69,.37,.18))+.12*detail.x+.148*detail.z;
  if(d>.82||r>1.)discard;
  float alpha=1.-smoothstep(.72,.82,d);
  float h=sqrt(max(0.,1.-r*r));
  vec3 normal=normalize(vec3(plane,h)+.82*n+.49*detail);
  float ndl=clamp(.48+.61*dot(normal,light),.048,1.);
  float ao=smoothstep(-1.,.72,plane.y+.416*h);
  float lum=(.56+.68*leaf.y)*(1.+n.b*.64+.61*detail.r+.39*detail.z);
  vec3 deep=mix(vec3(.009,.034,.018),vec3(.073,.065,.029),arid);
  vec3 top=mix(vec3(.123,.169,.041),vec3(.242,.202,.061),arid);
  vec3 foliage=mix(deep,top,((.75*ao+.25)+.36*n.r)*(.27+.68*leaf.x+.23*detail.g));
  vec3 albedo=foliage;
  foliage*=lum*(.34+.86*ndl)*(.36+.73*ao)*(.035+.965*day);
  // 回收场夜间泛光灯：靠近外圈灯杆的树冠受暖白灯光照亮，白天与发射场森林不受影响
  float la=atan(vLocal.y,vLocal.x);
  float lseg=0.7853981634;
  float lm=floor(la/lseg+.5)*lseg;
  float ld=length(vLocal-vec2(cos(lm),sin(lm))*209.);
  float lpool=pow(1.-smoothstep(8.,98.,ld),2.0)*lamp*(1.-day);
  foliage+=albedo*lum*(.34+.86*ndl)*(.36+.73*ao)*vec3(1.,.78,.50)*lpool*1.05;
  vec3 air=mix(vec3(.004,.008,.02),vec3(.462,.693,.894),day);
  // 阴天/雨幕：植被受光压暗并去饱和，远景雾气由晴蓝转为冷灰
  float cover=clamp(weather.x,0.,1.);
  float rain=clamp(weather.z,0.,1.);
  foliage*=mix(1.,.62,cover)*mix(1.,.78,rain);
  foliage+=albedo*lum*flash*vec3(.58,.72,1.)*.95;
  air=mix(air,mix(vec3(.018,.024,.034),mix(vec3(.40,.435,.48),vec3(.13,.15,.18),clamp(weather.w*.7+weather.z*.5,0.,1.)),day),cover*.88);
  float mist=1.-exp(-range*mistK*(1.+cover*1.1+rain*2.2));
  gl_FragColor=vec4(mix(foliage,air,mist),alpha*farAlpha*fade);
#endif
#include <logdepthbuf_fragment>
}`;

interface FloraLight {
  day: T.IUniform<number>;
  sunDir: T.IUniform<T.Vector3>;
  lamp: T.IUniform<number>;
}

function canopyGroup(trees: number[], variation: number[], light: FloraLight, arid: number, mistK: number, fade: T.IUniform<number>) {
  const root = new T.Group();
  if (!trees.length) return root;
  const base = new T.PlaneGeometry(1, 1);
  const geo = new T.InstancedBufferGeometry();
  geo.instanceCount = trees.length / 4;
  geo.setIndex(base.index);
  geo.setAttribute("position", base.attributes.position);
  geo.setAttribute("tree", new T.InstancedBufferAttribute(new Float32Array(trees), 4));
  geo.setAttribute("variation", new T.InstancedBufferAttribute(new Float32Array(variation), 3));
  for (const ground of [true, false]) {
    const mat = new T.ShaderMaterial({
      uniforms: { ...light, noiseMap: { value: noiseMap }, arid: { value: arid }, mistK: { value: mistK }, farFade: { value: new T.Vector2(1e9, 2e9) }, fade, weather: { value: new T.Vector4(0.02, 0.1, 0, 0) }, clock: { value: 0 }, flash: { value: 0 } },
      vertexShader: canopyVertex,
      fragmentShader: canopyFragment,
      defines: ground ? { GROUND: 1 } : {},
      transparent: ground,
      depthWrite: !ground,
      side: ground ? T.DoubleSide : T.FrontSide,
      alphaToCoverage: !ground
    });
    mat.forceSinglePass = true;
    const mesh = new T.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = ground ? -1 : 0;
    root.add(mesh);
  }
  return root;
}

interface FloraSpec {
  seed: number;
  light: FloraLight;
  heightAt: (x: number, z: number) => number;
  blocked: (x: number, z: number) => boolean;
  clearR: number;
  fade: T.IUniform<number>;
}

function recoveryFlora(spec: FloraSpec) {
  const root = new T.Group();
  root.name = "回收场周边植被";
  const random = rand(spec.seed & 2147483647);
  const trees: number[] = [], treeVar: number[] = [];
  const shrubs: number[] = [], shrubVar: number[] = [];
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const clearR = spec.clearR ?? 545;
  const clusters = 640;
  for (let k = 0; k < clusters; k++) {
    const ang = random() * TAU;
    const r = clearR + 20 + Math.pow(random(), 1.24) * 5350;
    const belt = 0.5 + 0.5 * Math.sin(ang * 3 + r * 82e-5 + 1.1);
    const grove = 0.5 + 0.5 * Math.sin(ang * 7 - r * 155e-5 + 0.4);
    if (random() > 0.15 + 0.76 * belt * belt * (0.55 + 0.45 * grove)) continue;
    const cx = Math.cos(ang) * r, cz = Math.sin(ang) * r;
    const size = 4.2 + random() * 5.6 + clamp01((r - clearR - 40) / 1900) * 1.9;
    const shade = 0.64 + 0.36 * random();
    const count = 3 + Math.floor(random() * 8);
    for (let j = 0; j < count; j++) {
      const x = cx + (random() - 0.5) * size * 6.2;
      const z = cz + (random() - 0.5) * size * 5.1;
      const rr = Math.hypot(x, z);
      if (rr < clearR + 15 || rr > 6050 || spec.blocked(x, z)) continue;
      const radius = size * (0.54 + 0.66 * random());
      trees.push(x, spec.heightAt(x, z), z, radius);
      treeVar.push(clamp01(0.76 * shade + 0.24 * random()), random(), random());
    }
  }
  for (let k = 0; k < 280; k++) {
    const ang = random() * TAU;
    const r = clearR + 15 + Math.pow(random(), 1.46) * 1040;
    const belt = 0.5 + 0.5 * Math.sin(ang * 2 + 1.15 + Math.sin(r * 18e-4) * 0.8);
    const patch = 0.5 + 0.5 * Math.sin(ang * 5 - r * 22e-4 + 0.8);
    if (random() > 0.22 + 0.72 * belt * (0.5 + 0.5 * patch)) continue;
    const cx = Math.cos(ang) * r, cz = Math.sin(ang) * r;
    const size = 5 + random() * 5.2;
    const shade = 0.62 + 0.38 * random();
    const count = 5 + Math.floor(random() * 8);
    for (let j = 0; j < count; j++) {
      const x = cx + (random() - 0.5) * size * 6.8;
      const z = cz + (random() - 0.5) * size * 5.5;
      const rr = Math.hypot(x, z);
      if (rr < clearR + 10 || rr > clearR + 1135 || spec.blocked(x, z)) continue;
      const radius = size * (0.5 + 0.64 * random());
      trees.push(x, spec.heightAt(x, z), z, radius);
      treeVar.push(clamp01(0.76 * shade + 0.24 * random()), random(), random());
    }
  }
  const roadside = (x: number, z: number, size: number) => {
    if (spec.blocked(x, z)) return;
    const rr = Math.hypot(x, z);
    if (rr < clearR + 7 || rr > 3200) return;
    trees.push(x, spec.heightAt(x, z), z, size * (0.62 + 0.34 * random()));
    treeVar.push(clamp01(0.66 + 0.3 * random()), random(), random());
  };
  for (let x = -2900; x <= 2900; x += 47) {
    const zRoad = Math.sin(x * 13e-4) * 22;
    for (const side of [-1, 1]) {
      if (random() < 0.34) continue;
      roadside(x + (random() - 0.5) * 12, zRoad + side * (38 + random() * 7), 4 + random() * 2.1);
    }
  }
  for (let z = -2900; z <= 2900; z += 49) {
    const xRoad = 14 + Math.sin(z * 17e-4) * 35;
    for (const side of [-1, 1]) {
      if (random() < 0.36) continue;
      roadside(xRoad + side * (38 + random() * 7), z + (random() - 0.5) * 12, 3.8 + random() * 2);
    }
  }
  for (let k = 0; k < 340; k++) {
    const ang = random() * TAU;
    const r = clearR + Math.pow(random(), 1.42) * 1650;
    const cx = Math.cos(ang) * r, cz = Math.sin(ang) * r;
    const size = 3.2 + random() * 3.6;
    const shade = 0.64 + 0.36 * random();
    const count = 1 + Math.floor(random() * 4);
    for (let j = 0; j < count; j++) {
      const x = cx + (random() - 0.5) * size * 5.4;
      const z = cz + (random() - 0.5) * size * 4.7;
      const rr = Math.hypot(x, z);
      if (rr < clearR || rr > clearR + 1705 || spec.blocked(x, z)) continue;
      const radius = size * (0.5 + 0.62 * random());
      trees.push(x, spec.heightAt(x, z), z, radius);
      treeVar.push(clamp01(0.76 * shade + 0.24 * random()), random(), random());
    }
  }
  for (let k = 0; k < 2300; k++) {
    const ang = random() * TAU;
    const r = Math.max(0, clearR - 10) + Math.pow(random(), 1.82) * 3300;
    const x = Math.cos(ang) * r + (random() - 0.5) * 34;
    const z = Math.sin(ang) * r + (random() - 0.5) * 34;
    const rr = Math.hypot(x, z);
    if (rr < clearR - 10 || rr > 3850 || spec.blocked(x, z)) continue;
    const cluster = 1 + Math.floor(random() * 4);
    for (let j = 0; j < cluster; j++) {
      const sx = x + (random() - 0.5) * 18;
      const sz = z + (random() - 0.5) * 18;
      if (Math.hypot(sx, sz) < clearR - 10 || spec.blocked(sx, sz)) continue;
      const radius = 0.82 + Math.pow(random(), 1.7) * 2.35 + (random() < 0.09 ? 1.1 : 0);
      shrubs.push(sx, spec.heightAt(sx, sz) + 0.03, sz, radius);
      shrubVar.push(random(), random(), random());
    }
  }
  root.add(canopyGroup(shrubs, shrubVar, spec.light, 0.56, 0.15, spec.fade));
  root.add(canopyGroup(trees, treeVar, spec.light, 0.32, 0.13, spec.fade));
  return root;
}

const axes = (v: number[]) => new T.Vector3(v[0], v[2], -v[1]);

const TAU = Math.PI * 2;

const smoothstep = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function floodHaloTexture() {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 128;
  const ctx = cv.getContext("2d")!;
  const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(255,248,228,1)");
  grad.addColorStop(0.16, "rgba(255,232,188,.82)");
  grad.addColorStop(0.42, "rgba(255,196,128,.24)");
  grad.addColorStop(1, "rgba(255,180,100,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new T.CanvasTexture(cv);
  tex.colorSpace = T.SRGBColorSpace;
  return tex;
}

const floodBeamVertex = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec2 vUv;
varying float vFacing;
void main(){
vUv=uv;
vec4 mv=modelViewMatrix*vec4(position,1.);
vec3 vn=normalize(normalMatrix*normal);
vFacing=abs(dot(vn,normalize(-mv.xyz)));
gl_Position=projectionMatrix*mv;
#include <logdepthbuf_vertex>
}`;

const floodBeamFragment = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float uOpacity;
uniform vec3 uColor;
varying vec2 vUv;
varying float vFacing;
void main(){
#include <logdepthbuf_fragment>
float along=pow(clamp(vUv.y,0.,1.),1.7);
float body=smoothstep(.02,.78,vFacing);
float a=along*body*uOpacity;
if(a<.0015)discard;
gl_FragColor=vec4(uColor,a);
}`;

const landGroundVertex = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vLocal,vEye,vNormal;
void main(){
vLocal=position;
vNormal=normalize(normalMatrix*normal);
vec4 eye=modelViewMatrix*vec4(position,1.);
vEye=eye.xyz*1000.;
gl_Position=projectionMatrix*eye;
#include <logdepthbuf_vertex>
}`;

const landGroundFragment = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform sampler2D noiseMap;
uniform vec3 sunDir;
uniform float day;
uniform float fade;
uniform float wet;
uniform float flash;
varying vec3 vLocal,vEye,vNormal;
void main(){
#include <logdepthbuf_fragment>
vec2 p=vLocal.xz;
float r=length(p);
float dist=length(vEye);
vec4 coarse=texture2D(noiseMap,p*.000165);
vec4 mid=texture2D(noiseMap,p*.00072);
vec4 fine=texture2D(noiseMap,p*.0032);
vec4 speck=texture2D(noiseMap,p*.013);
vec4 nearA=texture2D(noiseMap,p*.021);
vec4 nearB=texture2D(noiseMap,p*.067);
vec4 grain=texture2D(noiseMap,p*.23);
// 草甸、枯草与低矮灌丛斑块
vec3 lush=mix(vec3(.032,.064,.024),vec3(.112,.158,.056),smoothstep(.22,.8,mid.r));
vec3 dry=mix(vec3(.138,.122,.070),vec3(.224,.190,.108),smoothstep(.25,.78,fine.g));
float dryMix=smoothstep(.42,.68,coarse.b+.26*(fine.b-.5)+.16*(nearA.b-.5));
vec3 ground=mix(lush,dry,dryMix*.78);
// 平台护边外立即恢复自然草甸细节，不再在水泥圈外留出一圈光滑平整的绿色环带
float outer=smoothstep(202.,214.,r);
float lawn=smoothstep(.44,.7,nearA.g*.6+fine.r*.4)*outer;
ground=mix(ground,mix(vec3(.03,.06,.026),vec3(.094,.134,.05),nearB.r),lawn*.26);
float grove=smoothstep(.48,.72,coarse.g+.25*(mid.b-.5))*outer;
ground=mix(ground,vec3(.021,.043,.021)*(.6+.74*nearB.g),grove*.52);
// 裸露土壤与砂砾
float bare=smoothstep(.55,.75,mid.b*.48+fine.g*.3+nearA.b*.22)*outer;
vec3 soil=mix(vec3(.112,.084,.054),vec3(.205,.164,.108),fine.g);
ground=mix(ground,soil,bare*.55);
// 开垦田块/草场拼布（自然边界 + 田内纹理）
vec2 blocks=(p+coarse.gb*46.)/vec2(620.,430.);
vec2 grid=abs(fract(blocks)-.5);
vec3 parcel=textureLod(noiseMap,(floor(blocks)+.5)*.029,0.).rgb;
float farm=smoothstep(.38,.6,coarse.a+.24*(parcel.r-.5))*smoothstep(214.,260.,r)*(1.-smoothstep(6100.,8000.,r));
vec3 crop=mix(vec3(.046,.086,.031),vec3(.202,.168,.084),smoothstep(.32,.74,parcel.b));
crop*=.68+.34*nearB.g+.22*fine.g+.16*coarse.a;
ground=mix(ground,crop,farm*.52);
// 田埂与砂石场区道路（从平台护边开始，不再在近台留出无纹理空带）
float outside=outer*(1.-smoothstep(7200.,8600.,r));
float boundary=smoothstep(.486,.496,max(grid.x,grid.y))*farm*outside;
ground=mix(ground,vec3(.162,.14,.102),boundary*.3);
float road=min(abs(p.y-sin(p.x*.0013)*22.),abs(p.x-14.-sin(p.y*.0017)*35.));
float trackDust=(1.-smoothstep(8.,19.,road))*outside;
float trackCore=(1.-smoothstep(2.8,5.2,road))*outside;
ground=mix(ground,vec3(.176,.16,.128),trackDust*.46);
ground=mix(ground,vec3(.252,.236,.204),trackCore*.72);
float rut=(1.-smoothstep(.25,.95,abs(road-1.6)))*trackDust;
ground=mix(ground,vec3(.124,.108,.088),rut*.34);
// 平台外缘窄碎石护肩（仅保留约 12 m 的板边过渡，不再形成一圈宽阔光滑环带）
float shoulder=1.-smoothstep(202.,214.,r);
float gravel=smoothstep(.25,.76,nearB.g*.58+grain.r*.42);
ground=mix(ground,mix(vec3(.184,.173,.147),vec3(.244,.232,.198),gravel),shoulder*(.48+.36*nearB.g));
// 多尺度草叶微纹理：近景清晰、远景收敛避免闪烁
float nearDetail=mix(.5,grain.g,1.-smoothstep(1600.,4400.,dist));
ground*=.62+.28*nearB.g+.18*fine.g+.12*speck.g+.24*nearDetail+.08*coarse.a;
ground*=mix(1.,.86+.28*nearB.r,(1.-smoothstep(900.,3200.,dist))*.38);
vec3 n=normalize(vNormal);
float ndl=clamp(dot(n,normalize(mat3(viewMatrix)*sunDir)),0.,1.);
ground*=.44+.68*ndl;
ground*=.035+.965*day;
// 夜间周边泛光灯在地表形成的暖色光池：绕场 8 座灯杆（半径 209 m）均匀分布
float lampAng=atan(p.y,p.x);
float lampSeg=0.7853981634;
float lampA=floor(lampAng/lampSeg+.5)*lampSeg;
float lampD=length(p-vec2(cos(lampA),sin(lampA))*209.);
float lampPool=pow(1.-smoothstep(8.,98.,lampD),2.0);
ground+=vec3(1.0,.72,.42)*lampPool*(1.-day)*.27;
vec3 air=mix(vec3(.004,.008,.02),vec3(.462,.693,.894),day);
float fog=1.-exp(-dist*.00007);
vec3 col=mix(ground,air,fog);
// 当地阴雨：地表压暗并带湿润水光，雷暴云闪瞬时照亮原野
col*=1.-.30*wet;
col+=vec3(.16,.21,.27)*wet*(.10+.48*day)*(.65+.35*sin(p.x*.05+p.y*.031));
col+=vec3(.55,.68,.95)*flash*(.30+.22*day);
float alpha=(1.-smoothstep(5600.,8600.,r))*fade;
if(alpha<.004) discard;
gl_FragColor=vec4(col,alpha);
}`;

function concreteMap() {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 256;
  const c = cv.getContext("2d")!;
  const rng = rand(7143);
  c.fillStyle = "#707579";
  c.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 190; i++) {
    const x = rng() * 256, y = rng() * 256, rad2 = 8 + rng() * 38;
    const g = Math.round(100 + (rng() - 0.5) * 26);
    c.fillStyle = `rgba(${g},${g + 2},${g + 3},${0.035 + rng() * 0.055})`;
    c.beginPath();
    c.ellipse(x, y, rad2, rad2 * (0.45 + rng() * 0.6), rng() * Math.PI, 0, Math.PI * 2);
    c.fill();
  }
  for (let i = 0; i < 9e3; i++) {
    const light = rng() > 0.5;
    const g = light ? 188 + Math.floor(rng() * 32) : 46 + Math.floor(rng() * 38);
    c.fillStyle = `rgba(${g},${g + 2},${g + 3},${0.045 + rng() * 0.11})`;
    c.fillRect(rng() * 256, rng() * 256, 1 + rng() * 1.6, 1 + rng() * 1.6);
  }
  c.strokeStyle = "rgba(32,36,39,.30)";
  c.lineWidth = 2.4;
  c.strokeRect(1.2, 1.2, 253.6, 253.6);
  c.strokeStyle = "rgba(210,215,218,.15)";
  c.lineWidth = 1.2;
  c.strokeRect(4, 4, 248, 248);
  const tex = new T.CanvasTexture(cv);
  tex.colorSpace = T.SRGBColorSpace;
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

function bargeDeckMap() {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 512;
  const c = cv.getContext("2d")!;
  const rng = rand(9317);
  c.fillStyle = "#59626b";
  c.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 180; i++) {
    const x = rng() * 512, y = rng() * 512, rad2 = 12 + rng() * 90;
    const light = rng() > 0.45;
    const g = light ? 120 + Math.floor(rng() * 30) : 48 + Math.floor(rng() * 22);
    c.fillStyle = `rgba(${g},${g + 5},${g + 10},${0.035 + rng() * 0.065})`;
    c.beginPath();
    c.ellipse(x, y, rad2, rad2 * (0.35 + rng() * 0.6), rng() * Math.PI, 0, Math.PI * 2);
    c.fill();
  }
  c.strokeStyle = "rgba(18,23,28,.42)";
  c.lineWidth = 2.2;
  for (const p of [0, 128, 256, 384]) {
    c.beginPath();
    c.moveTo(p + 1, 0);
    c.lineTo(p + 1, 512);
    c.stroke();
    c.beginPath();
    c.moveTo(0, p + 1);
    c.lineTo(512, p + 1);
    c.stroke();
  }
  c.strokeStyle = "rgba(178,190,200,.12)";
  c.lineWidth = 1;
  for (const p of [3, 131, 259, 387]) {
    c.beginPath();
    c.moveTo(p, 0);
    c.lineTo(p, 512);
    c.stroke();
    c.beginPath();
    c.moveTo(0, p);
    c.lineTo(512, p);
    c.stroke();
  }
  for (let i = 0; i < 5200; i++) {
    const light = rng() > 0.52;
    const g = light ? 142 + Math.floor(rng() * 40) : 30 + Math.floor(rng() * 30);
    c.fillStyle = `rgba(${g},${g + 3},${g + 6},${0.035 + rng() * 0.085})`;
    c.fillRect(rng() * 512, rng() * 512, 1 + rng() * 2.2, 1 + rng() * 2.2);
  }
  for (let i = 0; i < 24; i++) {
    const x = rng() * 512, y = rng() * 512, r = 5 + rng() * 22;
    const grad = c.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(94,54,30,${0.12 + rng() * 0.12})`);
    grad.addColorStop(1, "rgba(94,54,30,0)");
    c.fillStyle = grad;
    c.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const tex = new T.CanvasTexture(cv);
  tex.colorSpace = T.SRGBColorSpace;
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.anisotropy = 8;
  tex.repeat.set(1 / 46, 1 / 46);
  return tex;
}

const BARGE_HALF_LENGTH = 220;

const BARGE_HALF_WIDTH = 150;

const BARGE_CORNER_RADIUS = 34;

function bargePlanShape(inset = 0) {
  const hx = BARGE_HALF_LENGTH - inset;
  const hz = BARGE_HALF_WIDTH - inset;
  const r = Math.max(4, BARGE_CORNER_RADIUS - inset);
  const s = new T.Shape();
  s.moveTo(-hx, -hz + r);
  s.lineTo(-hx, hz - r);
  s.absarc(-hx + r, hz - r, r, Math.PI, Math.PI / 2, true);
  s.lineTo(hx - r, hz);
  s.absarc(hx - r, hz - r, r, Math.PI / 2, 0, true);
  s.lineTo(hx, -hz + r);
  s.absarc(hx - r, -hz + r, r, 0, -Math.PI / 2, true);
  s.lineTo(-hx + r, -hz);
  s.absarc(-hx + r, -hz + r, r, -Math.PI / 2, -Math.PI, true);
  return s;
}

function bargeContour(shape: T.Shape) {
  const raw = shape.getPoints(28);
  const pts: T.Vector2[] = [];
  for (const p of raw) {
    const last = pts[pts.length - 1];
    if (!last || last.distanceToSquared(p) > 1e-5) pts.push(p);
  }
  if (pts.length > 1 && pts[0].distanceToSquared(pts[pts.length - 1]) < 1e-5) pts.pop();
  return pts;
}

function bargeCapGeometry(pts: T.Vector2[], y: number, up2 = true, withUV = true) {
  const n = pts.length;
  const pos: number[] = [];
  const uv: number[] = [];
  const push = (x: number, yy: number, z: number, u: number, v: number) => {
    pos.push(x, yy, z);
    uv.push(u, v);
  };
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    push(0, y, 0, 0, 0);
    {
      push(b.x, y, -b.y, b.x, -b.y);
      push(a.x, y, -a.y, a.x, -a.y);
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
  if (withUV) geo.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}

function bargeSideGeometry(pts: T.Vector2[], bands: { y0: number; y1: number }[]) {
  const n = pts.length;
  const pos: number[] = [];
  const uv: number[] = [];
  for (const band of bands) {
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const ax = a.x, az = -a.y, bx = b.x, bz = -b.y;
      pos.push(ax, band.y1, az, bx, band.y1, bz, bx, band.y0, bz);
      pos.push(ax, band.y1, az, bx, band.y0, bz, ax, band.y0, az);
      uv.push(i / n, band.y1, (i + 1) / n, band.y1, (i + 1) / n, band.y0);
      uv.push(i / n, band.y1, (i + 1) / n, band.y0, i / n, band.y0);
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
  const bandVerts = n * 6;
  for (let i = 0; i < bands.length; i++) geo.addGroup(i * bandVerts, bandVerts, i);
  geo.computeVertexNormals();
  return geo;
}

export const seaVertex = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform float uTime;
varying vec2 vXZ;
varying vec3 vWorld;
varying vec3 vWNormal;
varying vec3 vWTanX;
varying vec3 vWTanZ;
void main(){
vec3 p=position;
// 海浪完全由片元法线扰动表现，顶点保持平面：极坐标网格远处单元很大，位移会造成明显环状摩尔纹
vXZ=p.xz;
mat3 m3=mat3(modelMatrix);
vWNormal=normalize(m3[1]);
vWTanX=normalize(m3[0]);
vWTanZ=normalize(m3[2]);
vec4 wp=modelMatrix*vec4(p,1.);
vWorld=wp.xyz;
gl_Position=projectionMatrix*viewMatrix*wp;
#include <logdepthbuf_vertex>
}`;

/** 定义 OPEN_SEA 时为开阔海面，不含驳船周围的白沫、尾流和灯光。 */
export const seaFragment = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform sampler2D noiseMap;
uniform float uTime;
uniform vec3 sunDir;
uniform float day;
uniform float uFade;
uniform float uFlash;
varying vec2 vXZ;
varying vec3 vWorld;
varying vec3 vWNormal;
varying vec3 vWTanX;
varying vec3 vWTanZ;
float sdBox(vec2 p, vec2 b){
vec2 d=abs(p)-b;
return length(max(d,0.))+min(max(d.x,d.y),0.);
}
// 解析噪声：不依赖纹理采样，避免极坐标大三角形上 mip 导数跳变产生网格状接缝
float hash21(vec2 p){
p=fract(p*vec2(123.34,456.21));
p+=dot(p,p+45.32);
return fract(p.x*p.y);
}
float vnoise(vec2 p){
vec2 i=floor(p), f=fract(p);
f=f*f*(3.-2.*f);
float a=hash21(i), b=hash21(i+vec2(1.,0.)), c=hash21(i+vec2(0.,1.)), d=hash21(i+vec2(1.,1.));
return mix(mix(a,b,f.x),mix(c,d,f.x),f.y);
}
void main(){
#include <logdepthbuf_fragment>
vec2 p=vXZ;
float t=uTime;
float dayc=clamp(day,0.,1.);
float dist=length(p);
float nearFade=1.-smoothstep(240.,1100.,dist);
float farFade=1.-smoothstep(1100.,3600.,dist);
// 多方向正弦叠加的海浪斜率：解析平滑，避免噪声格点/纹理 mip 在远处产生网格伪影
// 用缓慢变化的噪声扭曲波相位，打散规则正弦叠加产生的网格状阳光反射纹
vec2 turb=vec2(vnoise(p*.008+vec2(t*.025,1.7)), vnoise(p*.008+vec2(3.1,-t*.02)))-.5;
vec2 pw=p+turb*46.;
float ph1=dot(pw,vec2(.031,.018))+t*.72;
float ph2=dot(pw,vec2(-.024,.041))-t*.95;
float ph3=dot(pw,vec2(.052,-.028))+t*1.25;
float ph4=dot(pw,vec2(.083,.061))+t*1.65;
float ph5=dot(pw,vec2(-.13,.09))-t*2.15;
float ph6=dot(pw,vec2(.21,.14))+t*2.7;
float ph7=dot(pw,vec2(-.33,.27))-t*3.3;
vec2 sl=
  vec2(.031,.018)*cos(ph1)*.82 +
  vec2(-.024,.041)*cos(ph2)*.58 +
  vec2(.052,-.028)*cos(ph3)*.31 +
  (vec2(.083,.061)*cos(ph4)*.18 + vec2(-.13,.09)*cos(ph5)*.09 +
   vec2(.21,.14)*cos(ph6)*.042 + vec2(-.33,.27)*cos(ph7)*.022)*nearFade;
// 低幅度大尺度涌浪，增加海面明暗变化
sl += vec2(.012,.006)*cos(dot(p,vec2(.013,.007))+t*.35)*.55;
sl *= farFade;
vec2 slope=clamp(sl,-.17,.17);
float nz=vnoise(p*.011+vec2(t*.035,-t*.022));
float nz2=vnoise(p*.037+vec2(-t*.06,t*.045)+vec2(.37));
vec3 n=normalize(vWNormal-slope.x*vWTanX-slope.y*vWTanZ);
vec3 viewDir=normalize(cameraPosition-vWorld);
vec3 sd=normalize(sunDir);
float ndv=max(dot(n,viewDir),0.);
float fres=.04+.96*pow(1.-ndv,5.);
float diff=max(dot(n,sd),0.);
vec3 deep=mix(vec3(.008,.032,.058),vec3(.028,.092,.125),mix(.42,smoothstep(.25,.78,nz*.82+nz2*.18),farFade));
vec3 water=deep*(.34+1.05*dayc)*(.55+.45*diff);
vec3 skyCol=mix(vec3(.045,.08,.15),vec3(.42,.64,.82),dayc);
vec3 col=mix(water,skyCol,fres*.82);
// 波峰处轻微提亮，让近景海面有可见起伏层次
float crest=sin(ph1)*.45+sin(ph2)*.3+sin(ph3)*.18+sin(ph4)*.1*nearFade;
col*=1.+crest*(.055+.025*farFade);
vec3 hv=normalize(viewDir+sd);
float nh=max(dot(n,hv),0.);
// 只保留很宽的低指数太阳反光：窄高光会在波峰处形成网格状亮线
float spec=pow(nh,5.)*.075*(.25+1.05*dayc);
col+=vec3(1.,.94,.83)*spec;
// 远处渐隐并融入大气色，与地球海面/天际线衔接
float fog=1.-exp(-length(p)*.00007);
vec3 air=mix(vec3(.003,.007,.018),vec3(.462,.693,.894),dayc);
col=mix(col,air,clamp(fog,0.,1.));
#ifndef OPEN_SEA
// 驳船四周贴体白沫与尾部尾流：按圆角矩形船体轮廓包络（半长 220 m、半宽 150 m、圆角半径 34 m）
vec2 bq=abs(p)-vec2(186.,116.);
float d=length(max(bq,0.))+min(max(bq.x,bq.y),0.)-34.;
float fn=vnoise(p*.04+vec2(t*.045,-t*.03));
float fn2=.5+.5*sin(p.x*.075+sin(p.y*.052+t*.55)*2.1+t*.8)*cos(p.y*.061+sin(p.x*.043-t*.4)*1.4-t*.6);
float fn3=vnoise(p*.11+vec2(-t*.07,t*.05));
float dd=d+(fn-.5)*8.+(fn2-.5)*3.+(fn3-.5)*2.;
float band=1.-smoothstep(-2.,17.,dd);
float foam=band*(.14+.86*smoothstep(.22,.72,fn2*.65+fn3*.35))*.48;
// 紧贴船舷的一圈细碎浪花
float rim=1.-smoothstep(-1.,4.5,d+(fn-.5)*2.6);
foam=max(foam,rim*(.12+.28*smoothstep(.25,.75,fn2*.6+fn3*.4)));
float s=(-p.x-214.)/1600.;
float wake=0.;
if(s>0.){
  float wid=14.+s*240.;
  float w=1.-smoothstep(.08,1.,abs(p.y)/wid);
  float fade=1.-smoothstep(.03,.85,s);
  float churn=.15+.85*smoothstep(.28,.76,fn*.6+fn3*.4);
  wake=w*fade*churn*.34;
}
foam=max(foam,wake);
col=mix(col,vec3(.72,.82,.89)*(.45+.55*dayc),clamp(foam,0.,1.)*.65);
// 夜间船沿泛光灯洒在近处海面的暖色光晕，随波纹轻微起伏
float floodSea=(1.-dayc)*exp(-max(d,0.)/86.);
col+=vec3(1.0,.70,.40)*floodSea*(.14+.10*fn2)*(.72+.28*nz);
#endif
// 当地雷暴云闪：瞬间照亮驳船周边海面波纹
col+=vec3(.55,.68,.95)*uFlash*(.30+.22*dayc);
float edge=1.-smoothstep(19000.,34800.,dist);
float alpha=edge*uFade;
if(alpha<.002) discard;
gl_FragColor=vec4(col,alpha);
}`;

const SEA_Y = -2.4;

export function rtlsLandHeight(x: number, z: number, altM: number) {
  const r = Math.hypot(x, z);
  const alt = Math.max(0, altM);
  const outer = Math.max(-7.97, -alt + 0.18);
  let y = -0.05 + (outer + 0.05) * smoothstep(450, 6400, r);
  y -= (x * x + z * z) / 12756274;
  const relief = smoothstep(340, 1200, r) * (1 - smoothstep(7e3, 9100, r));
  if (relief <= 0) return y;
  const roll = Math.sin(x * 135e-5 + Math.sin(z * 82e-5) * 2.2) * Math.cos(z * 108e-5 - x * 36e-5);
  const cross = Math.sin(x * 34e-4 + z * 19e-4 + 0.7) * Math.sin(z * 28e-4 - x * 15e-4 + 1.3);
  const nearUnd = 0.95 + 1.05 * roll + 0.42 * cross;
  const midRoll = (0.5 + 0.5 * Math.sin(x * 115e-5 + z * 37e-5 + 1.1)) * 6.4 + (0.5 + 0.5 * roll) * 4.2;
  const a = Math.atan2(z, x);
  const hillMid = smoothstep(820, 3200, r) * (1 - smoothstep(6100, 8900, r));
  const rolling = (0.5 + 0.5 * Math.sin(a * 3 + 0.7 + Math.sin(r * 11e-4) * 0.6)) * 15 + (0.5 + 0.5 * Math.sin(a * 2 - r * 9e-4 + 2.1)) * 10 + (0.5 + 0.5 * Math.sin(x * 19e-4 + 1.3) * Math.cos(z * 21e-4 - 0.6)) * 6;
  const farRidge = Math.pow(smoothstep(2800, 7e3, r), 1.15);
  const ridgeA = 0.5 + 0.5 * Math.sin(a * 2 + 0.65 + Math.sin(r * 55e-5) * 0.55);
  const ridgeB = 0.5 + 0.5 * Math.sin(a * 5 - r * 75e-5 + 1.9);
  const big = farRidge * (22 + 26 * ridgeA + 9 * ridgeB + 9 * Math.sin(x * 44e-5 + 0.8) * Math.cos(z * 51e-5 - 0.3));
  y += relief * (nearUnd + midRoll + hillMid * rolling + big);
  return y;
}

/** 着陆场当地天气，各分量 0..1。 */
export interface SiteWeather {
  cloud: number;
  rain: number;
  thunder: number;
}

/** 直接按矢量绘制箭形星标与轨道环，近看线条仍然清晰。 */
function emblemMap() {
  const random = rand(2718);
  return canvasTex(2048, 2048, (c, w) => {
    const R = w / 2;
    c.translate(R, R);
    c.fillStyle = '#15305a';
    c.beginPath();
    c.arc(0, 0, R * 0.985, 0, TAU);
    c.fill();
    c.lineWidth = R * 0.035;
    c.strokeStyle = '#e9eef0';
    c.beginPath();
    c.arc(0, 0, R * 0.93, 0, TAU);
    c.stroke();
    c.lineWidth = R * 0.012;
    c.strokeStyle = '#dca63a';
    c.beginPath();
    c.arc(0, 0, R * 0.87, 0, TAU);
    c.stroke();
    // 箭形主标：两翼外展，中间留出 V 形内切。
    const arrow = (k: number, color: string, inner: number) => {
      c.fillStyle = color;
      c.beginPath();
      c.moveTo(0, -0.7 * k * R);
      c.lineTo(0.5 * k * R, 0.56 * k * R);
      c.lineTo(0, 0.26 * k * R);
      c.lineTo(-0.5 * k * R, 0.56 * k * R);
      c.closePath();
      if (inner) {
        c.moveTo(0, -0.34 * R);
        c.lineTo(-0.27 * R, 0.33 * R);
        c.lineTo(0, 0.14 * R);
        c.lineTo(0.27 * R, 0.33 * R);
        c.closePath();
      }
      c.fill();
    };
    arrow(1, '#dda62f', 1);
    c.save();
    c.rotate(-0.42);
    c.lineWidth = R * 0.05;
    c.strokeStyle = '#eef2f3';
    c.beginPath();
    c.ellipse(0, 0.06 * R, 0.76 * R, 0.24 * R, 0, -0.35, Math.PI * 1.32);
    c.stroke();
    c.restore();
    for (const [x, y, s] of [
      [0.5, -0.46, 0.085],
      [-0.56, -0.3, 0.055],
      [0.62, 0.36, 0.05],
      [-0.4, 0.62, 0.04],
    ]) {
      c.fillStyle = '#eef2f3';
      c.beginPath();
      for (let i = 0; i < 8; i++) {
        const r = (i % 2 ? 0.26 : 1) * s * R;
        c.lineTo(x * R + Math.sin((i * Math.PI) / 4) * r, y * R - Math.cos((i * Math.PI) / 4) * r);
      }
      c.fill();
    }
    // 磨损、焦痕和混凝土分缝
    c.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 26000; i++) {
      c.fillStyle = `rgba(0,0,0,${0.12 + 0.5 * random()})`;
      const s = 1 + random() * random() * 7;
      c.fillRect((random() * 2 - 1) * R, (random() * 2 - 1) * R, s, s * (0.4 + random()));
    }
    c.fillStyle = 'rgba(0,0,0,.8)';
    for (let i = -6; i <= 6; i++) {
      c.fillRect((i / 6) * R - 1.5, -R, 3, 2 * R);
      c.fillRect(-R, (i / 6) * R - 1.5, 2 * R, 3);
    }
    c.globalCompositeOperation = 'source-atop';
    const burn = c.createRadialGradient(0, 0, 0, 0, 0, R * 0.5);
    burn.addColorStop(0, 'rgba(18,14,11,.72)');
    burn.addColorStop(0.45, 'rgba(24,18,14,.34)');
    burn.addColorStop(1, 'rgba(24,18,14,0)');
    c.fillStyle = burn;
    c.fillRect(-R, -R, 2 * R, 2 * R);
  });
}

export class RecoverySite {
  /** 随地球自转的场地根节点 */
  readonly frame = new T.Group();
  /** 回收场当地 ENU（米制局部坐标，原点在坪面），供触地烟尘等场景效果共用 */
  enu = new T.Group();
  private padEcef: T.Vector3;
  lampMat = new T.MeshBasicMaterial({ color: 10480127, fog: false });
  towerMat = new T.MeshBasicMaterial({ color: 16766886, fog: false });
  /** 回收场周边泛光灯：灯杆/灯头实体 + 光晕/体积光束 + 实际点光源，夜间自动点亮。 */
  mastMat = new T.MeshStandardMaterial({ color: 4870746, roughness: 0.56, metalness: 0.58, fog: false });
  floodHeadMat = new T.MeshBasicMaterial({ color: 4146765, fog: false, toneMapped: false });
  floodHaloMat = new T.SpriteMaterial({
    map: floodHaloTexture(),
    color: 16766882,
    transparent: true,
    opacity: 0,
    blending: T.AdditiveBlending,
    depthWrite: false,
    fog: false,
    toneMapped: false
  });
  floodBeamMat = new T.ShaderMaterial({
    uniforms: { uOpacity: { value: 0 }, uColor: { value: new T.Color(16766882) } },
    vertexShader: floodBeamVertex,
    fragmentShader: floodBeamFragment,
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
    side: T.DoubleSide
  });
  glowGroup = new T.Group();
  private siteLights: { light: T.PointLight; base: number }[] = [];
  nightK = 0;
  landLamp = { value: 1 };
  landDay = { value: 1 };
  landWet = { value: 0 };
  landFlash = { value: 0 };
  landSun = { value: new T.Vector3(0.38, 0.78, 0.42).normalize() };
  /** 当地太阳高度 sin(仰角) 与纯太阳日照因子（昼夜晴天底噪与天气特效用；landDay 已含阴雨压暗） */
  sunElevation = 0;
  daylight = 1;
  seaTime = { value: 0 };
  landFade = { value: 1 };
  seaFade = { value: 1 };
  /** 最近一帧按相机高度计算出的场地整体淡出系数，供已着陆的回收芯一级同步淡出 */
  lastFade = 1;
  get currentFade() {
    return this.lastFade;
  }
  tmpUp = new T.Vector3();
  private landFadeMats: { mat: T.Material; opacity0: number; transparent0: boolean }[] = [];
  landFadeOn = false;
  /** 海上驳船各部件材质：随视角拉远与海面同步整船淡出，避免海面渐隐后驳船仍清晰悬浮 */
  private bargeFadeMats: { mat: T.Material; opacity0: number }[] = [];
  info: RecoverySiteInfo;
  /** 场地是否位于开阔海面（海上驳船） */
  get isWater() {
    return this.info.type !== "land";
  }
  /** 当地天气特效雨点水花/贴地风丝的基准高度（米，本地 ENU）：陆地平台约 0 m，海上为海面高度 SEA_Y */
  get weatherGroundY() {
    return this.info.type === "land" ? 0 : SEA_Y;
  }
  constructor(site: RecoverySiteInfo) {
    this.info = { ...site };
    this.padEcef = axes(geodeticToEcef(site.lat * DEG, site.lon * DEG, site.alt)).multiplyScalar(1e-3);
    const b = enuBasis(site.lat * DEG, site.lon * DEG);
    const up2 = axes(b.u);
    const basis = new T.Matrix4().makeBasis(axes(b.e), up2, axes(b.n).negate());
    this.enu.quaternion.setFromRotationMatrix(basis);
    this.enu.scale.setScalar(1e-3);
    this.frame.add(this.enu);
    const root = new T.Group();
    this.enu.add(root);
    if (site.type === "land") this.buildLandPad(root);
    else this.buildBarge(root);
  }
  buildLandPad(root: T.Group) {
    const PAD_R = 200, CLEAR_R = 214;
    const blocked = (x: number, z: number) => {
      const rr = Math.hypot(x, z);
      if (rr < CLEAR_R) return true;
      if (Math.abs(z - Math.sin(x * 13e-4) * 22) < 30) return true;
      if (Math.abs(x - 14 - Math.sin(z * 17e-4) * 35) < 30) return true;
      return false;
    };
    const rings = 104, segs = 192, radius = 9500;
    const innerR = PAD_R;
    const size = segs + 1;
    const pos = new Float32Array((rings + 1) * size * 3);
    const ringR = new Float32Array(rings + 1);
    for (let i = 0; i <= rings; i++) {
      const r = innerR + (radius - innerR) * Math.pow(i / rings, 1.7);
      ringR[i] = r;
      for (let j = 0; j <= segs; j++) {
        const a = j / segs * TAU;
        const x = Math.cos(a) * r, z = Math.sin(a) * r;
        const k = (i * size + j) * 3;
        pos[k] = x;
        pos[k + 1] = this.landHeight(x, z);
        pos[k + 2] = z;
      }
    }
    let boundary = 0;
    while (boundary < rings - 1 && ringR[boundary + 1] <= 5600) boundary++;
    const idxNear: number[] = [], idxOuter: number[] = [];
    for (let i = 0; i < rings; i++)
      for (let j = 0; j < segs; j++) {
        const a = i * size + j, b = a + 1, c = a + size, d = c + 1;
        if (i < boundary) idxNear.push(a, b, c, b, d, c);
        else idxOuter.push(a, b, c, b, d, c);
      }
    const mkGeo = (indices: number[]) => {
      const g = new T.BufferGeometry();
      g.setAttribute("position", new T.BufferAttribute(pos, 3));
      g.setIndex(indices);
      g.computeVertexNormals();
      return g;
    };
    const geoNear = mkGeo(idxNear), geoOuter = mkGeo(idxOuter);
    const nearMat = new T.ShaderMaterial({
      uniforms: { noiseMap: { value: noiseMap }, sunDir: this.landSun, day: this.landDay, fade: this.landFade, wet: this.landWet, flash: this.landFlash },
      vertexShader: landGroundVertex,
      fragmentShader: landGroundFragment,
      transparent: false,
      // 与海上局部海面一致：留在不透明队列先于地坪/植被写入深度，同时用自定义 alpha 混合随海拔高度整层淡出，
      // 拉远升高后不会作为一块不透明圆盘压在云层之上。
      blending: T.CustomBlending,
      blendSrc: T.SrcAlphaFactor,
      blendDst: T.OneMinusSrcAlphaFactor,
      depthTest: false,
      depthWrite: true
    });
    const terrainMat = new T.ShaderMaterial({
      uniforms: { noiseMap: { value: noiseMap }, sunDir: this.landSun, day: this.landDay, fade: this.landFade, wet: this.landWet, flash: this.landFlash },
      vertexShader: landGroundVertex,
      fragmentShader: landGroundFragment,
      transparent: true,
      depthWrite: true
    });
    const terrainNear = new T.Mesh(geoNear, nearMat);
    terrainNear.renderOrder = -950;
    root.add(terrainNear);
    const terrainOuter = new T.Mesh(geoOuter, terrainMat);
    terrainOuter.renderOrder = -2;
    root.add(terrainOuter);
    const seed = Math.abs(Math.round(this.info.lat * 1e3)) * 131 + Math.abs(Math.round(this.info.lon * 1e3)) + 17;
    root.add(recoveryFlora({
      seed,
      light: { day: this.landDay, sunDir: this.landSun, lamp: this.landLamp },
      heightAt: (x, z) => this.landHeight(x, z),
      blocked,
      clearR: CLEAR_R,
      fade: this.landFade
    }));
    const rockMat = this.buildLandRocks(root, blocked, seed + 91);
    this.registerLandFadeMat(rockMat);
    const concreteTex = concreteMap();
    concreteTex.repeat.set(6, 6);
    const concrete = new T.MeshStandardMaterial({ map: concreteTex, roughness: 0.9, metalness: 0.03, fog: false });
    const paint2 = new T.MeshStandardMaterial({ color: 2501683, roughness: 0.74, metalness: 0.08, fog: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    const paintLight = new T.MeshStandardMaterial({ color: 14869990, roughness: 0.7, metalness: 0.05, fog: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    this.registerLandFadeMat(concrete);
    this.registerLandFadeMat(paint2);
    this.registerLandFadeMat(paintLight);
    const pad = new T.Mesh(new T.CylinderGeometry(PAD_R, PAD_R, 0.14, 64), concrete);
    pad.position.y = -0.07;
    pad.receiveShadow = true;
    root.add(pad);
    const ring = (radius2: number, width: number, mat: T.Material) => {
      const m2 = new T.Mesh(new T.RingGeometry(radius2 - width / 2, radius2 + width / 2, 96), mat);
      m2.rotation.x = -Math.PI / 2;
      m2.position.y = 6e-3;
      root.add(m2);
    };
    ring(90, 3.2, paintLight);
    ring(82, 2.4, paint2);
    ring(64, 2.2, paintLight);
    this.registerLandFadeMat(this.addCenterEmblem(root, 104));
    const bar2 = (w: number, len: number, mat: T.Material, a: number, d: number) => {
      const geo = new T.PlaneGeometry(w, len);
      geo.rotateX(-Math.PI / 2);
      const m2 = new T.Mesh(geo, mat);
      m2.rotation.y = a;
      m2.position.set(Math.sin(a) * d, 5e-3, Math.cos(a) * d);
      root.add(m2);
    };
    for (let k = 0; k < 4; k++) {
      const a = k * Math.PI / 2;
      bar2(2.4, 28, paintLight, a, 118);
      bar2(2, 16, paint2, a + Math.PI / 4, 162);
    }
    for (const rr of [144, 180]) {
      const segs2 = 48;
      for (let k = 0; k < segs2; k++) {
        if (k % 2) continue;
        const a = k / segs2 * Math.PI * 2;
        const geo = new T.PlaneGeometry(2.2, 16);
        geo.rotateX(-Math.PI / 2);
        const dash = new T.Mesh(geo, paint2);
        dash.position.set(Math.sin(a) * rr, 5e-3, Math.cos(a) * rr);
        dash.rotation.y = a;
        root.add(dash);
      }
    }
    this.registerLandFadeMat(this.mastMat);
    this.registerLandFadeMat(this.floodHeadMat);
    const floodPts: { x: number; z: number }[] = [];
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4;
      floodPts.push({ x: Math.cos(a) * 209, z: Math.sin(a) * 209 });
    }
    this.addFloodlights(root, floodPts, 11.5, 0.5, 19, 22);
    this.addSiteLight(root, 0, 36, 0, 0.11, 0.82, 1.25);
    for (const k of [1, 3, 5, 7]) {
      const p = floodPts[k];
      this.addSiteLight(root, p.x * 0.92, 30, p.z * 0.92, 0.21, 0.68, 1.35);
    }
  }
  /** 添加一盏随夜间系数与场地淡出一起调节的泛光点光源（局部米制坐标，随 enu 缩放到场景 km）。 */
  addSiteLight(root: T.Group, x: number, y: number, z: number, base: number, distance: number, decay: number) {
    const light = new T.PointLight(16768948, 0, distance, decay);
    light.position.set(x, y, z);
    light.visible = false;
    root.add(light);
    this.siteLights.push({ light, base });
  }
  /** 沿场地周边布置泛光灯杆、发光灯头、光晕 Sprite 与朝场心倾斜的体积光束。 */
  addFloodlights(root: T.Group, pts: { x: number; z: number }[], height: number, aimFrac: number, haloSize: number, beamR: number) {
    const mastGeo = new T.CylinderGeometry(0.1, 0.16, 1, 8);
    const headGeo = new T.BoxGeometry(1.7, 0.52, 0.38);
    const beamGeo = new T.ConeGeometry(beamR, 1, 20, 1, true);
    beamGeo.translate(0, -0.5, 0);
    const haloScale = new T.Vector3(haloSize, haloSize, 1);
    const aim = new T.Vector3();
    const down = new T.Vector3(0, -1, 0);
    for (const p of pts) {
      const r = Math.hypot(p.x, p.z) || 1;
      const mast = new T.Mesh(mastGeo, this.mastMat);
      mast.position.set(p.x, height / 2 - 0.12, p.z);
      mast.scale.y = height + 0.24;
      root.add(mast);
      const head = new T.Mesh(headGeo, this.floodHeadMat);
      head.position.set(p.x * (1 - 1.5 / r), height - 0.08, p.z * (1 - 1.5 / r));
      head.lookAt(aim.set(0, height - 3.5, 0));
      root.add(head);
      const halo = new T.Sprite(this.floodHaloMat);
      halo.position.set(head.position.x, height + 0.12, head.position.z);
      halo.scale.copy(haloScale);
      halo.renderOrder = 8;
      this.glowGroup.add(halo);
      const dir = aim.set(p.x * aimFrac, 0, p.z * aimFrac).sub(head.position);
      const len = dir.length();
      dir.normalize();
      const beam = new T.Mesh(beamGeo, this.floodBeamMat);
      beam.position.copy(head.position);
      beam.scale.set(1, len, 1);
      beam.quaternion.setFromUnitVectors(down, dir);
      beam.renderOrder = 7;
      this.glowGroup.add(beam);
    }
    root.add(this.glowGroup);
  }
  /** 按夜间程度与场地淡出系数统一驱动灯头亮度、光晕/光束透明度与点光源强度。 */
  applyNightGlow(fade: number) {
    const night = Math.min(1, Math.max(0, this.nightK));
    const k = night * fade;
    this.glowGroup.visible = k > 2e-3;
    this.floodHaloMat.opacity = 0.92 * k;
    this.floodBeamMat.uniforms.uOpacity.value = 0.07 * k;
    this.floodHeadMat.color.setRGB(0.24 + 1.45 * k, 0.27 + 1.2 * k, 0.31 + 0.86 * k);
    for (const s of this.siteLights) {
      s.light.intensity = s.base * k;
      s.light.visible = s.light.intensity > 5e-4;
    }
  }
  /** 登记陆上回收场中需要随拉远高度一起淡出的普通材质（水泥地坪、涂装、标识、岩石等）。 */
  registerLandFadeMat(mat: T.Material) {
    const m2 = mat;
    if (this.landFadeMats.some((e) => e.mat === mat)) return;
    this.landFadeMats.push({ mat, opacity0: m2.opacity ?? 1, transparent0: !!mat.transparent });
  }
  /** 按 fade 值统一驱动陆上回收场材质透明度；完全清晰时恢复原始透明状态，避免常驻透明队列。 */
  applyLandFade(fade: number) {
    const fading = fade < 0.999;
    for (const e of this.landFadeMats) {
      const m2 = e.mat;
      if (fading) {
        if (!m2.transparent) {
          m2.transparent = true;
          m2.needsUpdate = true;
        }
        m2.opacity = e.opacity0 * fade;
      } else if (this.landFadeOn) {
        m2.opacity = e.opacity0;
        if (m2.transparent !== e.transparent0) {
          m2.transparent = e.transparent0;
          m2.needsUpdate = true;
        }
      }
    }
    this.landFadeOn = fading;
  }
  /** 场坪中央的任务徽标漆面。随日照明暗，边缘和表面带磨损，露出底下的混凝土或钢板。 */
  private addCenterEmblem(root: T.Group, diameter: number, layered = false) {
    const mat = new T.MeshStandardMaterial({
      transparent: true,
      opacity: 0,
      roughness: 0.78,
      metalness: 0.04,
      depthWrite: false,
      depthTest: !layered,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      fog: false,
    });
    const geo = new T.CircleGeometry(diameter / 2, 96).rotateX(-Math.PI / 2);
    const mesh = new T.Mesh(geo, mat);
    mesh.position.y = 7e-3;
    mesh.renderOrder = layered ? -845 : 6;
    mesh.receiveShadow = true;
    root.add(mesh);
    mat.map = emblemMap();
    mat.opacity = 1;
    return mat;
  }
  /** 陆上回收场局部地面高程（米，相对平台顶面 y=0）：场区与平台齐平，远处缓丘 + 地球曲率。 */
  landHeight(x: number, z: number) {
    return rtlsLandHeight(x, z, this.info.alt);
  }
  /** 场区周边散落岩石，补足近中景地表细节。 */
  buildLandRocks(root: T.Group, blocked: (x: number, z: number) => boolean, seed: number) {
    const random = rand(seed);
    const max = 54;
    const rockMat = new T.MeshStandardMaterial({ color: 9274745, roughness: 0.94, metalness: 0.02, fog: false });
    const mesh = new T.InstancedMesh(
      new T.IcosahedronGeometry(1, 1),
      rockMat,
      max
    );
    const m2 = new T.Matrix4(), p = new T.Vector3(), q = new T.Quaternion(), s = new T.Vector3(), e = new T.Euler(), col = new T.Color();
    let n = 0, guard = 0;
    while (n < max && guard++ < 1e3) {
      const a = random() * TAU;
      const r = 360 + Math.pow(random(), 1.35) * 3200;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (blocked(x, z)) continue;
      const size = 0.65 + Math.pow(random(), 1.7) * 2.4;
      s.set(size * (0.8 + random() * 0.5), size * (0.5 + random() * 0.45), size * (0.75 + random() * 0.5));
      e.set((random() - 0.5) * 0.55, random() * TAU, (random() - 0.5) * 0.55);
      q.setFromEuler(e);
      p.set(x, this.landHeight(x, z) + s.y * 0.22, z);
      m2.compose(p, q, s);
      mesh.setMatrixAt(n, m2);
      const g = 0.76 + random() * 0.4;
      col.setRGB(g * 0.93, g * 0.9, g * 0.84);
      mesh.setColorAt(n, col);
      n++;
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.frustumCulled = false;
    root.add(mesh);
    return rockMat;
  }
  /**
   * 登记海上驳船中需要随海面一起淡出的材质。
   * 甲板 / 船壳等原本在 opaque 队列里靠 renderOrder 排在箭体之前（且关闭深度测试避免与地球椭球冲突），
   * 不能简单切成 transparent=true（会掉进透明队列盖住箭体），因此改用 CustomBlending 的 SrcAlpha 混合，
   * 继续留在 opaque 队列里按 renderOrder 分层绘制并参与 alpha 淡出。
   */
  registerBargeFadeMat(mat: T.Material, opaqueAlphaBlend = false) {
    if (this.bargeFadeMats.some((e) => e.mat === mat)) return;
    const m2 = mat;
    if (opaqueAlphaBlend) {
      m2.transparent = false;
      m2.blending = T.CustomBlending;
      m2.blendSrc = T.SrcAlphaFactor;
      m2.blendDst = T.OneMinusSrcAlphaFactor;
      m2.blendEquation = T.AddEquation;
      m2.needsUpdate = true;
    }
    this.bargeFadeMats.push({ mat, opacity0: m2.opacity ?? 1 });
  }
  applyBargeFade(fade: number) {
    for (const e of this.bargeFadeMats) e.mat.opacity = e.opacity0 * fade;
  }
  buildBarge(root: T.Group) {
    const RINGS2 = 84, SEGS2 = 144, R2 = 36e3;
    const size = SEGS2 + 1;
    const pos = new Float32Array((RINGS2 + 1) * size * 3);
    const idx: number[] = [];
    for (let i = 0; i <= RINGS2; i++) {
      const r = R2 * Math.pow(i / RINGS2, 2.15);
      for (let j = 0; j <= SEGS2; j++) {
        const a = j / SEGS2 * TAU;
        const k = (i * size + j) * 3;
        pos[k] = Math.cos(a) * r;
        pos[k + 1] = 0;
        pos[k + 2] = Math.sin(a) * r;
      }
    }
    for (let i = 0; i < RINGS2; i++)
      for (let j = 0; j < SEGS2; j++) {
        const a = i * size + j, b = a + 1, c = a + size, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    const seaGeo = new T.BufferGeometry();
    seaGeo.setAttribute("position", new T.BufferAttribute(pos, 3));
    seaGeo.setIndex(idx);
    const seaMat = new T.ShaderMaterial({
      uniforms: {
        noiseMap: { value: noiseMap },
        sunDir: this.landSun,
        day: this.landDay,
        uTime: this.seaTime,
        uFade: this.seaFade,
        uFlash: this.landFlash
      },
      vertexShader: seaVertex,
      fragmentShader: seaFragment,
      side: T.DoubleSide,
      transparent: false,
      // 保持在不透明队列中排在驳船之前（靠 renderOrder 分层），同时启用真正的 alpha 混合：
      // 拉远时与发射场地表一样平滑淡出、径向边缘渐隐，避免局部海面形成不透明大圆盘盖住云层。
      blending: T.CustomBlending,
      blendSrc: T.SrcAlphaFactor,
      blendDst: T.OneMinusSrcAlphaFactor,
      depthTest: false,
      depthWrite: true,
      fog: false
    });
    const sea = new T.Mesh(seaGeo, seaMat);
    sea.position.y = SEA_Y;
    sea.renderOrder = -900;
    sea.frustumCulled = false;
    root.add(sea);
    const deckRoot = new T.Group();
    root.add(deckRoot);
    const shape = bargePlanShape();
    const deckMat = new T.MeshStandardMaterial({ map: bargeDeckMap(), roughness: 0.82, metalness: 0.26, fog: false, depthTest: false });
    const hullMat = new T.MeshStandardMaterial({ color: 1844269, roughness: 0.58, metalness: 0.42, fog: false, depthTest: false });
    const trimMat = new T.MeshStandardMaterial({ color: 1317408, roughness: 0.62, metalness: 0.38, fog: false, depthTest: false });
    const railMat = new T.MeshStandardMaterial({ color: 3359053, roughness: 0.45, metalness: 0.55, fog: false, depthTest: false });
    const bootMat = new T.MeshStandardMaterial({ color: 14080472, roughness: 0.62, metalness: 0.12, fog: false, depthTest: false });
    const paintLight = new T.MeshStandardMaterial({ color: 14738664, roughness: 0.65, metalness: 0.1, fog: false, depthTest: false });
    const paint2 = new T.MeshStandardMaterial({ color: 2106925, roughness: 0.68, metalness: 0.12, fog: false, depthTest: false });
    const yellowMat = new T.MeshStandardMaterial({ color: 14133552, roughness: 0.6, metalness: 0.15, fog: false, depthTest: false });
    for (const m2 of [deckMat, hullMat, trimMat, railMat, bootMat, paintLight, paint2, yellowMat]) {
      this.registerBargeFadeMat(m2, true);
    }
    const contour = bargeContour(shape);
    const deckTop = new T.Mesh(bargeCapGeometry(contour, 0), deckMat);
    deckTop.receiveShadow = true;
    deckTop.renderOrder = -860;
    deckRoot.add(deckTop);
    const hullSide = new T.Mesh(
      bargeSideGeometry(contour, [
        { y0: SEA_Y, y1: SEA_Y + 0.24 },
        // 白色水线漆带（紧贴水面）
        { y0: SEA_Y + 0.24, y1: -1.38 },
        // 干舷深色钢壳下段
        { y0: -1.38, y1: -1.26 },
        // 舷侧护舷钢带
        { y0: -1.26, y1: -0.55 },
        // 干舷深色钢壳上段
        { y0: -0.55, y1: 0 }
        // 甲板舷边钢带
      ]),
      [bootMat, hullMat, railMat, hullMat, trimMat]
    );
    hullSide.receiveShadow = true;
    hullSide.renderOrder = -870;
    deckRoot.add(hullSide);
    const flatRect = (w: number, len: number, mat: T.Material, x = 0, z = 0, a = 0) => {
      const geo = new T.PlaneGeometry(w, len);
      geo.rotateX(-Math.PI / 2);
      const m2 = new T.Mesh(geo, mat);
      m2.position.set(x, 6e-3, z);
      m2.rotation.y = a;
      m2.renderOrder = -850;
      deckRoot.add(m2);
    };
    const strip = (x1: number, z1: number, x2: number, z2: number, width: number, mat: T.Material) => {
      const dx = x2 - x1, dz = z2 - z1, len = Math.hypot(dx, dz);
      if (len < 0.05) return;
      const geo = new T.PlaneGeometry(width, len);
      geo.rotateX(-Math.PI / 2);
      const m2 = new T.Mesh(geo, mat);
      m2.position.set((x1 + x2) / 2, 4e-3, (z1 + z2) / 2);
      m2.rotation.y = Math.atan2(dx, dz);
      m2.renderOrder = -850;
      deckRoot.add(m2);
    };
    const border = bargePlanShape(6).getPoints(18);
    for (let i = 0; i < border.length; i++) {
      const a = border[i], b = border[(i + 1) % border.length];
      strip(a.x, -a.y, b.x, -b.y, 2.6, yellowMat);
    }
    const ring = (radius: number, width: number, mat: T.Material) => {
      const m2 = new T.Mesh(new T.RingGeometry(radius - width / 2, radius + width / 2, 96), mat);
      m2.rotation.x = -Math.PI / 2;
      m2.position.y = 6e-3;
      m2.renderOrder = -850;
      deckRoot.add(m2);
    };
    ring(86, 3.4, paintLight);
    ring(79, 2.4, paint2);
    ring(62, 2.2, paintLight);
    this.registerBargeFadeMat(this.addCenterEmblem(deckRoot, 104, true));
    for (let k = 0; k < 4; k++) {
      const a = k * Math.PI / 2;
      flatRect(2.6, 28, paintLight, Math.sin(a) * 114, Math.cos(a) * 114, a);
      flatRect(2.2, 15, paintLight, Math.sin(a + Math.PI / 4) * 126, Math.cos(a + Math.PI / 4) * 126, a + Math.PI / 4);
    }
    const hullLabel = (draw: (c: CanvasRenderingContext2D, w: number, h2: number) => void, w: number, h2: number) => {
      const cv = document.createElement("canvas");
      cv.width = w;
      cv.height = h2;
      const c = cv.getContext("2d")!;
      draw(c, w, h2);
      const tex = new T.CanvasTexture(cv);
      tex.colorSpace = T.SRGBColorSpace;
      tex.anisotropy = 8;
      const mat = new T.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false });
      return mat;
    };
    const nameMat = hullLabel((c: CanvasRenderingContext2D, w: number, h2: number) => {
      c.clearRect(0, 0, w, h2);
      c.fillStyle = "rgba(232,238,240,.92)";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.font = '700 86px "Microsoft YaHei","PingFang SC",sans-serif';
      c.fillText("海上回收平台", w / 2, h2 * 0.4);
      c.font = '600 30px "Segoe UI",Arial,sans-serif';
      c.fillStyle = "rgba(208,220,226,.78)";
      c.fillText("SEA RECOVERY BARGE  ·  RU-01", w / 2, h2 * 0.78);
    }, 1024, 160);
    const draftMat = hullLabel((c: CanvasRenderingContext2D, w: number, h2: number) => {
      c.clearRect(0, 0, w, h2);
      c.strokeStyle = "rgba(230,236,238,.86)";
      c.fillStyle = "rgba(230,236,238,.88)";
      c.lineWidth = 6;
      c.font = "700 30px Arial,sans-serif";
      c.textAlign = "left";
      c.textBaseline = "middle";
      const marks = ["4M", "3M", "2M", "1M"];
      for (let i = 0; i < marks.length; i++) {
        const y = 30 + i * 62;
        c.beginPath();
        c.moveTo(10, y);
        c.lineTo(i % 2 ? 46 : 72, y);
        c.stroke();
        c.fillText(marks[i], 50, y - 16);
      }
    }, 128, 300);
    const addSideDecal = (mat: T.Material, x: number, y: number, z: number, w: number, h2: number, flip: boolean) => {
      const geo = new T.PlaneGeometry(w, h2);
      const m2 = new T.Mesh(geo, mat);
      m2.position.set(x, y, z);
      if (flip) m2.rotation.y = Math.PI;
      m2.renderOrder = -840;
      deckRoot.add(m2);
    };
    this.registerBargeFadeMat(nameMat);
    this.registerBargeFadeMat(draftMat);
    for (const sz of [-1, 1]) {
      const z = sz * 150.08;
      addSideDecal(nameMat, -35, -1.48, z, 10.6, 1.66, sz < 0);
      addSideDecal(draftMat, 112, -1.5, z, 0.86, 2, sz < 0);
      addSideDecal(draftMat, -166, -1.5, z, 0.86, 2, sz < 0);
    }
    this.registerBargeFadeMat(this.mastMat, true);
    this.registerBargeFadeMat(this.floodHeadMat, true);
    const floodPts: { x: number; z: number }[] = [];
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        floodPts.push({ x: sx * 208, z: sz * 82 });
        floodPts.push({ x: sx * 100, z: sz * 139 });
      }
    }
    this.addFloodlights(root, floodPts, 8.5, 0.22, 14, 15);
    this.addSiteLight(root, 0, 32, 0, 0.11, 0.68, 1.25);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) this.addSiteLight(root, sx * 130, 26, sz * 75, 0.21, 0.52, 1.3);
    }
  }
  /** 只更新位置和地球自转角，机位在场景其余部分之前需要它。 */
  place(center: T.Vector3, gmst: number) {
    this.frame.rotation.y = gmst;
    this.frame.position.copy(this.padEcef).applyQuaternion(this.frame.quaternion).add(center);
  }

  /** 逐帧定位到地表落点并驱动灯光呼吸与日照；weather 非空时按当地阴雨压暗天光、湿润地表并响应云闪。 */
  update(center: T.Vector3, gmst: number, t: number, sunDir: T.Vector3, weather?: SiteWeather | null, flash = 0) {
    this.place(center, gmst);
    if (sunDir) {
      this.landSun.value.copy(sunDir);
      this.tmpUp.set(0, 1, 0).applyQuaternion(this.enu.quaternion).applyQuaternion(this.frame.quaternion);
      const elev = this.tmpUp.dot(sunDir);
      this.sunElevation = elev;
      const d = Math.min(1, Math.max(0, (elev + 0.16) / 0.37));
      const baseDay = d * d * (3 - 2 * d);
      this.daylight = baseDay;
      const cloud = weather ? Math.min(1, Math.max(0, weather.cloud)) : 0;
      const rain = weather ? Math.min(1, Math.max(0, Math.max(weather.rain, weather.thunder * 0.7))) : 0;
      const thunder = weather ? Math.min(1, Math.max(0, weather.thunder)) : 0;
      const shade = weather ? Math.max(0.18, (1 - cloud * 0.6 - thunder * 0.08) * (1 - rain * 0.1)) : 1;
      this.landDay.value = baseDay * shade;
      this.landWet.value = weather ? smoothstep(0.025, 0.78, rain) : 0;
    }
    this.landFlash.value = flash;
    this.seaTime.value = t;
    this.nightK = 1 - this.landDay.value;
    this.applyNightGlow(this.info.type === "land" ? this.landFade.value : this.seaFade.value);
    const pulse = 0.55 + 0.45 * Math.pow(0.5 + 0.5 * Math.sin(t * 3.1), 3);
    this.lampMat.color.setRGB(0.38 + 1.5 * pulse, 0.92 + 1.3 * pulse, 1.05 + 1.2 * pulse);
    const slow = 0.5 + 0.5 * Math.sin(t * 0.9);
    this.towerMat.color.setRGB(1.1 + 0.8 * slow, 0.82 + 0.45 * slow, 0.55 + 0.2 * slow);
  }
  setRange(camera: T.Camera, enabled = true) {
    const d = camera.position.distanceTo(this.frame.position);
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.enu.quaternion).applyQuaternion(this.frame.quaternion);
    const height = Math.abs(camera.position.clone().sub(this.frame.position).dot(this.tmpUp));
    const fade = enabled ? 1 - smoothstep(2, 5.5, height) : 0;
    this.lastFade = fade;
    if (this.info.type === "land") {
      this.landFade.value = fade;
      this.frame.visible = enabled && fade > 15e-4 && d < 31;
      this.seaFade.value = fade;
      this.applyLandFade(fade);
    } else {
      this.seaFade.value = fade;
      this.applyBargeFade(fade);
      this.frame.visible = enabled && fade > 15e-4 && d < 31;
    }
    this.applyNightGlow(fade);
  }
  /**
   * 防穿地：把场景世界坐标下的相机限制在回收场当地地表（陆地地形 / 海面与驳船甲板）之上。
   * 相机位置会沿当地天顶抬升到安全净空，不改变水平环绕位置。
   */
  clampCameraAboveGround(posWorld: T.Vector3, clearanceM = 3.2) {
    this.enu.updateWorldMatrix(true, true);
    const local2 = this.enu.worldToLocal(posWorld.clone());
    if (Math.hypot(local2.x, local2.z) > RECOVERY_SITE_NEAR_RANGE_M) return;
    const ground = this.info.type === "land" ? rtlsLandHeight(local2.x, local2.z, this.info.alt) : 0;
    const minY = ground + clearanceM;
    if (local2.y < minY) {
      local2.y = minY;
      posWorld.copy(this.enu.localToWorld(local2));
    }
  }
}

export const RECOVERY_SITE_NEAR_RANGE_M = 2e4;
