/**
 * 三维蒸汽与固体尾迹。用场景对数深度截断光线，保留发射台、塔架和箭体的遮挡。
 * 两个密度场分别在发射台 ENU 和当前发动机坐标下求值，独立于相机朝向和实时帧率。
 */
import * as T from 'three';
import { storm } from './weather';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import type { RocketSnap } from '@rocket-up/core';
import type { RocketModel } from './rocket';
import type { LaunchSite } from './pad';
import { flowTexture } from './noise';
import { distantWeight, particulateDensity } from './wake';
import { GRID, SteamField } from './steam';
import { steamShader } from './steamShader';

const vertexShader = /* glsl */ `
varying vec2 vUv;
varying vec3 eyeRay;
uniform mat4 invProjection;
void main() {
  vUv=uv;
  vec3 p=(invProjection*vec4(position.xy,0.,1.)).xyz;
  eyeRay=p/max(.0000001,-p.z);
  gl_Position=vec4(position.xy,0.,1.);
}`;

/** 两个通道共用的密度场、视线重建与积分函数。 */
const mediumShader = /* glsl */ `
precision highp sampler3D;
varying vec2 vUv;
varying vec3 eyeRay;
uniform sampler2D frame, depthMap;
uniform sampler3D billows;
uniform mat3 padFrame, rocketFrame;
uniform vec3 padEye, rocketEye, padSun, rocketSun;
uniform float met, maxDepth, radius, day, power, solid, lift, density;
uniform float ignition,groundFade,opening;
uniform vec2 fullSize,marchSize;
uniform vec3 envelope;
uniform float condensation,shoulder,bodyRadius,projection,clean;
uniform bool ground, flight;

vec2 cells(vec3 p) {return textureLod(billows,p,0.).rg-.5;}
float noise3(vec3 p) { return textureLod(billows,p,0.).r; }
float jitter() {
  vec3 p=fract(vec3(gl_FragCoord.xyx)*.1031);
  p+=dot(p,p.yzx+33.33);
  return fract((p.x+p.y)*p.z);
}
vec2 clipBox(vec3 ro,vec3 rd,vec3 lo,vec3 hi,float limit){
  vec3 safe=sign(rd+1.e-8)*max(abs(rd),vec3(1.e-6));
  vec3 t0=(lo-ro)/safe,t1=(hi-ro)/safe;
  vec3 a=min(t0,t1),b=max(t0,t1);
  return vec2(max(0.,max(a.x,max(a.y,a.z))),min(limit,min(b.x,min(b.y,b.z))));
}

${steamShader}
// 机体局部 −Y 为排气方向。高马赫数层结逐渐稀薄，固体发动机带有更浓的颗粒尾迹。
vec4 wake(vec3 rd,float limit) {
  float extent=min(1350.,max(6.,lift+7.6));
  float b=radius;
  float width=2.2*b+extent*.082;
  vec2 hit=clipBox(rocketEye,rd,vec3(-width,-extent,-width),vec3(width,0.,width),limit);
  if(hit.y<=hit.x)return vec4(0.);
  float slope=.073;
  float h=2.2*b-rocketEye.y*slope;
  float A=dot(rd.xz,rd.xz)-slope*slope*rd.y*rd.y;
  float B=dot(rocketEye.xz,rd.xz)+h*rd.y*slope;
  float C=dot(rocketEye.xz,rocketEye.xz)-h*h;
  float delta=B*B-A*C;
  if(A>.00001){
    if(delta<0.)return vec4(0.);
    float root=sqrt(delta);
    hit.x=max(hit.x,(-B-root)/A);
    hit.y=min(hit.y,(-B+root)/A);
  }
  if(hit.y<=hit.x)return vec4(0.);
  vec4 sum=vec4(0.);
  float ds=(hit.y-hit.x)/30.;
  float t=hit.x+(.29+.42*jitter())*ds;
  for(int i=0;i<30;i++) {
    if(sum.a>.988) break;
    vec3 p=rocketEye+rd*t;
    float y=-p.y;
    float w=b*(.78+.48*smoothstep(1.,22.,y)) + y*(.033+.016*solid);
    // 远处尾迹接近静止空气，不能随箭体同比例快速拉伸。
    float flow=log(1.+y*.033)*1.56-met*.93;
    vec3 uv=vec3(p.xz/max(1.,w)*.42,flow);
    vec2 large=cells(uv);
    float n=large.r+.33*large.g;
    float dist=length(p.xz)/w;
    // 边缘噪声不超过 ±0.5，该上界仍在烟柱之外时不必继续采样。
    if(dist-n*1.25>1.49){t+=ds;continue;}
    float edge=noise3(uv*2.58+vec3(.067*met,-.093*met,.11))-.5;
    float rho=1.-smoothstep(.47,1.18,dist-n*1.25-edge*.62);
    rho*=smoothstep(b*3.69+6.,b*9.82+10.,y+w*(n+edge)*2.1)*(1.-smoothstep(960.,1350.,y))*density;
    if(rho>.008) {
      float s=noise3(uv+vec3(rocketSun.xz*.119,-rocketSun.y*.074))-.5;
      float light=clamp(.63+(n-s)*1.54+dot(rocketSun.xz,p.xz/w)*.51,.064,1.);
      float glow=exp(-y/(b*3.89+5.2))*(1.13+2.01*solid)*power;
      float hotSpot=(1.25+1.74*edge+n*2.)*exp(-dist*dist*1.23);
      vec3 color=mix(vec3(.057,.079,.128),vec3(.76,.733,.674),light)*(.097+.903*day);
      color+=mix(vec3(5.48,1.87,.159),vec3(.352,1.36,2.74),clean)*glow*max(0.,hotSpot);
      color+=vec3(.42,.304,.187)*glow;
      float extinction=1.-exp(-max(.0,rho*(.73+n*1.26+edge*.94))*ds*2.31/w);
      sum+=vec4(color,1.)*(1.-sum.a)*extinction;
    }
    t+=ds;
  }
  return sum;
}

// 局部折射只作用在热气后方，利用已有深度保护喷管、塔架等前景。
vec2 heatHaze(vec3 rd,float limit){
  float b=radius;
  float hit=clamp(-dot(rocketEye.xz,rd.xz)/max(.001,dot(rd.xz,rd.xz)),0.,limit);
  vec3 p=rocketEye+rd*hit;
  float y=-p.y;
  float width=b*1.78+max(0.,y)*.13;
  float weight=(1.-smoothstep(.47,1.44,length(p.xz)/width))*smoothstep(-.45,1.,y)
    *(1.-smoothstep(b*6.,b*14.+19.,y))*min(1.,power*1.68);
  if(weight<.005)return vec2(0.);
  vec3 uv=p*.137+vec3(.085*met,met*2.27,0.);
  vec2 n=cells(uv);
  vec2 turb=cells(uv*2.89+vec3(0.,-met*.77,.22));
  float angular=min(.017,projection*.231/max(.41,hit));
  return vec2(.85,1.)*(n+.5*turb)*angular*weight;
}

// 跨音速期间的短暂凝结云，沿整流罩肩部展开，视线穿过的距离决定不透明度。
vec4 vaporCone(vec3 rd,float limit) {
  float b=bodyRadius;
  vec3 ro=rocketEye-vec3(0.,shoulder,0.);
  vec2 hit=clipBox(ro,rd,b*vec3(-4.6,-7.,-4.6),b*vec3(4.6,.5,4.6),limit);
  if(hit.y<=hit.x)return vec4(0.);
  float ds=(hit.y-hit.x)/22.;
  float t=hit.x+(.34+.32*jitter())*ds;
  vec4 sum=vec4(0.);
  for(int i=0;i<22;i++){
    vec3 p=(ro+rd*t)/b;
    vec3 adv=p*.182+vec3(0.,met*2.4,0.);
    float n=noise3(adv)-.5;
    float v=-p.y+n*.47;
    float r=length(p.xz);
    float inside=1.-smoothstep(-.18,.35,r-.89-.89*v+n*.58);
    float shell=exp(-abs(r-1.-v*.69)*.86);
    float fade=smoothstep(-.27,.72,v)*(1.-smoothstep(1.72,6.16,v+n*3.4));
    float a=clamp(inside*fade*(.36+shell)*(.54+n*1.84)*condensation*ds/b,0.,.65);
    vec3 color=mix(vec3(.031,.057,.097),vec3(.96,1.03,1.1),day)*(.94+.136*dot(p.xz,rocketSun.xz));
    sum+=vec4(color,1.)*a*(1.-sum.a);
    t+=ds;
  }
  return sum;
}

float sceneDistance(ivec2 pixel){
  float z=texelFetch(depthMap,clamp(pixel,ivec2(0),ivec2(fullSize)-1),0).x;
  return exp2(z*maxDepth)-1.;
}
// 低分辨率像素只对应一个确定的全分辨率深度样本，步进与重建读取同一个值。
ivec2 anchor(vec2 cell){return ivec2((cell+.5)*fullSize/marchSize+.01);}

// 透明羽流不写网格深度。按视线最靠近排气轴的位置将汽团分为前、后两层，
// 保留前方遮挡，也避免远侧的烟盖住喷口或沿台面深度边缘切出三角形。
float jetPlane(vec3 localRay,float limit){
  return clamp(-dot(rocketEye.xz,localRay.xz)/max(.0001,dot(localRay.xz,localRay.xz)),0.,limit);
}

void march(vec3 ray,vec3 localRay,float limit,out vec4 front,out vec4 back){
  front=back=vec4(0.);
  if(ground){
    padCloud(padFrame*ray,limit,jetPlane(localRay,limit),front,back);
    front*=groundFade;
    back*=groundFade;
  }
  if(flight){
    vec4 fog=wake(localRay,limit);
    front=front*(1.-fog.a)+fog;
    back*=1.-fog.a;
  }
  if(condensation>.001){
    vec4 fog=vaporCone(localRay,limit);
    front=front*(1.-fog.a)+fog;
    back*=1.-fog.a;
  }
}
`;

