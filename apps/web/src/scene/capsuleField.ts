/** 返回舱落点周围的近景地面或海面。底色取自全球影像在该处的颜色，与远处的地表衔接。 */
import * as T from 'three';
import { DEG, enuBasis, geodeticToEcef } from '@rocket-up/core';
import { noiseMap } from './noise';
import { LandingDust } from './landingDust';
import { seaFragment, seaVertex } from './recoverySite';
import { rand } from './util';
import { TAU, disposeModels } from './hardware';
import { ease } from './kinematics';

const axes = (v: number[]) => new T.Vector3(v[0], v[2], -v[1]);

const groundVertex = /* glsl */ `
#include <common>
#include <shadowmap_pars_vertex>
#include <logdepthbuf_pars_vertex>
varying vec2 p;
varying float dist;
void main(){
  p=position.xz;
  vec3 objectNormal=vec3(0.,1.,0.);
  vec3 transformedNormal=normalMatrix*objectNormal;
  vec4 worldPosition=modelMatrix*vec4(position,1.);
  vec4 eye=viewMatrix*worldPosition;
  dist=length(eye.xyz)*1000.;
  gl_Position=projectionMatrix*eye;
  #include <shadowmap_vertex>
  #include <logdepthbuf_vertex>
}`;
const groundFragment = /* glsl */ `
#include <common>
#include <packing>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <shadowmask_pars_fragment>
#include <logdepthbuf_pars_fragment>
uniform sampler2D noiseMap,dayMap;
uniform vec4 place;
uniform vec3 sunLocal;
uniform float day,fade;
varying vec2 p;
varying float dist;
float field(vec2 q){
  return texture2D(noiseMap,q*.0009).r*9.+texture2D(noiseMap,q*.0062).g*1.6+texture2D(noiseMap,q*.041).b*.26+texture2D(noiseMap,q*.23).b*.05*(1.-smoothstep(60.,260.,dist));
}
void main(){
  #include <logdepthbuf_fragment>
  float r=length(p);
  vec2 uv=place.xy+vec2(p.x*place.z,-p.y)*place.w;
  vec3 base=textureLod(dayMap,uv,1.).rgb;
  vec4 a=texture2D(noiseMap,p*.00037),b=texture2D(noiseMap,p*.0043),c=texture2D(noiseMap,p*.037),d=texture2D(noiseMap,p*.41),e=texture2D(noiseMap,p*2.7);
  float near=1.-smoothstep(30.,240.,dist);
  float green=smoothstep(.0,.06,base.g-max(base.r,base.b));
  vec3 soil=mix(base,vec3(dot(base,vec3(.34))),.25);
  vec3 col=soil*(.72+.42*a.r+.3*(b.g-.5));
  // 干河床、砾石滩和稀疏的骆驼刺
  float wash=smoothstep(.53,.6,b.r+.35*(a.g-.5));
  col=mix(col,soil*vec3(1.22,1.17,1.08),wash*.5);
  float brush=smoothstep(.62,.72,c.g+.22*(b.b-.5))*mix(.35,.8,green);
  col=mix(col,vec3(.075,.085,.045)*(.7+.6*d.g),brush*(1.-smoothstep(400.,2600.,dist))*.62);
  // 近处的砾石颗粒：亮面与背光小影成对出现
  float close=1.-smoothstep(14.,90.,dist);
  float grit=texture2D(noiseMap,p*1.13).a-texture2D(noiseMap,p*1.13+sunLocal.xz*.012).a;
  float pebble=smoothstep(.66,.8,texture2D(noiseMap,p*.83).b);
  col*=1.+near*.8*(d.b-.5)+close*(.55*grit+.5*(e.b-.5));
  col=mix(col,col*1.45+.012,pebble*close*.6);
  float s=max(.3,dist*.0016);
  float h=field(p);
  vec3 n=normalize(vec3(h-field(p+vec2(s,0.)),s*1.25,h-field(p+vec2(0.,s))));
  float light=max(0.,dot(n,sunLocal));
  float shade=getShadowMask();
  col*=(.24+.05*n.y+1.05*light*mix(.25,1.,shade))*(.03+.97*day);
  vec3 air=mix(vec3(.004,.008,.02),vec3(.462,.693,.894),day);
  col=mix(col,air,1.-exp(-dist*.00005));
  float alpha=(1.-smoothstep(5200.,9000.,r))*fade;
  if(alpha<.004)discard;
  gl_FragColor=vec4(col,alpha);
}`;

export class CapsuleField {
  readonly frame = new T.Group();
  readonly enu = new T.Group();
  private at: T.Vector3;
  private dust: LandingDust;
  private mat: T.ShaderMaterial;
  private burst = 0;
  private flame = new T.Color(0, 0, 0);
  /** 海面涌浪，返回舱随之起伏 m */
  heave = 0;

