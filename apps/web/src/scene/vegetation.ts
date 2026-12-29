/** 远处树冠。每个林丛由若干深度独立的树冠组成，法线重建和叶缘噪声共享太阳方向。 */
import * as T from 'three';
import { storm, STORM_GLSL } from './weather';
import { rand } from './util';
/** 用固定种子的分枝生成 16 种树冠。RG 是朝向，B 是遮蔽和叶色变化，A 保留枝间缝隙。
 * 深度只在初始化时用来选出前排枝叶，GPU 每个片元只需一次带 mip 的采样。 */
function makeCrowns() {
  const tile = 128,
    size = 4 * tile;
  const pixels = new Uint8ClampedArray(size * size * 4);
  const depth = new Float32Array(size * size).fill(-Infinity);
  const random = rand(99494);
  for (let i = 0; i < 16; i++) {
    const x0 = (i % 4) * tile,
      y0 = Math.floor(i / 4) * tile;
    const width = 0.86 + 0.14 * random();
    const height = 0.87 + 0.13 * random();
    const skew = (random() - 0.5) * 0.23;
    for (let j = 0; j < 39; j++) {
      const a = j * 2.39996 + random() * 0.51;
      const r = 0.67 * Math.sqrt((j + random()) / 39);
      const y = r * Math.sin(a) * height;
      const x = r * Math.cos(a) * width + skew * y;
      const z = Math.sqrt(0.52 - r * r) * (0.41 + 0.42 * random());
      const radius = (0.16 + random() * 0.145) * (1.1 - 0.42 * r);
      const shade = 0.6 + 0.38 * random();
      // 枝端的每簇小叶均有独立的法线和明暗，外轮廓比树心更疏。
      for (let m = 0; m < 205; m++) {
        const b = random() * Math.PI * 2;
        const d = Math.sqrt(random());
        const u = Math.cos(b) * d,
          v = Math.sin(b) * d;
        const cx = 64 * (1 + x + u * radius * 1.19),
          cy = 64 * (1 + y + v * radius);
        const front = Math.sqrt(1 - d * d);
        const cz = z + radius * (front + 0.49 * random());
        const span = 0.54 + random() * 1.77 * (1.11 - 0.34 * d);
        const nx = 128 + 75 * x + 53 * u + (random() - 0.5) * 86;
        const ny = 132 + 79 * y + 68 * v + (random() - 0.5) * 98;
        const lum = (0.53 + 0.59 * random()) * (0.27 + 0.84 * front) * shade * (0.62 + cz * 0.55);
        for (let l = Math.max(1, Math.floor(cy - span)); l <= Math.min(tile - 2, cy + span); l++) {
          for (let k = Math.max(1, Math.floor(cx - span)); k <= Math.min(tile - 2, cx + span); k++) {
            const q = ((k - cx) ** 2 + 1.6 * (l - cy) ** 2) / (span * span);
            if (q > 1) continue;
            const p = (y0 + l) * size + x0 + k;
            if (depth[p] > cz) continue;
            depth[p] = cz;
            pixels[p * 4] = nx;
            pixels[p * 4 + 1] = ny;
            pixels[p * 4 + 2] = lum * (230 - 72 * q);
            pixels[p * 4 + 3] = 255;
          }
        }
      }
    }
  }
  const map = new T.DataTexture(new Uint8Array(pixels.buffer), size, size);
  map.minFilter = T.LinearMipmapLinearFilter;
  map.magFilter = T.LinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}
const crowns = makeCrowns();

export interface SkyLight {
  day: T.IUniform<number>;
  sunDir: T.IUniform<T.Vector3>;
}

