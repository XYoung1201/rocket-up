/** 对流层局部碎积云。采样点先转回地固系，随上升、俯仰和地球自转产生正确视差。 */
export const WEATHER_GLSL = /* glsl */ `
precision highp sampler3D;
uniform sampler3D clouds3D;
uniform bool weather;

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

float cloudProfile(vec3 p,float h){
  vec2 f=textureLod(clouds3D,p,0.).rg;
  float field=f.r*.81+f.g*.19;
  float base=smoothstep(1.74,2.12,h);
  float cap=1.-smoothstep(2.13,3.36,h);
  float shape=base*cap;
  if(field+.18*shape<.508)return 0.;
  vec2 detail=textureLod(clouds3D,p*3.75+vec3(.045,-.3,.21),0.).rg-.5;
  vec2 wisps=textureLod(clouds3D,p*13.1+detail.x*.186,0.).rg-.5;
  float erosion=dot(detail,vec2(.223,.152))+dot(wisps,vec2(.094,.066));
  return shape*smoothstep(.595,.766,field+.142*shape+erosion);
}
mat3 fixedFrame(){
  float cosine=cos(gmst),sine=sin(gmst);
  return mat3(cosine,0.,sine, 0.,1.,0., -sine,0.,cosine);
}
const float scale=.047;
vec3 fieldOrigin(mat3 rotation){
  return rotation*observer*scale+vec3(.278,-.351,.418)+vec3(.00043,.00004,-.00026)*time;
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
  float grain=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.00584))))-.5;
  float jitter=grain*(.09+.55*curved);
  vec4 sum=vec4(0.);
  for(int k=0;k<16;k++){
    if(sum.a>.99)break;
    float u=(float(k)+1.)/16.;
    float nextEdge=mix(span.x,span.y,mix(u,u*u,.89*curved));
    float t=mix(edge,nextEdge,.5+jitter);
    float stepLength=nextEdge-edge;
    edge=nextEdge;
    float h=altitude+t*mu+t*t*(1.-mu*mu)/((R+altitude)*2.);
    vec3 p=o+v*t;
    float amount=cloudProfile(p,h);
    if(amount>.01) {
      float shade=cloudProfile(p+s*.43,h+sunHeight*.43);
      float light=clamp(.6+.52*(amount-shade)+.27*clamp(h-2.,0.,1.),.18,1.)*exp(-1.82*shade);
      vec3 tint=sky+direct*light*(1.+.42*forward);
      tint=mix(tint,haze,(1.-exp(-t*.027))*.68);
      float alpha=1.-exp(-amount*stepLength*3.5*(1.-smoothstep(27.,66.,t)));
      sum+=vec4(tint,1.)*(1.-sum.a)*alpha;
    }
    t+=stepLength;
  }
  return sum*(1.-smoothstep(18.,45.,altitude));
}`;
