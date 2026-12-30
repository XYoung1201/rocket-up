/** 分离小火箭的短促焰流，以及固体助推器燃尽后喷口持续冒出的余烟。 */
import * as T from 'three';
import { noiseMap } from './noise';
import { rand } from './util';
import { TAU } from './hardware';
import { ease } from './kinematics';

export interface Nozzle {
  at: [number, number, number];
  /** 排气方向（单位矢量） */
  dir: [number, number, number];
  length: number;
}
/** 分离小火箭工作时间 s */
export const SEP_BURN = 1.4;

const cone = new T.ConeGeometry(1, 1, 20, 6, true).translate(0, -0.5, 0);

/** 一组小火箭共用一个网格。焰流轴线沿局部 −Y，底部张开。 */
export function sepJets(nozzles: Nozzle[]) {
  const geo = cone.clone();
  const mat = new T.ShaderMaterial({
    uniforms: { power: { value: 0 }, time: { value: 0 }, noiseMap: { value: noiseMap } },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 p;
      varying float rim;
      void main(){
        p=position;
        mat4 m=modelViewMatrix*instanceMatrix;
        vec4 eye=m*vec4(position,1.);
        vec3 n=normalize(mat3(m)*normalize(vec3(position.x,.12,position.z)));
        rim=abs(dot(n,normalize(-eye.xyz)));
        gl_Position=projectionMatrix*eye;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <logdepthbuf_pars_fragment>
      uniform sampler2D noiseMap;
      uniform float power,time;
      varying vec3 p;
      varying float rim;
      void main(){
        #include <logdepthbuf_fragment>
        // 插值可能略微越界，负底数的 pow 会产生 NaN 并被泛光扩散成黑块。
        float s=clamp(-p.y,0.,1.);
        float n=texture2D(noiseMap,vec2(atan(p.x,p.z+1.e-5)*.32,s*.8-time*3.1)).g;
        float a=power*pow(1.-s,1.5)*smoothstep(0.,.55,rim)*(.45+.9*n);
        vec3 c=mix(vec3(1.,.93,.78)*2.6,vec3(1.,.55,.24),smoothstep(0.,.45,s));
        gl_FragColor=vec4(c*a,a*.35);
      }`,
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    blending: T.CustomBlending,
    blendSrc: T.OneFactor,
    blendDst: T.OneMinusSrcAlphaFactor,
  });
  const mesh = new T.InstancedMesh(geo, mat, nozzles.length);
  const down = new T.Vector3(0, -1, 0);
  nozzles.forEach((n, i) =>
    mesh.setMatrixAt(
      i,
      new T.Matrix4().compose(new T.Vector3(...n.at), new T.Quaternion().setFromUnitVectors(down, new T.Vector3(...n.dir)), new T.Vector3(n.length * 0.17, n.length, n.length * 0.17)),
    ),
  );
  mesh.name = '分离小火箭';
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  mesh.visible = false;
  return {
    mesh,
    /** age 为点火后的时间 */
    update(age: number) {
      mesh.visible = age >= 0 && age < SEP_BURN;
      if (!mesh.visible) return;
      mat.uniforms.power.value = ease(age, 0, 0.05) * (1 - ease(age, SEP_BURN * 0.72, SEP_BURN));
      mat.uniforms.time.value = age;
    },
  };
}
export type SepJets = ReturnType<typeof sepJets>;

/** 余烟持续时间 s */
export const SMOKE_LIFE = 45;

/** 固体助推器喷口（局部原点，朝 −Y）的余烟。radius 为喷口半径 m。 */
export function burnoutSmoke(radius: number) {
  const n = 64;
  const random = rand(5213);
  const seed = Float32Array.from({ length: n * 4 }, () => random());
  const base = new T.PlaneGeometry(1, 1);
  const geo = new T.InstancedBufferGeometry();
  geo.setAttribute('position', base.attributes.position);
  geo.setIndex(base.index);
  geo.setAttribute('seed', new T.InstancedBufferAttribute(seed, 4));
  geo.instanceCount = n;
  const mat = new T.ShaderMaterial({
    uniforms: { elapsed: { value: 0 }, strength: { value: 1 }, noiseMap: { value: noiseMap }, radius: { value: radius } },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      attribute vec4 seed;
      uniform float elapsed,strength,radius;
      varying vec2 plane;
      varying vec3 flow;
      varying float alpha;
      void main(){
        float life=1.5+1.5*seed.x;
        float cycle=elapsed/life+seed.w;
        float age=fract(cycle);
        // 燃尽瞬间之前还没有烟团
        float born=step(age*life,elapsed);
        float a=${TAU.toFixed(6)}*seed.y;
        float reach=age*life*(5.+7.*seed.z);
        vec3 c=vec3(cos(a),0.,sin(a))*radius*(.45*seed.x+age*1.7)-vec3(0.,reach,0.);
        vec4 eye=modelViewMatrix*vec4(c,1.);
        eye.xy+=position.xy*radius*(1.+4.4*age)*.001;
        plane=position.xy;
        flow=vec3(seed.zw+floor(cycle)*.37,.17+.14*age);
        alpha=born*strength*.5*smoothstep(0.,.08,age)*pow(max(0.,1.-age),1.6);
        gl_Position=projectionMatrix*eye;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <logdepthbuf_pars_fragment>
      uniform sampler2D noiseMap;
      varying vec2 plane;
      varying vec3 flow;
      varying float alpha;
      void main(){
        float d=dot(plane,plane)*4.;
        if(d>1.||alpha<.003)discard;
        #include <logdepthbuf_fragment>
        vec2 f=texture2D(noiseMap,flow.xy+plane*flow.z).rg;
        float density=smoothstep(.2,.7,f.x*.45+f.y*.55-.3*d)*(1.-smoothstep(.1,1.,d));
        gl_FragColor=vec4(mix(vec3(.6,.59,.58),vec3(.93,.92,.9),f.y),alpha*density);
      }`,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new T.Mesh(geo, mat);
  mesh.name = '燃尽余烟';
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  return {
    mesh,
    update(elapsed: number) {
      mesh.visible = elapsed >= 0 && elapsed < SMOKE_LIFE;
      mat.uniforms.elapsed.value = elapsed;
      mat.uniforms.strength.value = (1 - ease(elapsed, SMOKE_LIFE * 0.35, SMOKE_LIFE)) * (0.55 + 0.45 * Math.exp(-elapsed / 6));
    },
  };
}
export type BurnoutSmoke = ReturnType<typeof burnoutSmoke>;
