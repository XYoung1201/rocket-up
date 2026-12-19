/** 远处树冠。每个林丛由若干深度独立的树冠组成，法线重建和叶缘噪声共享太阳方向。 */
import * as T from 'three';
import { rand } from './util';
import { noiseMap } from './noise';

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
uniform sampler2D noiseMap;
uniform float day,arid;
void main(){
  float r=length(plane);
  #ifdef GROUND
    if(r>.98)discard;
    gl_FragColor=vec4(.008,.016,.011,.64*(1.-smoothstep(.21,.98,r))*(1.-smoothstep(.59,1.84,range)));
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
    foliage*=lum*(.34+.86*ndl)*(.36+.73*ao)*(.035+.965*day);
    vec3 air=mix(vec3(.004,.008,.02),vec3(.462,.693,.894),day);
    float mist=1.-exp(-range*.368);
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
      uniforms: { ...light, noiseMap: { value: noiseMap }, arid: { value: +arid } },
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
