/** 发射前后的细小尺度特效。所有粒子都从仿真时刻解析求值，变速、暂停和复位不依赖帧率。 */
import * as T from 'three';
import type { VehicleGeometry } from '@rocket-up/core';
import { rand } from './util';
import { noiseMap } from './noise';
import { waterOutlets } from './kinematics';

const vertex = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec4 seed;
attribute vec3 origin;
uniform float met,clock,day,ignition,opening;
varying vec2 vPlane;
varying vec4 vTint;
varying vec3 eddy;

void main(){
  vec3 p=origin;
  vec3 velocity=vec3(0.);
  float width=0.;
  float stretch=0.;
  vec3 offset=seed.yzw-.5;
  vPlane=position.xy;
  eddy=vec3(0.);
  #ifdef VENT
    // 冷气先沿泄压口喷出，再下沉、卷吸空气、随风向海面飘散。
    float life=2.8+seed.y*1.65;
    float age=fract(clock/life+seed.x)*life;
    float at=met-age;
    float fraction=age/life;
    float reach=1.-exp(-2.3*age);
    float side=sign(p.x);
    float flow=.78+.16*sin((clock-age)*1.87+side)+.06*sin((clock-age)*5.2);
    p+=vec3(side*reach*1.49+age*(side>0.?1.86:.08),-.43*age*age-.23*reach,reach*.49+age*.64);
    p+=age*vec3(sin(clock*.73+age+side),.67*cos(clock*1.3-age*2.),.54*sin(age*2.8))* .42;
    p+=offset*(.078+age*1.12);
    width=(.19+age*1.92)*(.69+seed.z*.62);
    float angle=seed.y*6.283+age*(seed.w-.55);
    vPlane=mat2(cos(angle),sin(angle),-sin(angle),cos(angle))*vPlane;
    float density=flow*.136*(1.-smoothstep(.19,.98,fraction))*(1.-smoothstep(-2.7,-.7,at));
    vec3 steam=mix(vec3(.257,.317,.411),vec3(1.41,1.47,1.52),day);
    vTint=vec4(steam,density);
    eddy=vec3(seed.zw+age*vec2(.019,.012),.25+seed.y*.15);
  #endif
  #if defined(DELUGE) || defined(STREAM)
    // 水束离开喷嘴以后遵循抛物线。泵爬升只改变新进入场景的水滴。
    float life=.82+seed.y*.37;
    float age=fract(clock/life+seed.x)*life;
    #ifdef STREAM
      age=(.5-position.y)*.83;
    #endif
    float at=met-age;
    float openingRate=smoothstep(-5.,-4.49,at)*(1.-smoothstep(5.4,6.6,at));
    float d=sign(p.z);
    float speed=opening+1.52;
    vec3 initial=vec3(-.16*p.x,.79,-d*speed);
    #ifdef DELUGE
      initial+=vec3(offset.z*1.67,offset.y*1.53,offset.x*1.74);
      p+=offset*.18;
    #endif
    initial*=openingRate;
    p+=initial*age+vec3(0.,-4.905*age*age,0.);
    velocity=initial-vec3(0.,9.81*age,0.);
    float heat=smoothstep(ignition,ignition+.416,met)*(1.-smoothstep(3.,7.,met));
    float release=smoothstep(-.019,.16,met)*heat;
    float contact=smoothstep(.22,.56,age);
    float pressure=heat*(.57+.43*release);
    float deflection=sign(origin.x+.04)*pressure*age*age;
    float broken=1.-pressure*smoothstep(.161,.526,age);
    openingRate*=broken;
    p.z+=d*pressure*contact*(age+.26);
    p.x+=deflection*age*4.9;
    velocity.x+=deflection*14.7;
    p.y+=heat*age*age*(.51+1.4*offset.z);
    vec3 col=mix(vec3(.095,.193,.265),vec3(.68,.88,1.06),day);
    col+=vec3(2.41,.656,.084)*heat*exp(-abs(p.z)*.39);
    col*=.89+.11*openingRate;
    #ifdef STREAM
      vPlane=vec2(position.x,age);
      eddy=vec3(clock,origin.x,origin.z);
      width=.23+age*(.49+age*.94)*(1.+pressure);
      vTint=vec4(col,openingRate*(1.-smoothstep(.18,.83,age)));
    #else
      width=.005+seed.y*.012+age*.023;
      stretch=.009+seed.x*.018;
      vTint=vec4(col*(.62+seed.w*.94),openingRate*.45*(1.-smoothstep(.58,.89,age)));
    #endif
  #endif
  #ifdef DROPLET
    // 从水帘与高温燃气接触处甩出的短寿命水滴。出发时的工况决定初速度。
    float life=.33+.61*seed.w;
    float age=fract(clock/life+seed.x)*life;
    float born=met-age;
    float gain=smoothstep(ignition+.04,ignition+.3,born)*(1.-smoothstep(1.92,4.7,born));
    float release=smoothstep(-.019,.21,born);
    float signZ=sign(p.z);
    p.x+=offset.x*.92;
    p.z=signZ*(opening-.93+.62*offset.z);
    p.y=-.13+offset.y*.67;
    vec3 initial=vec3(1.74*p.x/opening+offset.x*4.9,1.3+seed.z*3.81,signZ*(1.3+seed.w*4.27));
    initial*=.49+.71*release+seed.y*.51;
    float reach=1.-exp(-2.16*age);
    p+=initial*(reach/2.16)+vec3(0.,-4.905*age*age,0.);
    velocity=initial*(1.-reach)-vec3(0.,9.81*age,0.);
    width=.005+.011*seed.y;
    stretch=.004+.009*seed.z;
    vec3 col=mix(vec3(.294,.37,.446),vec3(1.25,1.43,1.51),day)
      +vec3(3.17,.922,.176)*exp(-.26*abs(p.z))*(1.+release);
    vTint=vec4(col,gain*(.36+.51*seed.z)*(1.-smoothstep(.28,.97,age/life)));
  #endif
  #ifdef SPARK
    float life=.34+seed.w*.57;
    float age=fract(clock/life+seed.x)*life;
    float at=met-age-ignition;
    float pulse=smoothstep(.03,.15,at)*(1.-smoothstep(.56,1.47,at));
    vec3 initial=vec3(sign(origin.x)*(8.+seed.z*27.),seed.y*9.8+.52,offset.z*7.);
    p+=initial*age+vec3(0.,-4.9*age*age,0.);
    velocity=initial-vec3(0.,9.8*age,0.);
    width=.018+.033*seed.y;
    stretch=.015;
    vTint=vec4(vec3(12.,2.03,.067)*(.69+seed.y),pulse*(1.-age/life));
  #endif
  vec4 eye=modelViewMatrix*vec4(p,1.);
  vec3 vel=mat3(modelViewMatrix)*velocity;
  // 视平面外的液滴仍会执行顶点着色，不能把掠过相机平面的投影速度无限拉长。
  vec2 flowView=vel.xy-vel.z*clamp(eye.xy/min(-.00001,eye.z),-2.,2.);
  float speedView=length(flowView);
  vec2 dir=speedView>.00001?flowView/max(.00001,speedView):vec2(0.,1.);
  eye.xy+=vec2(dir.y,-dir.x)*position.x*width*.001;
  #ifndef STREAM
    eye.xy+=dir*position.y*(width*.001+stretch*speedView);
  #endif
  gl_Position=projectionMatrix*eye;
  #include <logdepthbuf_vertex>
}
`;

const fragment = /* glsl */ `
#include <logdepthbuf_pars_fragment>
varying vec2 vPlane;
varying vec4 vTint;
varying vec3 eddy;
uniform sampler2D turbulence;
void main(){
  #ifdef STREAM
    vec2 uv=vec2(vPlane.x*.5+eddy.y,vPlane.y*.82-eddy.x*.81+eddy.z);
    vec3 spray=texture2D(turbulence,uv).rgb;
    float f=abs(vPlane.x*2.+(spray.g-.5)*vPlane.y*1.9);
  #else
    float f=dot(vPlane,vPlane)*4.;
  #endif
  if(f>=1. || vTint.a<=.001)discard;
  #include <logdepthbuf_fragment>
  float weight=1.-smoothstep(.046,1.,f);
  #ifdef VENT
    vec3 noise=texture2D(turbulence,vPlane*eddy.z+eddy.xy).rgb;
    weight*=smoothstep(.19,.73,dot(noise,vec3(.47,.35,.18))-.23*f);
  #endif
  vec3 rgb=vTint.rgb;
  #ifdef STREAM
    rgb*=.6+spray.b*1.31;
    weight=mix(.61,.95,spray.g)*smoothstep(.07,.45,spray.b+.32-f*.43);
    weight*=1.-smoothstep(.72,1.,f);
  #endif
  gl_FragColor=vec4(rgb,weight*vTint.a);
}`;

export class PadEffects {
  readonly group = new T.Group();
  private readonly shared = {
    met: { value: -30 },
    clock: { value: 0 },
    day: { value: 1 },
    ignition: { value: -3 },
    opening: { value: 1 },
    turbulence: { value: noiseMap },
  };
  private readonly jets: T.Mesh;
  private readonly streams: T.Mesh;
  private readonly glow: T.Mesh;
  private readonly spray: T.Mesh;
  private readonly vents: T.Mesh | null = null;

  constructor(opening: number, g: VehicleGeometry, H: number) {
    this.shared.ignition.value = g.stages[0].solid ? 0 : -3;
    this.shared.opening.value = opening;
    const random = rand(54312);
    const create = (kind: string, count: number, source: (i: number) => number[]) => {
      const geometry = new T.InstancedBufferGeometry();
      const base = new T.PlaneGeometry(1, 1, 1, kind === 'STREAM' ? 60 : 1);
      geometry.setIndex(base.index);
      geometry.setAttribute('position', base.attributes.position);
      geometry.instanceCount = count;
      const starts: number[] = [],
        seeds: number[] = [];
      for (let i = 0; i < count; i++) {
        starts.push(...source(i));
        seeds.push(random(), random(), random(), random());
      }
      geometry.setAttribute('origin', new T.InstancedBufferAttribute(new Float32Array(starts), 3));
      geometry.setAttribute('seed', new T.InstancedBufferAttribute(new Float32Array(seeds), 4));
      const mat = new T.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader: fragment,
        uniforms: this.shared,
        defines: { [kind]: 1 },
        transparent: true,
        depthWrite: false,
        side: kind === 'STREAM' ? T.DoubleSide : T.FrontSide,
        blending: kind === 'SPARK' ? T.AdditiveBlending : T.NormalBlending,
      });
      mat.forceSinglePass = true;
      const mesh = new T.Mesh(geometry, mat);
      mesh.name = kind;
      mesh.frustumCulled = false;
      mesh.renderOrder = kind === 'SPARK' ? 4 : 1;
      this.group.add(mesh);
      return mesh;
    };
    const outlets = waterOutlets(opening, !!g.boosters);
    const nozzle = (i: number) => [outlets[Math.floor(i / 2) % outlets.length], 0.21, (i % 2 ? 1 : -1) * (opening + 0.84)];
    this.streams = create('STREAM', 2 * outlets.length, nozzle);
    this.jets = create('DELUGE', g.boosters ? 12400 : 6300, nozzle);
    this.spray = create('DROPLET', 5600, nozzle);
    this.glow = create('SPARK', 240, (i) => [(i % 2 ? 1 : -1) * (opening + 0.42), -2.96 + random(), (random() - 0.5) * opening]);
    const r = g.diameter * 0.5;
    const ports = g.stages.filter((s) => ['kerolox', 'hydrolox', 'methalox'].includes(s.fuel)).length;
    if (ports)
      this.vents = create('VENT', ports > 1 ? 176 : 94, (i) =>
        i % 2 && ports > 1 ? [-r - 0.01, H * 0.721, 0.13] : [r + 0.01, H * 0.522, 0.15],
      );
  }

  update(met: number, clock: number, day: number, enabled: boolean) {
    this.group.visible = enabled && met < 7.89;
    this.shared.clock.value = clock;
    this.shared.met.value = met;
    this.shared.day.value = day;
    const dt = met - this.shared.ignition.value;
    this.streams.visible = this.jets.visible = met > -5 && met < 7.8;
    this.glow.visible = dt > 0 && dt < 2.4;
    this.spray.visible = dt > 0 && met < 5.67;
    if (this.vents) this.vents.visible = met < 3.8;
  }
}