  constructor(
    readonly lat: number,
    readonly lon: number,
    readonly water: boolean,
    dayMap: T.IUniform,
  ) {
    this.at = axes(geodeticToEcef(lat * DEG, lon * DEG, 0)).multiplyScalar(1e-3);
    const b = enuBasis(lat * DEG, lon * DEG);
    this.enu.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(axes(b.e), axes(b.u), axes(b.n).negate()));
    this.enu.scale.setScalar(1e-3);
    this.frame.add(this.enu);
    const outer = water ? 36000 : 9200;
    const rings = 70,
      seg = 128;
    const pos: number[] = [],
      idx: number[] = [];
    for (let i = 0; i <= rings; i++)
      for (let j = 0; j <= seg; j++) {
        const r = outer * (i / rings) ** 2.3,
          a = (j / seg) * TAU;
        const k = pos.length / 3;
        pos.push(Math.cos(a) * r, -(r * r) / 12756274, Math.sin(a) * r);
        if (i < rings && j < seg) idx.push(k, k + 1, k + seg + 1, k + 1, k + seg + 2, k + seg + 1);
      }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    const blend = {
      blending: T.CustomBlending,
      blendSrc: T.SrcAlphaFactor,
      blendDst: T.OneMinusSrcAlphaFactor,
      depthTest: false,
      depthWrite: true,
      fog: false,
      side: T.DoubleSide,
    } as const;
    const sun = { value: new T.Vector3(0, 1, 0) };
    this.mat = water
      ? new T.ShaderMaterial({
          defines: { OPEN_SEA: '' },
          uniforms: { noiseMap: { value: noiseMap }, sunDir: sun, day: { value: 1 }, uTime: { value: 0 }, uFade: { value: 1 }, uFlash: { value: 0 } },
          vertexShader: seaVertex,
          fragmentShader: seaFragment,
          ...blend,
        })
      : new T.ShaderMaterial({
          lights: true,
          uniforms: {
            ...T.UniformsUtils.clone(T.UniformsLib.lights),
            noiseMap: { value: noiseMap },
            dayMap,
            sunLocal: sun,
            day: { value: 1 },
            fade: { value: 1 },
            place: { value: new T.Vector4(lon / 360 + 0.5, lat / 180 + 0.5, 0.5 / Math.cos(lat * DEG), 1 / 20015000) },
          },
          vertexShader: groundVertex,
          fragmentShader: groundFragment,
          ...blend,
        });
    const mesh = new T.Mesh(g, this.mat);
    mesh.renderOrder = -899;
    mesh.frustumCulled = false;
    mesh.receiveShadow = !water;
    this.enu.add(mesh);
    if (!water) this.enu.add(this.stones());
    this.dust = new LandingDust(water);
    this.enu.add(this.dust.mesh);
  }

  private stones() {
    const rnd = rand(6113);
    const mesh = new T.InstancedMesh(new T.DodecahedronGeometry(1, 1), new T.MeshStandardMaterial({ color: 0x8a7a66, roughness: 0.95, fog: false }), 260);
    const m = new T.Matrix4(),
      q = new T.Quaternion(),
      e = new T.Euler();
    for (let i = 0; i < 260; i++) {
      const a = rnd() * TAU,
        d = 5 + 420 * rnd() ** 1.7,
        s = 0.06 + 0.5 * rnd() ** 4;
      m.compose(new T.Vector3(Math.cos(a) * d, s * 0.2, Math.sin(a) * d), q.setFromEuler(e.set(rnd(), rnd() * 6, rnd())), new T.Vector3(s, s * (0.5 + 0.4 * rnd()), s * 1.2));
      mesh.setMatrixAt(i, m);
    }
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    return mesh;
  }

  /** 触地瞬间扬尘或溅起水花 */
  touch() {
    this.burst = 1;
  }

  update(center: T.Vector3, gmst: number, sun: T.Vector3, time: number, dt: number, point: T.Vector3, camera: T.Camera, show: boolean) {
    this.frame.rotation.y = gmst;
    this.frame.position.copy(this.at).applyQuaternion(this.frame.quaternion).add(center);
    this.frame.updateMatrixWorld(true);
    const up = this.frame.position.clone().sub(center).normalize();
    const height = camera.position.clone().sub(this.frame.position).dot(up);
    const fade = 1 - ease(height, 3.5, 8);
    this.frame.visible = show && fade > 0.004 && camera.position.distanceTo(this.frame.position) < 40;
    const day = ease(up.dot(sun), -0.12, 0.2);
    const u = this.mat.uniforms;
    u.day.value = day;
    if (this.water) {
      u.sunDir.value.copy(sun);
      u.uTime.value = time;
      u.uFade.value = fade;
    } else {
      const inv = this.enu.getWorldQuaternion(new T.Quaternion()).invert();
      u.sunLocal.value.copy(sun).applyQuaternion(inv);
      u.fade.value = fade;
    }
    this.heave = this.water ? 0.22 * Math.sin(time * 0.9) + 0.1 * Math.sin(time * 1.7 + 1) : 0;
    const hit = this.enu.worldToLocal(point.clone());
    this.burst = Math.max(0, this.burst - dt * 0.8);
    this.dust.update(dt, this.burst, hit.x, hit.z, day, this.flame, fade);
  }

  dispose() {
    this.frame.removeFromParent();
    disposeModels(this.frame);
  }
}