const marchShader = /* glsl */ `
layout(location=0) out highp vec4 nearLayer;
layout(location=1) out highp vec4 farLayer;
${mediumShader}
void main() {
  vec3 ray=normalize(eyeRay);
  float limit=sceneDistance(anchor(floor(gl_FragCoord.xy)))*1000.*length(eyeRay);
  march(ray,rocketFrame*ray,limit,nearLayer,farLayer);
}`;

const composeShader = /* glsl */ `
layout(location=0) out highp vec4 result;
${mediumShader}
uniform sampler2D nearFog,farFog;
uniform float reach;

void main() {
  vec3 ray=normalize(eyeRay);
  vec3 localRay=rocketFrame*ray;
  float slant=1000.*length(eyeRay);
  float limit=sceneDistance(ivec2(gl_FragCoord.xy))*slant;
  vec2 uv=vUv;
  if(power>.015)uv+=heatHaze(localRay,limit);
  vec4 screen=texture2D(frame,uv);

  // 双边重建。烟云范围以外的深度差没有意义，先截断到积分区间的远端。
  vec2 st=gl_FragCoord.xy*marchSize/fullSize-.5;
  vec2 origin=floor(st),f=st-origin;
  float own=min(limit,reach);
  vec4 front=vec4(0.),back=vec4(0.);
  vec4 plainFront=vec4(0.),plainBack=vec4(0.);
  float trust=0.,densest=0.;
  for(int k=0;k<4;k++){
    vec2 o=vec2(k&1,k>>1);
    vec2 cell=clamp(origin+o,vec2(0.),marchSize-1.);
    vec4 a=texelFetch(nearFog,ivec2(cell),0),b=texelFetch(farFog,ivec2(cell),0);
    float there=min(sceneDistance(anchor(cell))*slant,reach);
    vec2 pair=mix(1.-f,f,o);
    float w=pair.x*pair.y;
    plainFront+=a*w;
    plainBack+=b*w;
    densest=max(densest,a.a+b.a);
    w*=1.-smoothstep(.035,.14,abs(there-own)/max(1.,min(there,own)));
    front+=a*w;
    back+=b*w;
    trust+=w;
  }
  if(densest<.004){
    front=plainFront;
    back=plainBack;
  }else if(trust>.06){
    front/=trust;
    back/=trust;
  }else{
    // 塔架细杆、缆线等在低分辨率中没有同深度样本，只对这些像素补做原分辨率积分。
    march(ray,localRay,limit,front,back);
  }

  float transmission=1.;
  if(ground){
    vec3 hit=rocketEye+localRay*jetPlane(localRay,limit);
    // 只有实际穿过喷流的光线才读透射率，排除植被边缘的 MSAA 覆盖率。
    float jetMask=step(.001,power)*(1.-smoothstep(1.26,1.69,length(hit.xz)/max(.1,radius-.133*min(0.,hit.y))));
    jetMask*=1.-smoothstep(0.,radius*.43,hit.y);
    transmission=mix(1.,clamp(screen.a,0.,1.),jetMask);
  }
  vec4 fog=front+transmission*back;
  result=vec4(screen.rgb*(1.-fog.a)+fog.rgb,1.);
}`;