const vertexShader = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec4 tree;
attribute vec3 variation;
uniform vec3 sunDir;
varying vec2 plane;
varying vec3 leaf,light;
varying float range;
void main(){
  leaf=variation;
  plane=position.xy*2.;
  light=mat3(viewMatrix)*sunDir;
  float radius=tree.w;
  vec3 center=tree.xyz;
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
    light=vec3(dot(light.xy,side),dot(light.xy,vertical),light.z);
    float width=radius*(1.03+variation.z*.36);
    float height=mix(radius*(.98+.31*variation.y),width,up.z*up.z);
    eye.xy+=(side*width*plane.x+vertical*height*plane.y)*.00132;
  #endif
  range=length(eye.xyz);
  gl_Position=projectionMatrix*eye;
  #include <logdepthbuf_vertex>
}`;

const fragmentShader = /* glsl */ `
#include <logdepthbuf_pars_fragment>
varying vec2 plane;
varying vec3 leaf,light;
varying float range;
uniform sampler2D crowns;
uniform float day,arid;
${STORM_GLSL}
void main(){
  float r=length(plane);
  #ifdef GROUND
    if(r>.98)discard;
    gl_FragColor=vec4(.008,.016,.011,.64*(1.-smoothstep(.21,.98,r))*(1.-smoothstep(.59,1.84,range)));
  #else
    vec2 cell=floor(fract(leaf.zy*17.3)*4.);
    vec4 sampleLeaf=texture2D(crowns,(cell+.5+.5*plane)*.25);
    if(sampleLeaf.a<.31)discard;
    float alpha=smoothstep(.31,.73,sampleLeaf.a);
    vec3 packedLeaf=sampleLeaf.rgb/sampleLeaf.a;
    vec2 n=2.*packedLeaf.rg-1.;
    vec3 normal=normalize(vec3(n,sqrt(max(.016,1.-dot(n,n)))));
    float ndl=clamp(.36+.85*dot(normal,light),.025,1.);
    float ao=smoothstep(-.92,.43,plane.y+.127);
    float lum=(.63+.64*leaf.y)*(.21+1.65*packedLeaf.b);
    vec3 deep=mix(vec3(.012,.036,.018),vec3(.073,.065,.029),arid);
    vec3 top=mix(vec3(.105,.151,.039),vec3(.242,.202,.061),arid);
    vec3 foliage=mix(deep,top,((.57*ao+.43)+.2*n.y)*(.21+.65*leaf.x+.15*packedLeaf.b));
    foliage*=lum*(.36+.865*ndl)*(.38+.72*ao)*(.035+.965*day)*(1.-.5*storm.w);
    foliage+=foliage*storm.z*vec3(2.2,2.6,3.4);
    vec3 air=mix(vec3(.004,.008,.02),vec3(.462,.693,.894),day);
    air=overcast(air,day);
    float mist=1.-exp(-range*(.368+1.1*storm.y));
    gl_FragColor=vec4(mix(foliage,air,mist),alpha);
  #endif
  #include <logdepthbuf_fragment>
}`;

export function forest(site: string, light: SkyLight, coast: T.Vector2) {
  const root = new T.Group();
  root.name = '场区防风林';
  const random = rand(193);
  const arid = site === 'jiuquan' || site === 'baikonur';
  const trees: number[] = [],
    variation: number[] = [];
  const clusters = arid ? 810 : 2350;
  for (let k = 0; k < clusters; k++) {
    const t = random() * Math.PI * 2;
    const r = 117 + random() ** 1.62 * 1300;
    if (r > 800 && random() < (r - 800) / 636) continue;
    const cx = Math.cos(t) * r,
      cz = Math.sin(t) * r;
    const shade = random();
    const size = (arid ? 0.62 : 1) * (2.38 + random() * 3.86);
    const count = 4 + Math.floor(random() * 10);
    for (let j = 0; j < count; j++) {
      const radius = size * (0.53 + 0.64 * random());
      const x = cx + (random() - 0.5) * size * 6.2;
      const z = cz + (random() - 0.5) * size * 5.36;
      if (x * coast.x + z * coast.y > 689 || Math.abs(x - 21 - bend(z)) < 11 || Math.abs(z + 57 + bend(x)) < 12) continue;
      if (Math.abs(x) < 106 && Math.abs(z) < 102) continue;
      if (x > -110 && x < 124 && z < -87 && z > -205) continue;
      if (x > -328 && x < -151 && z < -246 && z > -413) continue;
      const base = -8.47 - (x * x + z * z) / 12756274;
      trees.push(x, base, z, radius);
      variation.push(0.77 * shade + 0.23 * random(), random(), random());
    }
  }
  const base = new T.PlaneGeometry(1, 1);
  const geo = new T.InstancedBufferGeometry();
  geo.instanceCount = trees.length / 4;
  geo.setIndex(base.index);
  geo.setAttribute('position', base.attributes.position);
  geo.setAttribute('tree', new T.InstancedBufferAttribute(new Float32Array(trees), 4));
  geo.setAttribute('variation', new T.InstancedBufferAttribute(new Float32Array(variation), 3));
  for (const ground of [true, false]) {
    const mat = new T.ShaderMaterial({
      uniforms: { ...light, storm, crowns: { value: crowns }, arid: { value: +arid } },
      vertexShader,
      fragmentShader,
      defines: ground ? { GROUND: 1 } : {},
      transparent: ground,
      depthWrite: !ground,
      side: ground ? T.DoubleSide : T.FrontSide,
      alphaToCoverage: !ground,
    });
    mat.forceSinglePass = true;
    const mesh = new T.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = ground ? -1 : 0;
    root.add(mesh);
  }
  return root;
}

function bend(t: number) {
  return T.MathUtils.smoothstep(Math.abs(t), 390, 1190) * Math.sin(t * 0.0036) * 117;
}
