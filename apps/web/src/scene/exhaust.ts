import * as T from 'three';
import { ease } from './kinematics';
import { noiseMap, flowTexture } from './noise';

const vertexShader = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform float radius, extent, spread, cut;
varying vec3 point, eye;
void main(){
  // 只光栅化羽流的外包圆台。局部坐标以出口半径为单位，+Y 指向燃烧室。
  // cut 为触地截断的比例：只裁掉地面以下的部分，截面内的亮度分布不变。
  point = position;
  point.y *= cut;
  point.xz *= 1.56 - point.y * spread * 1.54;
  point.y *= extent;
  eye = inverse(modelViewMatrix)[3].xyz / radius;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(point * radius, 1.);
  #include <logdepthbuf_vertex>
}`;

const fragmentShader = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float extent, spread, cut, power, vacuum, time, solid, seed, clean;
uniform sampler2D noiseMap;
uniform highp sampler3D vortices;
uniform float flash;
uniform vec3 core, flame;
varying vec3 point, eye;

void main(){
  #include <logdepthbuf_fragment>
  vec3 rd = normalize(point - eye);
  // 与圆台的两个端面及远侧壁求交，沿视线积分；后向机位也能看到连续的炽热内焰。
  float k = 1.54 * spread / extent;
  float a = dot(rd.xz, rd.xz) - k*k*rd.y*rd.y;
  float b = dot(point.xz, rd.xz) + (1.56 - k*point.y) * k * rd.y;
  float c = dot(point.xz, point.xz) - pow(1.56-k*point.y, 2.);
  float dist = rd.y > 0.0 ? -point.y/max(rd.y,1.e-5) : (extent*cut+point.y)/max(-rd.y,1.e-5);
  float disc = b*b-a*c;
  if(disc>0. && abs(a)>1.e-5){
    float side = (-b+sqrt(disc))/a;
    if(side>0.) dist = min(dist, side);
  }
  if(dist <= 0.) discard;
  vec3 radiance=vec3(0.);
  float opacity=0.;
  // 以当地喷口半径无量纲化。前沿穿过前后的光学深度单独积分，
  // 不用速度 × 绝对时间模拟变推力，避免节流时整束纹理反向跳动。
  float speed=1.18+.32*fract(seed*3.68);
  const int N=21;
  float ds=dist/float(N);
  for(int i=0;i<N;i++){
    vec3 p=point+rd*((float(i)+.5)*ds);
    float y=max(0.,-p.y);
    float t=clamp(y/extent,0.,1.);
    float bore=1.+t*spread;
    vec2 q=p.xz/bore;
    float axial=log(1.+y*.061);
    float grow=smoothstep(.03,5.9,y);
    float mixZone=smoothstep(.0,.233,t);
    float fringe=smoothstep(.32,.91,length(q));
    // 真空中没有空气可卷吸，剪切层几乎消失，羽流平滑地膨胀变淡。
    float shear=clamp((.21*grow+.83*mixZone)*(1.+.54*flash)*(1.-.8*vacuum*vacuum),0.,1.);
    vec3 uv=vec3(q*.154,axial*.38-time*speed*.755)+vec3(seed,.617*seed,-seed);
    vec2 gas=textureLod(vortices,uv,0.).rg-.5;
    vec2 eddy=textureLod(vortices,uv*2.81+vec3(gas.yx*.235,time*speed+.61),0.).rg-.5;
    float shock=(1.-vacuum)*(1.-.864*solid)*(1.-smoothstep(.076,.46,t));
    float w=.956+.716*t*spread;
    vec2 warp=(gas+eddy.gr*.64)*bore*(.024+.69*shear+.46*t);
    float radial=length(p.xz+warp);
    // 细颗粒只会把剪切层推到有限宽度。超出该宽度的样本没有辐射，省去两次纹理读取。
    float widest=min(1.53,1.+.12*shock+.49*flash*grow+shear*(.58*(gas.r+.52*gas.g+.66*eddy.g+.41)+.87*fringe));
    if(radial>(1.42+.18*shear)*w*max(.44,widest))continue;
    vec3 grain=textureLod(noiseMap,vec2(dot(q,vec2(.647,-.38))+seed,axial*1.13-time*speed*2.27)+gas.gr*.276+eddy*.075,0.).rgb-.5;
    vec2 fine=textureLod(noiseMap,vec2(dot(q,vec2(.84,.93))+seed,y*.087-time*speed*3.14)+grain.gb*.29,0.).gb-.5;
    float turb=gas.r+.52*gas.g+.66*eddy.g+.82*grain.r;
    float shred=grain.g+.53*grain.b+fine.r*.68+fine.g*.45;
    float phase=log(1.+y*.041)*34./(1.+vacuum*1.43)+turb*.81;
    float wave=sin(phase);
    float width=w*clamp(1.+.12*wave*shock+.49*flash*grow+shear*(.58*turb+.65*shred*fringe),.44,1.53);
    float r=radial/width;
    if(r>1.67)continue;
    float edge=1.-smoothstep(.67-.25*shear,1.018+.106*shear,r);
    float diamond=max(0.,cos(phase+1.07+r*2.8));
    float cell=shock*diamond*diamond;
    float hot=(1.-smoothstep(.34,.92,r))*(1.-smoothstep(.145,.75,t));
    float front=(gas.g+eddy.r*.71+shred*.91)*(.089+t*.94);
    float burn=clamp(1.026-1.03*t+front,0.,1.);
    float end=1.-smoothstep(.69,1.,t);
    float dilution=1./(1.+vacuum*t*spread*1.47);
    // 外层被卷入的空气稀释，炽亮的微粒在暗缝两侧形成细长的暖色焰舌。
    float flamelet=smoothstep(.028,.39,turb*.24+shred+.164*shear);
    float shroud=(1.-smoothstep(.82,1.42+.18*shear,r))*flamelet*(.062+.68*shear+.46*flash);
    float column=(edge+shroud)*burn*burn*dilution*end;
    column*=max(0.,.98+shear*(1.62*turb+shred)+cell*1.58);
    float tau=column*ds*(1.46+.39*solid)*(1.-clean*.715);
    float alpha=1.-exp(-tau);
    float temperature=clamp(.48*hot+.23*cell+.666*burn-.64*smoothstep(.41,1.02,r)
      +.59*gas.r+.34*grain.r+.87*shred*shear-.096*vacuum-.146*flash,0.,1.);
    vec3 ember=flame*mix(vec3(1.,.555,.076),vec3(.93,.74,.52),vacuum*vacuum);
    vec3 whiteHot=mix(core,vec3(1.,.922,.799),.72);
    vec3 amber=mix(ember,whiteHot,smoothstep(.237,1.,temperature));
    vec3 tint=mix(amber,mix(flame,core,temperature),clean);
    vec3 emission=tint*(1.34+3.96*temperature+.82*cell+1.34*solid*hot);
    emission*=clamp(1.+fringe*shear*shred*2.27,.2,1.95);
    emission*=1.-.405*clean-.163*vacuum;
    radiance+=(1.-opacity)*alpha*emission;
    opacity+=(1.-opacity)*alpha;
    if(opacity>.998)break;
  }
  float intensity=power*(.977+.027*sin(time*47.+seed));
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
        cut: { value: 1 },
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
        vortices: { value: flowTexture() },
        flash: { value: 0 },
      },
      transparent: true,
      blending: T.CustomBlending,
      depthWrite: false,
      blendSrc: T.OneFactor,
      blendDst: T.OneMinusSrcAlphaFactor,
      // HDR 缓冲的 A 通道累乘透射率，供下一步将烟层分到尾焰前后。
      blendEquationAlpha: T.AddEquation,
      blendSrcAlpha: T.ZeroFactor,
      blendDstAlpha: T.OneMinusSrcAlphaFactor,
    });
    const g = new T.CylinderGeometry(1, 1, 1, 20).translate(0, -0.5, 0);
    this.mesh = new T.Mesh(g, mat);
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  /** clearance 为喷口沿轴线到地面的距离 m，尾焰在此截断。返回触地强度 0..1。 */
  update(power: number, vacuum: number, t: number, age = Infinity, clearance = Infinity) {
    this.mesh.visible = power > 0.002;
    if (!this.mesh.visible) return 0;
    const u = this.mesh.material.uniforms;
    const ignited = age - 0.025 * ((u.seed.value * 2.017) % 1);
    const rise = ease(ignited, 0, 0.048);
    const flash = rise * (1 - ease(ignited, 0.109, 0.47));
    const ripple = 1 + 0.012 * Math.sin(t * 43 + u.seed.value * 23) + 0.008 * Math.sin(t * 79);
    const spool = 1 - (1 - power) ** 2;
    u.power.value = rise * (spool + 0.36 * flash * (1 - power)) * ripple * (1 - 0.39 * vacuum);
    u.flash.value = flash;
    u.time.value = t % 4096;
    const full = this.ratio * (0.14 + 0.86 * Math.sqrt(power)) * (1 + vacuum * 0.42) * ripple;
    const ground = clearance / u.radius.value;
    u.extent.value = Math.max(0.01, Math.min(full, (Math.max(0, ignited) * 1210) / u.radius.value));
    u.cut.value = Math.max(0.002, Math.min(1, ground / u.extent.value));
    u.spread.value = ((4.43 + u.solid.value * 3.24 + vacuum * 13.4) * u.extent.value) / full;
    u.vacuum.value = vacuum;
    return rise * Math.max(0, 1 - ground / full);
  }
}
