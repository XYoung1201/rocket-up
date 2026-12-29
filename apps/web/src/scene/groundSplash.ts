/** 着陆点火后尾焰冲击地面形成的贴地火盘。 */
import * as T from 'three';
import { noiseMap } from './noise';

const splashVertex = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vP;
void main() {
vP = position;
gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
#include <logdepthbuf_vertex>
}`;

const splashFragment = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float power, time, seed, clean, thin;
uniform sampler2D noiseMap;
uniform vec3 core, flame;
varying vec3 vP;

void main() {
#include <logdepthbuf_fragment>
vec2 xz = vP.xz;
float r = length(xz);
if (r >= 1.0) discard;
vec2 dir = r > 1e-3 ? xz / r : vec2(0.);
float ang = atan(xz.y, xz.x);
float a01 = ang / 6.2831853 + .5;
// 极坐标 (径向, 环向) 采样可无缝环绕：环向铺满整数个周期且径向频率更低，火焰团自然沿径向拉成长条火舌；
// 叠一层低频域扭曲打散规则感，各层相位差让火舌随时间向四周翻滚流出。
vec2 warp = textureLod(noiseMap, xz * .31 + vec2(seed * .11, .21), 0.).rg - .5;
float flowR = r * .45 - time * .17;
float flowT = a01 * 4.0 + warp.x * .5;
vec4 a = textureLod(noiseMap, vec2(flowR, flowT) + vec2(.31, seed * .13 + .37), 0.);
vec4 b = textureLod(noiseMap, vec2(flowR * 1.5 - time * .07, flowT * 1.5) + a.gr * .06 + vec2(.53, seed * .09), 0.);
vec4 c = textureLod(noiseMap, vec2(flowR * 2.25 - time * .12, flowT * 2.25 + warp.y * .2) + b.rg * .05 + .71, 0.);
float turb = a.g * .46 + b.b * .34 + c.g * .20;
float streak = smoothstep(.32, .72, turb);
// 低频环向噪声决定各方向火舌的伸展长度，让外缘呈不规则多瓣形态而不是规则圆形。
vec4 lobeN = textureLod(noiseMap, vec2(a01 + seed * .07, r * .25 - time * .18 + .17), 0.);
vec4 rayN = textureLod(noiseMap, vec2(a01 * 2. + warp.x * .25, .63), 0.);
float reach = .34 + .34 * lobeN.g + .36 * rayN.g;
float tongue = 1. - smoothstep(reach - .3, reach + .05, r);
// 内圈冲击驻点最亮，中圈向外翻卷成火焰裙，外缘渐隐到地面。
float fall = exp(-r * 1.48);
float shoulder = exp(-pow((r - .25) / .21, 2.)) * .52;
float body = (fall * .86 + shoulder) * tongue * (1. - smoothstep(.84, 1.02, r));
float density = body * (.14 + 1.25 * streak) + exp(-r * 7.2) * .36;
if (density < .016) discard;
float hotness = clamp(.88 - r * 1.02 + (a.r - .5) * .5 + (c.g - .5) * .28, 0., 1.);
float temperature = clamp(hotness * 1.2, 0., 1.);
vec3 amber = mix(flame * vec3(1., .72, .30), core, temperature * temperature);
vec3 tint = mix(amber, mix(flame, core, temperature), clean);
vec3 emission = tint * (1.05 + 1.85 * temperature);
emission *= .86 + .22 * b.r + .14 * c.r;
emission += core * exp(-r * 5.5) * .42 * (1. - clean * .3);
float opacity = density * power * (1. - clean * .22) * thin;
opacity = min(opacity, .78);
if (opacity < .004) discard;
gl_FragColor = vec4(emission * opacity, opacity);
}`;

export class GroundSplash {
  mesh: T.Mesh<T.LatheGeometry, T.ShaderMaterial>;
  constructor() {
    const pts = [
      new T.Vector2(1e-3, 0.9),
      new T.Vector2(0.1, 0.96),
      new T.Vector2(0.22, 0.86),
      new T.Vector2(0.36, 0.65),
      new T.Vector2(0.52, 0.44),
      new T.Vector2(0.7, 0.26),
      new T.Vector2(0.86, 0.115),
      new T.Vector2(0.96, 0.03),
      new T.Vector2(1, 0)
    ];
    const mat = new T.ShaderMaterial({
      vertexShader: splashVertex,
      fragmentShader: splashFragment,
      uniforms: {
        power: { value: 0 },
        time: { value: 0 },
        seed: { value: 0 },
        clean: { value: 0 },
        thin: { value: 1 },
        flame: { value: new T.Color("#ff9448") },
        core: { value: new T.Color("#ffe6b8") },
        noiseMap: { value: noiseMap }
      },
      transparent: true,
      blending: T.CustomBlending,
      depthWrite: false,
      side: T.DoubleSide,
      blendSrc: T.OneFactor,
      blendDst: T.OneMinusSrcAlphaFactor
    });
    this.mesh = new T.Mesh(new T.LatheGeometry(pts, 56), mat);
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 8;
  }
  hide() {
    this.mesh.visible = false;
  }
  update(power: number, time: number, radius: number, height: number, flame: T.ColorRepresentation, core2: T.ColorRepresentation, fuel: string, seed = 0) {
    const u = this.mesh.material.uniforms;
    if (power <= 2e-3) {
      this.mesh.visible = false;
      return;
    }
    this.mesh.visible = true;
    u.power.value = power;
    u.time.value = time % 4096;
    u.seed.value = seed;
    u.clean.value = fuel === "hydrolox" ? 1 : fuel === "methalox" || fuel === "rcs" ? 0.78 : fuel === "hypergolic" ? 0.42 : 0;
    u.thin.value = fuel === "hypergolic" ? 0.58 : fuel === "hydrolox" ? 0.78 : 1;
    u.flame.value.set(flame);
    u.core.value.set(core2);
    this.mesh.scale.set(radius, height, radius);
  }
}
