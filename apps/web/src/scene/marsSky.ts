/**
 * 火星天空：悬浮尘粒把天空染成黄褐色，太阳周围因前向散射偏蓝。
 * 以相机为中心的天球在地形之前绘制，覆盖星空与太阳；高度增加时自然收成地平线上的一圈薄雾。
 */
import * as T from 'three';

/** beta 为天空的消光系数 1/km；地形雾化用较小的 veil，从轨道上能看清地表 */
export const MARS_AIR = { scale: 11.1, beta: 0.034, veil: 0.018 };

/** 逆光与顺光两侧的霞色，地形的远景雾化与天空共用 */
export const MARS_HAZE = /* glsl */ `
vec3 marsHaze(float facing,float sunHeight){
  float day=smoothstep(-.12,.3,sunHeight);
  vec3 dust=mix(vec3(.2,.115,.075),vec3(.6,.375,.215),day);
  vec3 blue=mix(vec3(.2,.27,.36),vec3(.6,.62,.6),day);
  float halo=pow(max(facing,0.),24.);
  return (mix(dust,blue,halo*.8)*(1.+1.1*pow(max(facing,0.),6.)))*smoothstep(-.2,.12,sunHeight);
}`;

export class MarsSky {
  readonly mesh: T.Mesh<T.SphereGeometry, T.ShaderMaterial>;
  constructor(radius: number) {
    this.mesh = new T.Mesh(
      new T.SphereGeometry(1, 48, 32),
      new T.ShaderMaterial({
        uniforms: { up: { value: new T.Vector3(0, 1, 0) }, sun: { value: new T.Vector3(1, 0, 0) }, height: { value: 0 } },
        vertexShader: /* glsl */ `
          varying vec3 ray;
          void main(){
            ray=position;
            vec4 p=projectionMatrix*vec4(mat3(viewMatrix)*position,1.);
            gl_Position=vec4(p.xy,p.w*.5,p.w);
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 up,sun;
          uniform float height;
          varying vec3 ray;
          const float R=${(radius / 1000).toFixed(1)},H=${MARS_AIR.scale},BETA=${MARS_AIR.beta};
          const float C=sqrt(1.5707963*R/H);
          ${MARS_HAZE}
          float chapman(float mu){return C/((C-1.)*mu+1.);}
          void main(){
            vec3 d=normalize(ray);
            float mu=dot(d,up);
            float here=exp(-height/H);
            float path,low=0.;
            if(mu>=0.)path=here*chapman(mu);
            else{
              // 视线先下降到切点再上升，切点处的尘埃最浓。
              low=(R+height)*sqrt(max(0.,1.-mu*mu))-R;
              path=2.*C*exp(-max(low,0.)/H)-here*chapman(-mu);
            }
            float tau=BETA*H*max(path,0.);
            float alpha=1.-exp(-tau*1.9);
            vec3 at=mu<0.?normalize(up*(R+height)-d*(R+height)*mu):up;
            float facing=dot(d,sun);
            vec3 col=marsHaze(facing,mix(dot(at,sun),dot(up,sun),here));
            // 仰角越高尘埃越薄，颜色越深
            col*=mix(1.,.62,smoothstep(0.,.75,mu)*here);
            float gap=length(d-sun);
            float disk=1.-smoothstep(.0029,.0034,gap);
            col+=vec3(1.,.95,.88)*(disk*9.*exp(-tau*.55)/max(alpha,.05)+.5*exp(-gap*26.)*here)*step(0.,dot(up,sun)+.1);
            gl_FragColor=vec4(col*alpha,alpha);
          }`,
        side: T.BackSide,
        depthTest: false,
        depthWrite: false,
        blending: T.CustomBlending,
        blendSrc: T.OneFactor,
        blendDst: T.OneMinusSrcAlphaFactor,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -950;
    this.mesh.visible = false;
  }

  /** height 为相机离地高度 km */
  update(up: T.Vector3, sun: T.Vector3, height: number) {
    const u = this.mesh.material.uniforms;
    this.mesh.visible = true;
    u.up.value.copy(up);
    u.sun.value.copy(sun);
    u.height.value = Math.max(0, height);
  }
}
