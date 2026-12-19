import * as T from 'three';
import { noiseMap } from './noise';

const vertexShader = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform float radius, extent, spread;
varying vec3 point, eye;
void main(){
  // 只光栅化羽流的外包圆台。局部坐标以出口半径为单位，+Y 指向燃烧室。
  point = position;
  point.xz *= 1.28 - point.y * spread;
  point.y *= extent;
  eye = inverse(modelViewMatrix)[3].xyz / radius;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(point * radius, 1.);
  #include <logdepthbuf_vertex>
}`;

const fragmentShader = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float extent, spread, power, vacuum, time, solid, seed, clean;
uniform sampler2D noiseMap;
uniform vec3 core, flame;
varying vec3 point, eye;

void main(){
  #include <logdepthbuf_fragment>
  vec3 rd = normalize(point - eye);
  // 与圆台的两个端面及远侧壁求交，沿视线积分；后向机位也能看到连续的炽热内焰。
  float k = spread / extent;
  float a = dot(rd.xz, rd.xz) - k*k*rd.y*rd.y;
  float b = dot(point.xz, rd.xz) + (1.28 - k*point.y) * k * rd.y;
  float c = dot(point.xz, point.xz) - pow(1.28-k*point.y, 2.);
  float dist = rd.y > 0.0 ? -point.y/max(rd.y,1.e-5) : (extent+point.y)/max(-rd.y,1.e-5);
  float disc = b*b-a*c;
  if(disc>0. && abs(a)>1.e-5){
    float side = (-b+sqrt(disc))/a;
    if(side>0.) dist = min(dist, side);
  }
  if(dist <= 0.) discard;
  vec3 radiance=vec3(0.);
  float opacity=0.;
  float speed=.84+.082*seed+.57*power;
  const int N=16;
  float ds=dist/float(N);
  // 从观察侧向内积分温度和透射率，烟炱会遮住远侧发动机和蓝天。
  for(int i=0;i<N;i++){
    vec3 p=point+rd*((float(i)+.5)*ds);
    float y=max(0.,-p.y);
    float t=clamp(y/extent,0.,1.);
    float bore=1.+t*spread;
    vec2 q=p.xz/bore;
    vec2 uv=vec2(q.x*.21+q.y*.064+seed,y*.034-time*speed);
    vec3 gas=textureLod(noiseMap,uv,0.).rgb-.5;
    vec3 eddy=textureLod(noiseMap,vec2(q.y*.36+seed,y*.068-time*(speed*1.82)),0.).rgb-.5;
    float mixZone=smoothstep(.005,.38,t);
    // 剪切层由细长的明暗条纹组成，三种尺度以不同相速度向下游平流。
    vec2 fiber=textureLod(noiseMap,vec2(dot(q,vec2(.84,-.71))+seed,y*.088-time*speed*2.5)+gas.rb*.21,0.).gb-.5;
    float fringe=smoothstep(.32,.96,length(q))*mixZone;
    float turb=gas.g+.54*eddy.b+fringe*dot(fiber,vec2(.46,.28));
    float shock=(1.-vacuum)*(1.-.81*solid)*(1.-smoothstep(.086,.62,t));
    float phase=log(1.+y*.037)*34./(1.+vacuum*1.4)+turb*.93;
    float wave=sin(phase);
    float width=(.89+t*spread*.81)*(1.+.196*wave*shock+(.065+.83*mixZone)*turb);
    vec2 warp=(gas.rb+eddy.gr)*bore*(.043+1.28*t);
    float r=length(p.xz+warp)/max(.03,width);
    float edge=1.-smoothstep(.51,1.13,r);
    float diamond=max(0.,cos(phase+1.07+abs(r)*2.8));
    float cell=shock*diamond*diamond;
    float hot=(1.-smoothstep(.07,.88,r))*exp(-t*3.5)*(1.+cell*1.67);
    float flameFront=(gas.g+.74*eddy.b+fiber.g*.62)*(.097+t*.91);
    float burn=clamp(1.-t+flameFront,0.,1.13);
    float end=1.-smoothstep(.58,1.,t);
    float dilution=1./(1.+vacuum*t*spread*1.29);
    float column=edge*burn*burn*dilution*end;
    column*=max(0.,1.+turb*mixZone*2.3+cell*2.3);
    float tau=column*ds*(1.18+solid*.34)*(1.-clean*.68);
    float alpha=1.-exp(-tau);
    float temperature=clamp(hot*1.44+.36*cell+.346*burn-.27*r+gas.r*.27+fiber.r*.39*mixZone,0.,1.);
    vec3 amber=mix(flame*vec3(1.,.73,.31),core,temperature*temperature);
    vec3 tint=mix(amber,mix(flame,core,temperature),clean);
    vec3 emission=tint*(1.16+2.92*temperature+cell*.73);
    emission*=max(.16,1.+fringe*dot(fiber,vec2(2.12,1.07)));
    emission+=vec3(.41,.33,.27)*max(0.,hot-.36);
    radiance+=(1.-opacity)*alpha*emission;
    opacity+=(1.-opacity)*alpha;
    if(opacity>.994)break;
  }
  float intensity=power*(.94+.06*sin(time*53.+seed));
  gl_FragColor=vec4(radiance*intensity,opacity*min(1.,power*1.65));
}`;

/** 共用局部 −Y 排气轴。各台发动机单独取样，压强改变张角、光学厚度和激波强度。 */
export class Exhaust {
  mesh: T.Mesh<T.CylinderGeometry, T.ShaderMaterial>;
  private ratio: number;

  constructor(radius: number, length: number, color: string, core: string, fuel: string, seed: number) {
    this.ratio = length / radius;
    const mat = new T.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        radius: { value: radius },
        extent: { value: 1 },
        spread: { value: 1 },
        power: { value: 0 },
        vacuum: { value: 0 },
        time: { value: 0 },
        seed: { value: seed },
        solid: { value: +(fuel === 'solid') },
        clean: { value: fuel === 'hydrolox' ? 1 : fuel === 'methalox' || fuel === 'rcs' ? 0.74 : 0 },
        flame: { value: new T.Color(color) },
        core: { value: new T.Color(core) },
        noiseMap: { value: noiseMap },
      },
      transparent: true,
      blending: T.CustomBlending,
      depthWrite: false,
      blendSrc: T.OneFactor,
      blendDst: T.OneMinusSrcAlphaFactor,
    });
    const g = new T.CylinderGeometry(1, 1, 1, 20).translate(0, -0.5, 0);
    this.mesh = new T.Mesh(g, mat);
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  update(power: number, vacuum: number, t: number) {
    this.mesh.visible = power > 0.002;
    if (!this.mesh.visible) return;
    const u = this.mesh.material.uniforms;
    const ripple = 1 + 0.018 * Math.sin(t * 43 + u.seed.value * 23) + 0.013 * Math.sin(t * 79);
    u.power.value = power * ripple * (1 - 0.39 * vacuum);
    u.time.value = t % 4096;
    u.extent.value = this.ratio * (0.24 + 0.76 * Math.sqrt(power)) * (1 + vacuum * 0.42) * ripple;
    u.spread.value = 2.27 + u.solid.value * 1.87 + vacuum * 13.6;
    u.vacuum.value = vacuum;
  }
}