/**
 * 烟云、积云步进相对绘图缓冲的线性比例。按屏幕上的视角尺寸保持约 0.6 个 CSS 像素一个样本，
 * 高密度屏不会为肉眼分辨不出的体积细节重复积分，普通屏也不会明显变糊。
 */
export function marchScale(pixelRatio: number) {
  return T.MathUtils.clamp(0.6 / pixelRatio, 1 / 3, 2 / 3);
}

export class LaunchCloudPass {
  enabled = false;
  private field = new SteamField();
  private plume = new T.Data3DTexture(this.field.data, ...GRID);

  constructor() {
    this.plume.format = T.RedFormat;
    this.plume.minFilter = this.plume.magFilter = T.LinearFilter;
    this.plume.unpackAlignment = 1;
    this.plume.needsUpdate = true;
  }

  // 近、远两层分别记录喷流平面之前和之后的辐亮度与不透明度。
  private layers = new T.WebGLRenderTarget(1, 1, {
    count: 2,
    type: T.HalfFloatType,
    minFilter: T.NearestFilter,
    magFilter: T.NearestFilter,
    depthBuffer: false,
  });
  private uniforms = {
    frame: { value: null as T.Texture | null },
    nearFog: { value: this.layers.textures[0] },
    farFog: { value: this.layers.textures[1] },
    fullSize: { value: new T.Vector2(1, 1) },
    marchSize: { value: new T.Vector2(1, 1) },
    reach: { value: 0 },
    opening: { value: 1 },
    depthMap: { value: null as T.Texture | null },
    billows: { value: flowTexture() },
    plume: { value: this.plume },
    bounds: { value: new T.Vector3() },
    invProjection: { value: new T.Matrix4() },
    padFrame: { value: new T.Matrix3() },
    rocketFrame: { value: new T.Matrix3() },
    padEye: { value: new T.Vector3() },
    rocketEye: { value: new T.Vector3() },
    padSun: { value: new T.Vector3() },
    rocketSun: { value: new T.Vector3() },
    power: { value: 0 },
    met: { value: 0 },
    day: { value: 1 },
    maxDepth: { value: 0 },
    lift: { value: 0 },
    ignition: { value: 0 },
    radius: { value: 0 },
    solid: { value: 0 },
    density: { value: 0 },
    envelope: { value: new T.Vector3() },
    condensation: { value: 0 },
    shoulder: { value: 0 },
    bodyRadius: { value: 0 },
    projection: { value: 0 },
    clean: { value: 0 },
    ground: { value: false },
    groundFade: { value: 0 },
    flight: { value: false },
  };
  private stage(fragmentShader: string) {
    return new T.ShaderMaterial({
      glslVersion: T.GLSL3,
      vertexShader,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
      uniforms: this.uniforms,
    });
  }
  private marcher = new FullScreenQuad(this.stage(marchShader));
  private composer = new FullScreenQuad(this.stage(composeShader));
  private world = new T.Matrix4();
  private turn = new T.Quaternion();

