/** 着陆烟尘。尾焰吹起的尘环贴地向外翻卷，触地后缓慢抬升、变薄。 */
import * as T from 'three';
import { noiseMap } from './noise';
import { rand } from './util';
import { ease } from './kinematics';

const COUNT = 220;
const LIFE = 7.5;

const vertexShader = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec4 puff;
attribute vec3 state;
varying vec2 plane;
varying float alpha, seed, low, height;
uniform vec2 origin;
void main(){
  plane=position.xy*2.;
  float c=cos(state.y),s=sin(state.y);
  vec4 eye=modelViewMatrix*vec4(puff.xyz,1.);
  vec2 span=mat2(c,s,-s,c)*position.xy*puff.w*2.;
  eye.xy+=span*.001;
  // 片元离地高度。公告板切进地面的部分提前淡出，不留直线切口。
  height=(puff.y+dot(span,normalize(mat3(modelViewMatrix)[1]).xy))/puff.w;
  alpha=state.x;
  seed=state.z;
  low=exp(-distance(puff.xz,origin)*.055)*(1.-smoothstep(4.,30.,puff.y));
  gl_Position=projectionMatrix*eye;
  #include <logdepthbuf_vertex>
}`;

const fragmentShader = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform sampler2D noiseMap;
uniform vec3 tint, glow;
uniform float day;
varying vec2 plane;
varying float alpha, seed, low, height;
void main(){
  #include <logdepthbuf_fragment>
  float r=length(plane);
  if(r>1.)discard;
  vec2 base=vec2(seed*17.31,seed*9.17);
  vec3 a=texture2D(noiseMap,plane*.17+base).rgb-.5;
  vec3 b=texture2D(noiseMap,plane*.43+base.yx*1.7).rgb-.5;
  float lobe=a.r+a.g*.7+b.b*.6;
  float body=(1.-smoothstep(.2,1.,r+lobe*.62))*(1.-smoothstep(.55,1.,r));
  float density=clamp(body*(.62+.7*(b.g+.35))*alpha*smoothstep(0.,.42,height),0.,1.);
  if(density<.003)discard;
  float shade=clamp(.7+.34*plane.y+b.r*1.1+a.g*.8,.3,1.2);
  vec3 col=tint*shade*(.045+.955*day)+glow*low*(.8+b.g);
  gl_FragColor=vec4(col*density,density);
}`;

interface Puff {
  angle: number;
  born: number;
  speed: number;
  size: number;
  spin: number;
  seed: number;
  power: number;
  x: number;
  z: number;
}

export class LandingDust {
  readonly mesh: T.Mesh<T.InstancedBufferGeometry, T.ShaderMaterial>;
  private puffs: Puff[] = [];
  private random = rand(8123);
  private clock = 0;
  private emitted = 0;
  private next = 0;

  constructor(private sea: boolean) {
    const plane = new T.PlaneGeometry(1, 1);
    const geo = new T.InstancedBufferGeometry();
    geo.setIndex(plane.index);
    geo.setAttribute('position', plane.attributes.position);
    for (const [name, n] of [
      ['puff', 4],
      ['state', 3],
    ] as const)
      geo.setAttribute(name, new T.InstancedBufferAttribute(new Float32Array(COUNT * n), n).setUsage(T.DynamicDrawUsage));
    geo.instanceCount = 0;
    const mat = new T.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        noiseMap: { value: noiseMap },
        // 海上驳船扬起的是水雾，陆地场坪扬起浅褐色粉尘。
        tint: { value: sea ? new T.Color(0.8, 0.86, 0.9) : new T.Color(0.68, 0.61, 0.5) },
        glow: { value: new T.Color(0, 0, 0) },
        day: { value: 1 },
        origin: { value: new T.Vector2() },
      },
      transparent: true,
      depthWrite: false,
      blending: T.CustomBlending,
      blendSrc: T.OneFactor,
      blendDst: T.OneMinusSrcAlphaFactor,
    });
    this.mesh = new T.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 9;
  }

  reset() {
    this.puffs = [];
    this.clock = this.emitted = this.next = 0;
    this.mesh.geometry.instanceCount = 0;
  }

  /** wash 为尾焰吹地强度 0..1，(x, z) 为落点，坐标是着陆场东、南方向的米。 */
  update(dt: number, wash: number, x: number, z: number, day: number, flame: T.Color, fade: number) {
    this.clock += dt;
    if (wash > 0.01) {
      this.emitted += dt * (18 + 52 * wash);
      for (; this.emitted >= 1; this.emitted--) {
        const p: Puff = {
          angle: this.random() * Math.PI * 2,
          born: this.clock - this.random() * dt,
          speed: (0.55 + 0.75 * this.random()) * (0.5 + 0.5 * wash),
          size: 0.7 + 0.7 * this.random(),
          spin: this.random() * 6.28,
          seed: this.random(),
          power: wash,
          x,
          z,
        };
        this.puffs[this.next] = p;
        this.next = (this.next + 1) % COUNT;
      }
    }
    const geo = this.mesh.geometry;
    const puff = geo.getAttribute('puff') as T.InstancedBufferAttribute;
    const state = geo.getAttribute('state') as T.InstancedBufferAttribute;
    let n = 0;
    for (const p of this.puffs) {
      const age = this.clock - p.born;
      if (age < 0 || age > LIFE) continue;
      const u = age / LIFE;
      // 高速贴地外流在十几米外减速，随后卷起。
      const reach = 5 + p.speed * 62 * (1 - Math.exp(-age * 1.15));
      const size = p.size * (3 + 13.5 * (1 - Math.exp(-age * 0.55)));
      const y = size * 0.3 + p.speed * (this.sea ? 5 : 9) * u * u * 2.1;
      puff.setXYZW(n, p.x + Math.cos(p.angle) * reach, y, p.z + Math.sin(p.angle) * reach, size);
      state.setXYZ(n, 0.42 * p.power * ease(age, 0, 0.35) * (1 - ease(u, 0.12, 1)) ** 1.4 * fade, p.spin + age * 0.16 * (p.seed - 0.5), p.seed);
      n++;
    }
    geo.instanceCount = n;
    this.mesh.visible = n > 0;
    puff.needsUpdate = state.needsUpdate = true;
    const u = this.mesh.material.uniforms;
    u.day.value = day;
    u.origin.value.set(x, z);
    u.glow.value.copy(flame).multiplyScalar(1.5 * wash);
  }
}
