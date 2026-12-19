import * as T from 'three';
import { noiseMap } from './noise';
import { ease } from './kinematics';

/** 与场区建筑的外轮廓共用一组尺寸。顺序为东、南、宽、长、高。 */
export const hangars: readonly [number, number, number, number, number][] = [
  [-266, -342, 101, 82, 63],
  [-188, -307, 52, 83, 19],
  [-71, -124, 48, 36, 13],
  [-13, -177, 73, 40, 11],
  [80, -53, 16, 15, 7],
  [68, -53, 6, 14, 7],
  [-38, 42, 21, 9, 6],
];

const vertexShader = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec2 p;
void main(){
  p=vec2(position.x,-position.y);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  #include <logdepthbuf_vertex>
}`;

const fragmentShader = /* glsl */ `
#include <logdepthbuf_pars_fragment>
varying vec2 p;
uniform sampler2D field;
uniform vec3 extent,sun;
uniform vec4 footprint[BUILDINGS];
uniform float roof[BUILDINGS];
uniform float day,opacity,met,fire;

// 从地面朝向太阳投影，解析求得光线穿过厂房轮廓的区间。
// 仅补充远离箭体高精度阴影贴图的投影，以及烟云的宽软阴影。
float building(vec2 p,vec2 slope,vec4 box,float top){
  vec2 d=box.xy-p;
  if(any(greaterThan(abs(d),abs(slope)*top+box.zw+12.)))return 0.;
  vec2 inv=sign(slope+1.e-6)/max(abs(slope),vec2(.0001));
  vec2 a=d*inv,b=abs(inv)*box.zw;
  float start=max(0.,max(a.x-b.x,a.y-b.y));
  float end=min(top,min(a.x+b.x,a.y+b.y));
  float impact=smoothstep(-.21,.86,end-start);
  vec2 floorDist=max(abs(d)-box.zw,0.);
  return max(impact,.6*exp(-length(floorDist)*.32));
}
void main(){
  #include <logdepthbuf_fragment>
  vec2 slope=sun.xz/max(.26,sun.y);
  float direct=smoothstep(.0,.137,sun.y);
  float shade=0.;
  if(direct>0.){
    for(int i=0;i<BUILDINGS;i++)shade=max(shade,building(p,slope,footprint[i],roof[i])*.51);
    for(int i=0;i<4;i++){
      vec2 base=vec2(24.,-127.)+float(i)*vec2(21.,3.);
      vec2 r=p-base+10.45*slope;
      float t=dot(r,sun.xz);
      float l=sqrt(max(0.,dot(r,r)-t*t));
      shade=max(shade,.54*(1.-smoothstep(7.13,8.27,l)));
    }
    if(opacity>0.) {
      vec2 look=p+slope*(extent.y*.37+1.)-vec2(.91,-.45)*max(0.,met-2.8);
      vec2 uv=look/extent.xz;
      float eddy=texture2D(field,uv*.391+met*.013).r-.5;
      float rad=length(vec2((abs(uv.x)-.595)*1.69,uv.y*.982));
      float umbra=1.-smoothstep(.43,1.15,rad+eddy*.56);
      shade=max(shade,umbra*opacity*.62);
    }
  }
  // 夜间路灯的光池与高空尾焰照明，只投影到地面。
  vec2 pavement=vec2(mod(p.x+9.5,19.)-9.5,abs(p.y)-61.);
  float lamps=exp(-dot(pavement,pavement)*.039)*(1.-smoothstep(76.,86.,abs(p.x)));
  float spill=fire*exp(-length(p)*.016);
  float light=(.42*lamps+.65*spill)*(1.-day);
  vec3 tint=mix(vec3(.004,.008,.018),mix(vec3(.33,.204,.088),vec3(.51,.126,.028),
    spill/(lamps+spill+.00001)),smoothstep(0.,.08,light));
  float fade=1.-smoothstep(475.,518.,max(abs(p.x),abs(p.y)));
  gl_FragColor=vec4(tint,fade*min(.81,shade*direct+light));
}`;

export class ApronLight {
  private u = {
    sun: { value: new T.Vector3() },
    extent: { value: new T.Vector3() },
    day: { value: 1 },
    footprint: { value: hangars.map(([x, z, w, d]) => new T.Vector4(x, z, w / 2, d / 2)) },
    roof: { value: hangars.map((h) => h[4]) },
    opacity: { value: 0 },
    met: { value: 0 },
    fire: { value: 0 },
    field: { value: noiseMap },
  };
  mesh = new T.Mesh(
    new T.PlaneGeometry(1040, 1040),
    new T.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: this.u,
      defines: { BUILDINGS: hangars.length },
      transparent: true,
      depthWrite: false,
    }),
  );

  constructor(
    private scale: number,
    private ignition: number,
  ) {
    this.mesh.rotation.x = -Math.PI * 0.5;
    this.mesh.position.y = -8.247;
    this.mesh.renderOrder = -1;
  }

  get extent() {
    return this.u.extent.value;
  }

  update(t: number, day: number, sun: T.Vector3, enu: T.Object3D, fire: number, enabled: boolean) {
    const age = Math.max(0, t - this.ignition),
      hot = Math.max(0, t);
    const u = this.u;
    u.day.value = day;
    u.met.value = t;
    u.fire.value = fire;
    u.sun.value.copy(sun).applyQuaternion(enu.getWorldQuaternion(new T.Quaternion()).invert());
    u.opacity.value = enabled ? ease(age, 0.01, 0.74) * (1 - ease(t, 9, 41)) : 0;
    // 导流口扩散、浮升、横向卷吸。阴影与体积密度场从同一时刻取得包围范围。
    this.extent
      .set(
        4 + 34 * (1 - Math.exp(-age * 0.781)) + 74 * (1 - Math.exp(-hot * 0.28)) + hot * 1.16,
        2.03 + Math.min(age, 3) * 3.88 + 23 * (1 - Math.exp(-hot * 0.55)) + hot * 1.1,
        2.43 + Math.min(age, 3) * 3.51 + 25 * (1 - Math.exp(-hot * 0.56)) + hot * 1.18,
      )
      .multiplyScalar(this.scale);
  }
}