  get texture(): T.Data3DTexture {
    return this.uniforms.billows.value;
  }

  setSize(width: number, height: number, scale: number) {
    const full = this.uniforms.fullSize.value.set(Math.max(1, width), Math.max(1, height));
    const low = this.uniforms.marchSize.value.copy(full).multiplyScalar(scale).ceil();
    this.layers.setSize(low.x, low.y);
  }

  update(
    camera: T.PerspectiveCamera,
    site: LaunchSite,
    rocket: RocketModel,
    R: RocketSnap | null,
    t: number,
    sun: T.Vector3,
    siteAltitude: number,
  ) {
    this.enabled = false;
    if (!R || t < -3 || camera.position.distanceTo(rocket.root.position) > 4) return;
    const u = this.uniforms;
    const s = rocket.geom.stages[R.stage];
    const bo = rocket.geom.boosters;
    const ignition = rocket.geom.stages[0].solid ? 0 : -3;
    const lift = Math.max(0, R.alt - siteAltitude - 0.5);
    const solid = s.solid || !!(bo?.solid && R.boostersBurning);
    const power = R.engineOn ? R.throttle : 0;
    const density =
      particulateDensity(lift, power, solid, s.fuel) * (1 - distantWeight(camera.position.distanceTo(rocket.root.position)));
    u.groundFade.value =
      1 -
      T.MathUtils.smoothstep(
        Math.max(camera.position.distanceTo(site.frame.position), camera.position.distanceTo(rocket.root.position)),
        2.77,
        3.96,
      );
    u.ground.value = t > ignition && t < 41 && u.groundFade.value > 0;
    u.flight.value = density > 0.008 && lift > 2 && R.stage === 0;
    this.enabled = u.ground.value || u.flight.value;
    if (!this.enabled) return;
    u.met.value = t;
    u.power.value = power;
    u.lift.value = lift;
    u.density.value = density;
    u.solid.value = +solid;
    u.ignition.value = ignition;
    u.opening.value = site.opening;
    u.projection.value = camera.projectionMatrix.elements[5];
    u.clean.value = +(s.fuel === 'hydrolox' && !R.boostersBurning);
    const smooth = T.MathUtils.smoothstep;
    u.condensation.value = R.fairing ? 0.65 * smooth(R.mach, 0.873, 0.996) * (1 - smooth(R.mach, 1.014, 1.19)) : 0;
    u.shoulder.value = rocket.fairingBase + rocket.geom.fairing.length * 0.548;
    u.bodyRadius.value = rocket.geom.fairing.diameter * 0.5;
    u.envelope.value.copy(site.apron.extent);
    if (u.ground.value && this.field.update(t, ignition, site.apron.extent)) {
      this.plume.needsUpdate = true;
      u.bounds.value.set(this.field.halfWidth, this.field.height, this.field.halfDepth);
    }
    u.radius.value = s.diameter * 0.5 + (bo && R.boostersBurning ? bo.diameter * 0.74 : 0);
    u.maxDepth.value = Math.log2(camera.far + 1);
    u.invProjection.value.copy(camera.projectionMatrixInverse);
    const basis = (frame: T.Object3D, eye: T.Vector3, dir: T.Vector3, toLocal: T.Matrix3) => {
      frame.worldToLocal(eye.copy(camera.position));
      const q = frame.getWorldQuaternion(this.turn).invert();
      dir.copy(sun).applyQuaternion(q);
      toLocal.setFromMatrix4(this.world.makeRotationFromQuaternion(q.multiply(camera.quaternion)));
    };
    basis(site.enu, u.padEye.value, u.padSun.value, u.padFrame.value);
    basis(rocket.inner, u.rocketEye.value, u.rocketSun.value, u.rocketFrame.value);
    u.day.value = T.MathUtils.smoothstep(u.padSun.value.y, -0.16, 0.21) * (1 - 0.42 * storm.value.w);
    u.reach.value = Math.max(
      u.ground.value ? u.padEye.value.length() + u.bounds.value.length() + 60 : 0,
      u.flight.value ? u.rocketEye.value.length() + Math.min(1350, lift + 8) * 1.05 : 0,
      u.condensation.value > 0.001 ? u.rocketEye.value.length() + u.shoulder.value + u.bodyRadius.value * 9 : 0,
    );
  }

  render(renderer: T.WebGLRenderer, write: T.WebGLRenderTarget, read: T.WebGLRenderTarget) {
    this.uniforms.frame.value = read.texture;
    this.uniforms.depthMap.value = read.depthTexture;
    renderer.setRenderTarget(this.layers);
    this.marcher.render(renderer);
    renderer.setRenderTarget(write);
    this.composer.render(renderer);
  }

  dispose() {
    this.plume.dispose();
    this.layers.dispose();
    // billows 也用于地球和发动机，由全局纹理缓存持有。
    for (const quad of [this.marcher, this.composer]) {
      (quad.material as T.Material).dispose();
      quad.dispose();
    }
  }
}
