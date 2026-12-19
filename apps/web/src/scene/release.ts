/** 级间环、助推连接点和罩底法兰附近的短时排气。跟随分离体，不占用全局粒子池。 */
import * as T from 'three';
import type { DebrisSnap, VehicleGeometry } from '@rocket-up/core';
import { rand } from './util';
import { TAU } from './hardware';
import { noiseMap } from './noise';

const vertexShader = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec3 start,velocity;
attribute vec4 variation;
uniform float elapsed;
varying vec2 plane;
varying vec3 flow;
varying float alpha;
void main(){
  float t=max(0.,elapsed-.042*variation.w);
  float life=.48+.67*variation.x;
  float age=clamp(t/life,0.,1.);
  float radius=(.115+t*2.14)*(.41+variation.y);
  vec4 eye=modelViewMatrix*vec4(start+velocity*t,1.);
  eye.xy+=position.xy*radius*.001;
  plane=position.xy;
  flow=vec3(variation.zw+vec2(t*.068,.024*t),.18+t*.12);
  alpha=variation.z*.47*smoothstep(0.,.047,t)*(1.-smoothstep(.017,1.,age));
  gl_Position=projectionMatrix*eye;
  #include <logdepthbuf_vertex>
}`;
const fragmentShader = /* glsl */ `
#include <logdepthbuf_pars_fragment>
varying vec2 plane;
varying vec3 flow;
varying float alpha;
uniform sampler2D noiseMap;
void main(){
  float d=dot(plane,plane)*4.;
  if(d>1.||alpha<.002)discard;
  #include <logdepthbuf_fragment>
  vec2 f=texture2D(noiseMap,flow.xy+plane*flow.z).rg;
  float density=smoothstep(.17,.71,f.x*.38+f.y*.62-.33*d)*(1.-smoothstep(.12,1.,d));
  gl_FragColor=vec4(vec3(.89,.94,.98),alpha*density);
}`;

export function releaseGas(g: VehicleGeometry, kind: DebrisSnap['kind'], index: number, height: number) {
  if (kind === 'upper') return null;
  const starts: number[] = [],
    speed: number[] = [],
    seed: number[] = [];
  const random = rand(83297 + index * 25);
  const b = g.boosters;
  const n = kind === 'booster' ? 36 : kind === 'stage' ? 128 : 77;
  for (let k = 0; k < n; k++) {
    seed.push(random(), random(), random(), random());
    if (kind === 'booster' && b) {
      starts.push((random() - 0.5) * 0.22, k % 2 ? b.length - 0.38 * b.diameter : b.length * 0.21, -b.diameter * 0.5);
      speed.push((random() - 0.5) * 5.3, (random() - 0.5) * 3.3, -2.1 - random() * 2.4);
    } else {
      const half = kind === 'fairing';
      const a = half ? Math.PI * (random() + (index ? 0 : 1)) : TAU * random();
      const r = half ? g.stages[g.stages.length - 1].diameter * 0.5 : g.stages[index + 1].diameter * 0.5;
      const v = 1.4 + random() * (half ? 2.4 : 4.1);
      starts.push(r * Math.sin(a), half ? 0.035 : height, r * Math.cos(a));
      speed.push(v * Math.sin(a), 0.25 + (random() - 0.5) * 2.54, v * Math.cos(a));
    }
  }
  const base = new T.PlaneGeometry(1, 1);
  const geo = new T.InstancedBufferGeometry();
  geo.setAttribute('position', base.attributes.position);
  geo.setIndex(base.index);
  geo.setAttribute('start', new T.InstancedBufferAttribute(new Float32Array(starts), 3));
  geo.setAttribute('velocity', new T.InstancedBufferAttribute(new Float32Array(speed), 3));
  geo.setAttribute('variation', new T.InstancedBufferAttribute(new Float32Array(seed), 4));
  geo.instanceCount = n;
  const mat = new T.ShaderMaterial({
    uniforms: { elapsed: { value: 0 }, noiseMap: { value: noiseMap } },
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new T.Mesh(geo, mat);
  mesh.name = '分离接口排气';
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  return mesh;
}
