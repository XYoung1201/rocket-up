import { Vector2, type Texture } from 'three';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

/**
 * 以线性辐射亮度合成，最后一次写屏时才转为 ACES / sRGB。
 * 场景缓冲的 A 是喷流透射率，不能传给浏览器当作网页透明度。
 * 无烟的高空视角会跳过体积合成，同样需要这个收尾步骤。
 */
export class CameraOutput extends OutputPass {
  private step = new Vector2(1, 1);
  constructor() {
    super();
    this.material.uniforms.pixel = { value: this.step };
    this.material.uniforms.glowMap = { value: null };
    this.material.uniforms.glowing = { value: false };
    this.material.fragmentShader = /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse,glowMap;
      uniform bool glowing;
      uniform vec2 pixel;
      varying vec2 vUv;
      #include <tonemapping_pars_fragment>
      #include <colorspace_pars_fragment>

      float luma(vec3 x){
        float y=dot(x,vec3(.213,.715,.072));
        return y/(.441+y);
      }
      // MSAA 之后只再处理细杆、缆线、剪切层等局部高反差的亚像素边沿。
      vec3 resolve(vec3 color,vec3 bloom){
        vec2 dx=vec2(pixel.x,0.),dy=vec2(0.,pixel.y);
        vec3 n=texture2D(tDiffuse,vUv+dy).rgb,s=texture2D(tDiffuse,vUv-dy).rgb;
        vec3 e=texture2D(tDiffuse,vUv+dx).rgb,w=texture2D(tDiffuse,vUv-dx).rgb;
        n+=bloom;s+=bloom;e+=bloom;w+=bloom;
        vec4 y=vec4(luma(n),luma(s),luma(e),luma(w));
        float center=luma(color);
        float low=min(center,min(min(y.x,y.y),min(y.z,y.w)));
        float high=max(center,max(max(y.x,y.y),max(y.z,y.w)));
        float contrast=high-low;
        float blend=smoothstep(.089,.33,contrast);
        float thin=abs(dot(y,vec4(.25))-center)/max(.02,contrast);
        // 朝亮度变化较小的方向取样，避免扩散高亮像素。
        vec2 weight=1./(.21+abs(y.xz-y.yw));
        vec3 smoothColor=.5*((n+s)*weight.x+(e+w)*weight.y)/(weight.x+weight.y);
        return mix(color,smoothColor,blend*(.101+.256*thin));
      }
      void main(){
        // 泛光是低频信号，直接读取一次。边缘亮度仍按叠加泛光后的结果判断。
        // 泛光强度同时写在 alpha 中，与加法混合的 SRC_ALPHA 因子等价。
        vec4 halo=glowing?texture2D(glowMap,vUv):vec4(0.);
        vec3 bloom=halo.rgb*halo.a;
        vec3 c=resolve(texture2D(tDiffuse,vUv).rgb+bloom,bloom);
        vec2 p=2.*vUv-1.;
        c*=1.-.036*dot(p,p);
        c=ACESFilmicToneMapping(c);
        #ifdef SRGB_TRANSFER
          c=sRGBTransferOETF(vec4(c,1.)).rgb;
        #endif
        float dither=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;
        gl_FragColor=vec4(c+dither/255.,1.);
      }
    `;
  }

  set glow(texture: Texture | null) {
    this.material.uniforms.glowMap.value = texture;
    this.material.uniforms.glowing.value = !!texture;
  }

  override setSize(w: number, h: number) {
    this.step.set(1 / Math.max(1, w), 1 / Math.max(1, h));
  }
}
