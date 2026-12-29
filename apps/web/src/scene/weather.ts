import { Vector4 } from 'three';

/** 阴雨状态，天空、地面、植被与云层共用：x 云量，y 降雨，z 闪电亮度，w 云底以下的昏暗程度。 */
export const storm = { value: new Vector4() };
export const STORM_GLSL = /* glsl */ `
uniform vec4 storm;
vec3 overcast(vec3 air,float day){
  vec3 grey=mix(vec3(.006,.009,.016),mix(vec3(.47,.52,.58),vec3(.17,.2,.24),storm.w*storm.w),day);
  return mix(air,grey+storm.z*vec3(.3,.37,.52),max(storm.w*.94,storm.z*.4));
}`;

/** 对流层局部碎积云。采样点先转回地固系，随上升、俯仰和地球自转产生正确视差。 */
export const WEATHER_GLSL = /* glsl */ `
precision highp sampler3D;
uniform sampler3D clouds3D;
uniform bool weather;
${STORM_GLSL}

// 直接与内外两层球面相交。相机穿越积云时，水平视线也有有限的积分区间。
vec2 layerSegment(float mu,float h,float limit){
  float b=(R+h)*mu;
  vec2 level=vec2(1.72,3.37);
  vec2 disc=b*b+(level-h)*(2.*R+level+h);
  if(disc.y<=0.)return vec2(0.);
  vec2 root=sqrt(max(vec2(0.),disc));
  float start=max(0.,-b-root.y);
  float end=min(min(limit,66.),-b+root.y);
  if(disc.x>0.){
    if(h<level.x)start=max(start,-b+root.x);
    else if(-b+root.x>=end)end=min(end,-b-root.x);
  }
  return vec2(start,end);
}

float cloudProfile(vec3 p,float h,float width){
  // 以每步覆盖的体素数选 mip 层，低仰角远云和近距离云缘不会共用同一频带。
  float area=max(.01,width*6.34);
  vec2 f=textureLod(clouds3D,p,max(0.,log2(area))).rg;
  float field=f.r*.674+f.g*.326+storm.x*.2;
  float base=smoothstep(1.735,2.088,h);
  float cap=1.-smoothstep(2.114,3.31,h);
  float shape=base*cap;
  if(field+.192*shape<.498)return 0.;
  vec3 st=p*2.876+vec3(.142,-.255,.17)+vec3(f.x,.58-f.y,f.y-f.x)*.203;
  vec2 lobes=textureLod(clouds3D,st,max(0.,log2(area)+1.36)).rg-.5;
  float erosion=dot(lobes,vec2(0.159,0.164));
  float close=1.-smoothstep(.138,0.91,width);
  if(close>.01){
    vec2 fray=textureLod(clouds3D,st*2.86+vec3(lobes.y,lobes.x,lobes.y-lobes.x)*.163,max(0.,log2(area)+2.71)).rg-.5;
    erosion+=close*dot(fray,vec2(0.129,0.114));
  }
  float v=field+.148*shape+erosion;
  return shape*smoothstep(0.66,0.765,v);
}
float cloudProfile(vec3 p,float h){return cloudProfile(p,h,.284);}
mat3 fixedFrame(){
  float cosine=cos(gmst),sine=sin(gmst);
  return mat3(cosine,0.,sine, 0.,1.,0., -sine,0.,cosine);
}
const float scale=0.062;
vec3 fieldOrigin(mat3 rotation){
  return rotation*observer*scale+vec3(0.278,-.351,.418)+vec3(.00043,.00004,-.00026)*time;
}
float cloudShadow(vec3 d,float range,float mu,float sunHeight){
  if(sunHeight<.045)return 1.;
  mat3 rotation=fixedFrame();
  float h=altitude+mu*range;
  vec3 x=fieldOrigin(rotation)+rotation*d*scale*range;
  vec3 stepSun=rotation*sunDir*(scale/sunHeight);
  float amount=cloudProfile(x+stepSun*(2.09-h),2.09)+
    cloudProfile(x+stepSun*(2.41-h),2.41)*.81+cloudProfile(x+stepSun*(2.72-h),2.72)*.47;
  return 1.-.43*smoothstep(.045,.19,sunHeight)*(1.-exp(-amount*1.15));
}
vec4 cloudLayer(vec3 d,float mu,float sunHeight,vec2 span) {
  float day=smoothstep(-.15,.104,sunHeight);
  float twilight=1.-smoothstep(.0,.34,abs(sunHeight));
  float forward=pow(clamp(dot(d,sunDir),0.,1.),8.);
  mat3 rotation=fixedFrame();
  vec3 o=fieldOrigin(rotation);
  vec3 v=rotation*d*scale;
  vec3 s=rotation*sunDir*scale;
  vec3 sky=mix(vec3(.005,.012,.032),vec3(.156,.245,.344),day);
  vec3 direct=mix(vec3(.018,.029,.059),mix(vec3(1.09,1.08,1.04),vec3(1.54,.48,.16),twilight),day);
  vec3 haze=mix(vec3(.006,.013,.034),vec3(.483,.633,.842),day);
  // 掠射时分配更多样本给近处的薄雾。连续改变间距，避免步数跳变导致闪烁。
  float curved=1.-smoothstep(.032,.22,abs(mu));
  float edge=span.x;
  vec3 seed=fract(gl_FragCoord.xyx*.1031);
  seed+=dot(seed,seed.yzx+33.33);
  float grain=fract((seed.x+seed.y)*seed.z)-.5;
  float jitter=mix(.5+grain,fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715)))),0.11);
  vec4 sum=vec4(0.);
  const int taps=34;
  for(int k=0;k<taps;k++){
    if(sum.a>.99)break;
    float u=(float(k)+1.)/float(taps);
    float nextEdge=mix(span.x,span.y,mix(u,u*u,.89*curved));
    float t=mix(edge,nextEdge,.5+(fract(jitter+float(k)*.381966)-.5)*0.36);
    float stepLength=nextEdge-edge;
    edge=nextEdge;
    float h=altitude+t*mu+t*t*(1.-mu*mu)/((R+altitude)*2.);
    vec3 p=o+v*t;
    float amount=cloudProfile(p,h,stepLength);
    if(amount>.01) {
      float shade=cloudProfile(p+s*.343,h+sunHeight*.343,max(.16,stepLength));
      float deepShade=cloudProfile(p+s*.839,h+sunHeight*.839,max(.38,stepLength));
      float light=clamp(.692+.49*(amount-shade)+.48*clamp(h-2.,0.,1.),.173,1.051)*exp(-1.91*shade-2.12*deepShade);
      float scatter=mix(0.566,1.18,smoothstep(1.732,2.761,h));
      vec3 tint=sky*(1.-0.734+.94*0.734*scatter)+direct*(light+.147*scatter)*(1.+.63*forward);
      tint*=1.-.72*storm.w*(.55+.45*amount);
      tint+=storm.z*vec3(.5,.62,.95)*(.3+scatter);
      tint=mix(tint,overcast(haze,day),(1.-exp(-t*.022))*.75);
      float alpha=1.-exp(-amount*stepLength*4.08*smoothstep(.011,.136,abs(mu)+.12*smoothstep(1.,1.79,altitude))*(1.-smoothstep(27.,66.,t)));
      sum+=vec4(tint,1.)*(1.-sum.a)*alpha;
    }
  }
  return sum*(1.-smoothstep(18.,45.,altitude));
}`;
