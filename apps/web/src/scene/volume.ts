/**
 * 三维蒸汽与固体尾迹。用场景对数深度截断光线，保留发射台、塔架和箭体的遮挡。
 * 两个密度场分别在发射台 ENU 和当前发动机坐标下求值，独立于相机朝向和实时帧率。
 */
import * as T from 'three';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import type { RocketSnap } from '@rocket-up/core';
import type { RocketModel } from './rocket';
import type { LaunchSite } from './pad';
import { rand } from './util';
import { distantWeight, particulateDensity } from './wake';

function volumeNoise() {
  const N = 96,
    random = rand(0x6f313);
  const grid = new Float32Array(N * N * N);
  const lerp = (x: number, y: number, s: number) => x + (y - x) * s;
  for (const [count, weight] of [
    [4, 0.46],
    [8, 0.26],
    [16, 0.155],
    [32, 0.09],
    [48, 0.035],
  ]) {
    const v = Float32Array.from({ length: count ** 3 }, () => random());
    const coords = Array.from({ length: N }, (_, i) => {
      const k = (count * i) / N,
        a = Math.floor(k),
        f = k - a;
      return { a, b: (a + 1) % count, t: f * f * (3 - 2 * f) };
    });
    for (let z = 0; z < N; z++)
      for (let y = 0; y < N; y++) {
        const p = coords[z],
          q = coords[y];
        const a = (p.a * count + q.a) * count,
          b = (p.a * count + q.b) * count;
        const c = (p.b * count + q.a) * count,
          d = (p.b * count + q.b) * count;
        for (let x = 0; x < N; x++) {
          const u = coords[x];
          const v0 = lerp(lerp(v[a + u.a], v[a + u.b], u.t), lerp(v[b + u.a], v[b + u.b], u.t), q.t);
          const v1 = lerp(lerp(v[c + u.a], v[c + u.b], u.t), lerp(v[d + u.a], v[d + u.b], u.t), q.t);
          grid[(z * N + y) * N + x] += weight * lerp(v0, v1, p.t);
        }
      }
  }
  // G 通道为多尺度 Worley 距离场。以特征点为中心光栅化有限邻域，
  // 重复采样时边界连续。与 R 通道的平滑平流场分开，避免整片烟同时伸缩。
  const packed = new Uint8Array(N * N * N * 2);
  for (let k = 0; k < grid.length; k++) packed[k * 2] = grid[k] * 255;
  for (const [count, amplitude] of [
    [6, 147],
    [12, 74],
    [24, 34],
  ]) {
    const span = N / count;
    grid.fill(span * span);
    for (let z = 0; z < count; z++)
      for (let y = 0; y < count; y++)
        for (let x = 0; x < count; x++) {
          const cx = (x + 0.06 + 0.88 * random()) * span,
            cy = (y + 0.06 + 0.88 * random()) * span,
            cz = (z + 0.06 + 0.88 * random()) * span;
          for (let k = Math.ceil(cz - span); k <= cz + span; k++) {
            const a = ((k + N) % N) * N * N;
            for (let j = Math.ceil(cy - span); j <= cy + span; j++) {
              const b = a + ((j + N) % N) * N,
                d = (k - cz) ** 2 + (j - cy) ** 2;
              if (d >= span * span) continue;
              for (let i = Math.ceil(cx - span); i <= cx + span; i++) {
                const index = b + ((i + N) % N);
                grid[index] = Math.min(grid[index], d + (i - cx) ** 2);
              }
            }
          }
        }
    for (let k = 0; k < grid.length; k++) packed[k * 2 + 1] += Math.floor(amplitude * (1 - Math.sqrt(grid[k]) / span));
  }
  const tex = new T.Data3DTexture(packed, N, N, N);
  tex.format = T.RGFormat;
  tex.minFilter = tex.magFilter = T.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = T.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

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

const fragmentShader = /* glsl */ `
precision highp sampler3D;
varying vec2 vUv;
varying vec3 eyeRay;
uniform sampler2D frame, depthMap;
uniform sampler3D billows;
uniform mat3 padFrame, rocketFrame;
uniform vec3 padEye, rocketEye, padSun, rocketSun;
uniform float met, maxDepth, radius, day, power, solid, lift, density;
uniform float ignition,groundFade;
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

// 蒸汽从两个导流口排出。外缘环流把上方物质向后卷，流场沿风向继续漂移。
float steam(vec3 p,float age,float front,float height,float spread){
  vec3 q=p-vec3(.91,.36,-.45)*max(0.,met-2.8);
  float x=abs(q.x);
  float u=clamp(x/max(1.,front),0.,1.3);
  float loft=smoothstep(.05,.63,u);
  float drift=max(0.,met-2.4);
  float bottom=-5.65+drift*.76;
  float rise=height*(.046+.17*loft);
  float width=spread*(.28+.524*loft);
  float a=(x-front*.557)/(front*.49+1.45);
  float b=(q.y-bottom-rise)/(height*(.19+.293*loft)+1.32);
  float c=q.z/(width+1.3);
  float d=length(vec3(a,b,c))-.87;
  // 上掀的前缘、卷回的中层和贴地扩散的低层各有不同的宽高比。
  float secondary=length(vec3((x-front*.378)/(.237*front+1.),
     (q.y-bottom-height*.213)/(.37*height+1.6),(q.z-.17*spread)/(.54*spread+1.)))-.86;
  float crown=length(vec3((x-front*.719)/(.23*front+1.),
     (q.y-bottom-height*.345)/(.433*height+1.24),(q.z+.29*spread)/(.61*spread+1.)))-.89;
  float surge=length(vec3((x-front*.734)/(.48*front+1.),
     (q.y-bottom-height*.084)/(.209*height+1.42),q.z/(1.17*spread+1.)))-.92;
  float feeder=length(vec3(max(0.,x-front*.62)/(.35*front+1.),
     (q.y-bottom)/(height*.17+2.1), q.z/(.44*spread+1.)))-1.;
  d=min(min(d,secondary),crown);
  float shape=min(min(d,surge),feeder);
  if(shape>.64||q.y< -8.46) return 0.;
  // 物质坐标围绕局部涡心反向旋转，大卷团与迎风面的纤维具有不同速度。
  float dir=sign(q.x)*smoothstep(0.,.18,u);
  vec3 st=vec3(x-front*.667,q.y-bottom-height*.247,q.z)/max(height,6.);
  float angle=(.39+.62*(1.-exp(-age*.38))+.19*sin(age*1.19+dir))*exp(-1.42*dot(st.xy,st.xy));
  float co=cos(angle),si=sin(angle);
  st.xy=mat2(co,-si,si,co)*st.xy;
  st.x=dir*st.x;
  st+=vec3(.23*dir,.52,-.085*dir);
  vec2 large=cells(st*.398+vec3(dir*.021,age*.021,.047));
  vec3 curl=vec3(large.g,large.r,-large.g)*.217;
  vec3 adv=st*.79+curl+vec3(.027*dir*age,-.052*age,.02*age);
  vec2 mid=cells(adv);
  vec2 fine=cells(adv*2.68+vec3(0.,-.033*age,.037*age));
  float wisp=noise3(adv*6.84-vec3(.15,age*.24,0.))-.5;
  float erosion=dot(large,vec2(1.16,.935))+dot(mid,vec2(.51,.62))+
    dot(fine,vec2(.271,.291))+wisp*.146;
  erosion*=1.-.28*smoothstep(.57,1.19,u);
  float core=1.-smoothstep(-.158,.112,shape-erosion);
  float broken=1.-smoothstep(-.12,.08,shape-.17-erosion*.91-wisp*.42);
  float dens=core*(.56+mid.r*.61+large.g*.62)+broken*.052;
  dens*=1.-smoothstep(1.18,1.43,u);
  float jet=1.-smoothstep(2.9,5.7,length(q.yz+vec2(5.,0.))-fine.r*4.);
  jet*=1.-smoothstep(1.,8.+age*1.52,x);
  return max(0.,dens+jet*(1.-smoothstep(1.,5.4,met))*.63);
}

vec4 padCloud(vec3 rd, float limit) {
  float age=max(0.,met-ignition);
  float release=smoothstep(0.,1.,met);
  float gain=smoothstep(.01,.74,age)*(1.-smoothstep(9.,41.,met));
  float hotT=max(0.,met);
  float front=envelope.x,height=envelope.y,spread=envelope.z;
  vec3 bounds=vec3(front*1.46,height*1.49+hotT,spread*1.58);
  vec3 wind=vec3(.91,0.,-.45)*max(0.,met-2.8);
  vec2 hit=clipBox(padEye-wind,rd,vec3(-bounds.x,-8.45,-bounds.z),bounds,limit);
  if(hit.y<=hit.x||gain<=0.) return vec4(0.);
  vec4 sum=vec4(0.);
  float ds=max(.048,(hit.y-hit.x)/74.);
  float t=hit.x+(.34+.32*jitter())*ds;
  float fire=power*(1.-smoothstep(6.,72.,lift))*(.93+.07*sin(47.*met))*(1.+.72*release);
  float reflected=power*release*(.43+.57*solid)*(1.02-day*.85)*(1.-smoothstep(143.,346.,lift));
  vec3 source=vec3(0.,max(-2.,lift-13.),0.);
  vec3 sky=mix(vec3(.018,.031,.057),vec3(.122,.171,.226),day);
  vec3 sun=mix(vec3(.048,.061,.09),vec3(1.07,.983,.886),day);
  // 顺着太阳入射方向看时，汽滴前向散射形成亮边。
  float scatter=1.+.89*pow(max(0.,dot(padSun,rd)),7.);
  for(int i=0;i<74;i++) {
    if(t>hit.y || sum.a>.992) break;
    vec3 p=padEye+t*rd;
    float rho=steam(p,age,front,height,spread)*gain;
    if(rho>.003) {
      float shade=steam(p+padSun*(.24+height*.056),age,front,height,spread);
      float occluded=steam(p+padSun*(.64+height*.17),age,front,height,spread);
      float direct=exp(-shade*3.94-occluded*2.34)*clamp(.73+(rho-shade)*1.67,.27,1.16);
      float top=smoothstep(-6.,height*.74,p.y);
      float glow=exp(-length(p*vec3(.131,.15,.182)+vec3(0.,.31,0.)));
      vec3 c=sky*(.49+.88*top)+sun*direct*(.48+.5*top)*scatter;
      c+=fire*glow*vec3(4.62,1.14,.132)*(.7+.6*direct);
      c+=vec3(8.5,2.25,.163)*fire*exp(-length(p.yz+vec2(4.5,0.))*.47-abs(p.x)*.135);
      // 离台后光源向上移动，照亮朝向尾焰的顶部云团，光通量按距离平方衰减。
      vec3 span=p-source;
      if(reflected>.002){
        vec3 inward=span*min(.68,(.35+height*.118)/max(.1,length(span)));
        float block=steam(p-inward,age,front,height,spread);
        float transmittance=.117+.883*exp(-5.1*block);
        float bounce=reflected*(.51+top*.76)/(1.+dot(span,span)*.0022);
        c+=bounce*transmittance*mix(vec3(2.21,.893,.129),vec3(.48,1.26,2.52),clean);
      }
      // 有限步长的解析消光。重叠处积分到光学厚度饱和即停止。
      float extinction=1.-exp(-rho*ds*(.75+.11*release));
      sum+=vec4(c,1.)*(1.-sum.a)*extinction;
    }
    t+=ds;
  }
  return sum;
}
// 机体局部 −Y 为排气方向。高马赫数层结逐渐稀薄，固体发动机带有更浓的颗粒尾迹。
vec4 wake(vec3 rd,float limit) {
  float extent=min(1350.,max(6.,lift+7.6));
  float b=radius;
  float width=2.2*b+extent*.082;
  vec2 hit=clipBox(rocketEye,rd,vec3(-width,-extent,-width),vec3(width,0.,width),limit);
  if(hit.y<=hit.x)return vec4(0.);
  float slope=.066;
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
    float edge=noise3(uv*2.58+vec3(.067*met,-.093*met,.11))-.5;
    float dist=length(p.xz)/w;
    float rho=1.-smoothstep(.47,1.18,dist-n*1.25-edge*.62);
    rho*=smoothstep(b*2.4,b*8.+6.,y+w*(n+edge))*(1.-smoothstep(960.,1350.,y))*density;
    if(rho>.008) {
      float s=noise3(uv+vec3(rocketSun.xz*.119,-rocketSun.y*.074))-.5;
      float light=clamp(.63+(n-s)*1.54+dot(rocketSun.xz,p.xz/w)*.51,.064,1.);
      float glow=exp(-y/(b*2.94+3.7))*(1.22+1.34*solid)*power;
      float hotSpot=(1.25+1.74*edge+n*2.)*exp(-dist*dist*1.23);
      vec3 color=mix(vec3(.057,.079,.128),vec3(.76,.733,.674),light)*(.097+.903*day);
      color+=mix(vec3(4.38,.96,.069),vec3(.352,1.36,2.74),clean)*glow*max(0.,hotSpot);
      color+=vec3(.42,.304,.187)*glow;
      float extinction=1.-exp(-max(.0,rho*(.84+n*1.16+edge*.55))*ds*2.31/w);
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

void main() {
  vec3 ray=normalize(eyeRay);
  vec3 localRay=rocketFrame*ray;
  float z=texture2D(depthMap,vUv).x;
  float limit=(exp2(z*maxDepth)-1.)*1000.*length(eyeRay);
  vec2 uv=vUv;
  if(power>.015)uv+=heatHaze(localRay,limit);
  vec3 color=texture2D(frame,uv).rgb;
  if(ground){
    vec4 fog=padCloud(padFrame*ray,limit)*groundFade;
    color=color*(1.-fog.a)+fog.rgb;
  }
  if(flight){
    vec4 fog=wake(localRay,limit);
    color=color*(1.-fog.a)+fog.rgb;
  }
  if(condensation>.001){
    vec4 fog=vaporCone(localRay,limit);
    color=color*(1.-fog.a)+fog.rgb;
  }
  gl_FragColor=vec4(color,1.);
}`;

export class LaunchCloudPass extends Pass {
  private material = new T.ShaderMaterial({
    vertexShader,
    fragmentShader,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      frame: { value: null },
      depthMap: { value: null },
      billows: { value: volumeNoise() },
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
    },
  });
  private quad = new FullScreenQuad(this.material);
  get texture(): T.Data3DTexture {
    return this.material.uniforms.billows.value;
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
    const u = this.material.uniforms;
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
    u.projection.value = camera.projectionMatrix.elements[5];
    u.clean.value = +(s.fuel === 'hydrolox' && !R.boostersBurning);
    const smooth = T.MathUtils.smoothstep;
    u.condensation.value = R.fairing ? 0.65 * smooth(R.mach, 0.873, 0.996) * (1 - smooth(R.mach, 1.014, 1.19)) : 0;
    u.shoulder.value = rocket.fairingBase + rocket.geom.fairing.length * 0.548;
    u.bodyRadius.value = rocket.geom.fairing.diameter * 0.5;
    u.envelope.value.copy(site.apron.extent);
    u.radius.value = s.diameter * 0.5 + (bo && R.boostersBurning ? bo.diameter * 0.74 : 0);
    u.maxDepth.value = Math.log2(camera.far + 1);
    u.invProjection.value.copy(camera.projectionMatrixInverse);
    const basis = (frame: T.Object3D, eye: T.Vector3, dir: T.Vector3, toLocal: T.Matrix3) => {
      frame.worldToLocal(eye.copy(camera.position));
      const q = frame.getWorldQuaternion(new T.Quaternion()).invert();
      dir.copy(sun).applyQuaternion(q);
      toLocal.setFromMatrix4(new T.Matrix4().makeRotationFromQuaternion(q.multiply(camera.quaternion)));
    };
    basis(site.enu, u.padEye.value, u.padSun.value, u.padFrame.value);
    basis(rocket.inner, u.rocketEye.value, u.rocketSun.value, u.rocketFrame.value);
    u.day.value = T.MathUtils.smoothstep(u.padSun.value.y, -0.16, 0.21);
  }

  render(renderer: T.WebGLRenderer, write: T.WebGLRenderTarget, read: T.WebGLRenderTarget) {
    this.material.uniforms.frame.value = read.texture;
    this.material.uniforms.depthMap.value = read.depthTexture;
    renderer.setRenderTarget(write);
    this.quad.render(renderer);
  }

  dispose() {
    this.material.uniforms.billows.value.dispose();
    this.material.dispose();
    this.quad.dispose();
  }
}
