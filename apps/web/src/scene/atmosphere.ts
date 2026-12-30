import { DIGITAL_GLSL } from './digital';
import { WEATHER_GLSL } from './weather';

/** 对每条视线解析求交 WGS‑84 椭球，不用低面数球壳近似地平线。 */
export const planetVertex = /* glsl */ `
varying vec3 ray;
void main(){
  vec3 local = (inverse(projectionMatrix) * vec4(position.xy,0.,1.)).xyz;
  ray = transpose(mat3(viewMatrix))*local;
  gl_Position = vec4(position.xy,1.,1.);
}`;

export const planetFragment = /* glsl */ `
${DIGITAL_GLSL}
uniform sampler2D dayMap, nightMap, cloudMap, noiseMap;
uniform vec3 sunDir, observer, up, east;
uniform float observerC, altitude, gmst, time, logDepthBufFC, sunSize;
uniform bool digital;
uniform sampler2D cloudBuffer;
uniform vec2 screenTexel;
varying vec3 ray;
const float R = 6378.137;
const float invFlat = 1.003364089821;
const float PI2 = 6.28318530718;
const vec3 ellipsoid = vec3(1.,invFlat,1.);
const vec3 deep = vec3(.00027,.00060,.00162);
${WEATHER_GLSL}

vec3 twilight(float sunHeight){
  return mix(vec3(.004,.009,.026),mix(vec3(1.1,.284,.067),vec3(.54,.772,1.04),
    smoothstep(-.065,.24,sunHeight)), smoothstep(-.19,.01,sunHeight));
}

// 路径在大气中的最低高度决定边缘色带厚度。陆地边缘和星空共用散射颜色。
vec3 limb(float h,float sunHeight){
  float day=smoothstep(-.24,.15,sunHeight);
  float sunset=1.-smoothstep(-.05,.23,sunHeight);
  vec3 low = mix(vec3(.4,.57,.57),vec3(1.75,.31,.047),sunset);
  vec3 high = mix(vec3(.025,.206,.76),vec3(.135,.053,.23),sunset);
  return (low*exp(-h/5.2)+high*exp(-h/14.0)) * day +
    vec3(.002,.016,.027)*exp(-h/8.)+
    vec3(.0006,.006,.003)*exp(-abs(h-78.)*.14)*(1.-day);
}

float vapor(vec2 st) {
  vec3 f=texture2D(noiseMap,st).rgb;
  float cloud=f.g*.71+f.r*.29;
  vec3 detail=texture2D(noiseMap,st*vec2(3.85,4.5)+vec2(-time*.00005,.09)).rgb;
  return cloud + .20*(detail.g-.5)+.095*(detail.b-.5);
}

vec3 sky(vec3 d, float h, float mu, float sunHeight, float airHeight, float horizonSun) {
  float daylight=smoothstep(-.185,.14,sunHeight);
  float sd=clamp(dot(d,sunDir),0.,1.);
  float dip=sqrt(max(0.,1.-pow(R/(R+max(0.,h)),2.)));
  float hor=max(mu+dip,0.);
  float optical=1.-exp(-max(0.,hor)*3.8);
  float fade=exp(-max(h,0.)*.069);
  float facing=pow(sd,7.);
  float dusk=1.-smoothstep(.01,.25,abs(sunHeight));
  vec3 zenith=mix(vec3(.0018,.0048,.016),vec3(.042,.188,.51),daylight);
  vec3 haze = mix(vec3(.006,.012,.035),vec3(.49,.717,.92),daylight);
  haze=mix(haze,twilight(sunHeight),dusk*(.52+.48*facing));
  vec3 air=mix(haze,zenith,pow(optical,.67));
  air+=vec3(.85,.54,.32)*dusk*pow(sd,3.)*exp(-hor*4.5);
  air+=vec3(.23,.22,.18)*daylight*facing;
  // 两个尺度的高云。投影到当地水平面，环视相机时不会随屏幕平移。
  if(weather && h<14. && mu>.008) {
    vec2 plane=vec2(dot(d,east),dot(d,cross(east,up)))/max(mu,.015);
    vec2 st=plane*vec2(.092,.132)+vec2(time*.00036,.278);
    st+=.117*texture2D(noiseMap,st*.83).gb;
    float v=vapor(st);
    float lighting=clamp(.48+3.8*(v-vapor(st+vec2(.006,.008))),0.,1.);
    float density=smoothstep(.546,.739,v)*smoothstep(.031,.229,mu)*(1.-smoothstep(3.1,12.,h));
    vec3 cloud=mix(vec3(.24,.32,.45),vec3(1.28,1.32,1.37),lighting);
    cloud=mix(vec3(.005,.013,.031),cloud,daylight);
    cloud+=vec3(.95,.31,.069)*dusk*(.19+facing);
    air=mix(air,cloud,density*.45);
  }
  air=overcast(air,daylight);
  float band=exp(-hor/(.029+.19*fade));
  vec3 skyCol=deep + mix(air*max(fade,band),limb(airHeight,horizonSun),
        smoothstep(3.,36.,h)) + air*fade*smoothstep(3.,36.,h);
  float glow=pow(sd,25.)*.11+pow(sd,510.)*.54+pow(sd,6500.)*2.8;
  vec3 sunlight=mix(vec3(1.,.372,.11),vec3(1.,.922,.79),smoothstep(-.12,.2,sunHeight)+
    (1.-smoothstep(-.12,.2,sunHeight))*smoothstep(3.,58.,h));
  float disk=1.-smoothstep(.00435,.00494,length(d-sunDir)/sunSize);
  skyCol+=sunlight*(glow*(.086+.91*fade)+disk*12.)*pow(1.-storm.w,3.);
  return skyCol;
}

vec2 geographic(vec3 n) {
  float lon = atan(-n.z,n.x)-gmst;
  float lat = asin(clamp(n.y,-1.,1.));
  return vec2(fract(lon/PI2+.5), .5+2.*lat/PI2);
}

// 经度在 ±180° 回绕，直接对 fract 的结果求导会错误地取到最模糊的一层 mip。
vec2 wrapU(vec2 v){
  return vec2(v.x-floor(v.x+.5),v.y);
}
vec4 atlas(sampler2D mapTex,vec2 uv){
  return textureGrad(mapTex,uv,wrapU(dFdx(uv)),wrapU(dFdy(uv)));
}

vec3 surface(vec3 n,vec3 d,float dist,float sunHeight) {
  vec2 uv=geographic(n);
  float ndl=dot(n,sunDir);
  float facing=clamp(-dot(n,d),0.,1.);
  float day=smoothstep(-.073,.102,ndl);
  float fres=pow(1.-facing,5.);
  float land=smoothstep(.19,.68,atlas(landMask,uv).r);
  vec3 albedo=atlas(dayMap,uv).rgb;
  vec3 lights=atlas(nightMap,uv).rgb;
  // 大气视差、低层云投影。贴图只承载全球天气尺度，近景叠加高频结构。
  vec3 e=normalize(vec3(n.z,0.,-n.x)+vec3(1.e-8,0.,0.));
  vec3 north=cross(n,e);
  vec2 stepUV=vec2(1./max(.12,length(n.xz)),2.)/(R*PI2);
  vec2 drift=vec2(-time*2.6e-7,0.);
  vec2 cUV=uv+drift-stepUV*vec2(dot(d,e),dot(d,north))*min(dist,5.7/max(.035,facing));
  vec2 shade=uv+drift+stepUV*vec2(dot(sunDir,e),dot(sunDir,north))*6./max(.105,ndl);
  float cc=atlas(cloudMap,cUV).r;
  float cs=atlas(cloudMap,shade).r;
  vec2 repeatRate=vec2(343.,171.);
  vec3 detail=textureGrad(noiseMap,cUV*repeatRate,wrapU(dFdx(cUV))*repeatRate,wrapU(dFdy(cUV))*repeatRate).rgb-.5;
  float closeup=1.-smoothstep(250.,3500.,dist);
  float rain=clamp(cc + closeup*(detail.r*.48+detail.g*.3+detail.b*.23),0.,1.);
  float cloud=smoothstep(.076,.88,rain) * smoothstep(3.,12.,altitude);
  float shadow=smoothstep(.1,.8,cs) * smoothstep(3.,12.,altitude);
  vec3 water=mix(vec3(.0023,.015,.045),vec3(.008,.05,.118),clamp(albedo.b*3.,0.,1.));
  water+=albedo*vec3(.28,.35,.37);
  vec3 terrain=mix(water,albedo*vec3(.81,.94,.83),land);
  terrain*=1.+closeup*(detail.g*.25+detail.b*.16);
  vec3 sun=normalize(sunDir-d);
  float spec=max(0.,dot(n,sun));
  vec3 glint=vec3(1.,.784,.56)*(pow(spec,480.)*.72+pow(spec,62.)*.082)*(1.-land)*max(0.,ndl);
  vec3 reflected=(terrain+glint)*(1.-.55*shadow);
  vec3 clouds=mix(vec3(.31,.405,.52),vec3(1.11,1.13,1.15),smoothstep(.16,.96,rain+cc*.13));
  reflected=mix(reflected,clouds,cloud*.95);
  float L=.13+.87*pow(max(0.,ndl),.66);
  vec3 night = vec3(.0013,.0024,.0066) + terrain*.042 +
    vec3(1.,.59,.243) * max(0.,lights.r-.006) * (1.6+closeup*1.2);
  night=mix(night,vec3(.007,.013,.028),cloud*.7);
  vec3 twilightTint=mix(vec3(1.36,.72,.45),vec3(1.,1.,1.),smoothstep(-.04,.17,ndl));
  vec3 col=mix(night,reflected*L*twilightTint,day);
  float path=pow(1.-facing,2.3);
  vec3 air=vec3(.023,.096,.257)*path*day;
  col+=air+vec3(.008,.025,.058)*L*day;
  // 向地平线逐渐增加光学厚度，近地视角的远方被薄霾遮挡。
  // 远观整颗行星时，晨昏线外缘的红色按高度减淡
  vec3 edge=limb(0.,ndl);
  edge=mix(edge,vec3(dot(edge,vec3(.3,.5,.2)))*vec3(1.12,.95,.88),.72*smoothstep(600.,5000.,altitude));
  col=mix(col,edge,fres*.84);
  float fog=(1.-exp(-dist*.025))*(1.-smoothstep(0.,24.,altitude));
  float glow=smoothstep(-.185,.14,sunHeight);
  return mix(col*(1.-.5*storm.w),overcast(mix(vec3(.006,.012,.035),vec3(.489,.715,.92),glow),glow),fog);
}

void main(){
  vec3 d=normalize(ray);
  vec3 dr=d*ellipsoid;
  float aa=dot(dr,dr);
  float b=dot(dr,observer);
  float delta=b*b-aa*observerC;
  float sunHeight=dot(up,sunDir);
  float mu=dot(d,up);
  float distanceToSurface=1.e7;
  if(b<0. && delta>=0. && observerC>0.) {
    // 代数有理化避免地表附近两大数相减损失精度。
    float t=observerC/(-b+sqrt(delta));
    distanceToSurface=t;
    vec3 n=normalize((observer+dr*t)*ellipsoid);
    vec3 color=vec3(0.);
    if(digital){
      vec2 ll=geographic(n)*vec2(360.,180.)-vec2(180.,90.);
      float ndl=dot(n,sunDir);
      float fres=pow(1.-clamp(-dot(n,d),0.,1.),5.);
      color=digitalSurface(ll,max(fwidth(ll.y),1.e-6),ndl)+
        vec3(.055,.21,.58)*fres*smoothstep(-.073,.102,ndl);
    }else{
      color=surface(n,d,t,sunHeight);
    }
    gl_FragColor=vec4(color,1.);
    float depth=-(mat3(viewMatrix)*d).z*t;
    gl_FragDepth=log2(1.+max(depth,0.))*logDepthBufFC*.5;
  } else {
    vec3 nearest=observer-dr*min(0.,b/aa);
    float h=max(0.,length(nearest)-R);
    float horizonSun=dot(normalize(nearest),sunDir);
    vec3 col=sky(d,altitude,mu,sunHeight,h,horizonSun);
    float alpha=smoothstep(-.18,.02,sunHeight)*(1.-smoothstep(12.,58.,altitude));
    gl_FragColor=vec4(col,max(alpha,smoothstep(.024,.24,col.b)));
    gl_FragDepth=1.;
  }
  if(weather&&!digital&&altitude<45.){
    vec4 cover=texture2D(cloudBuffer,gl_FragCoord.xy*screenTexel);
    gl_FragColor=gl_FragColor*(1.-cover.a)+cover;
  }
}`;

/** 与地球使用相同的视线。全屏四边形自带正交相机，因此单独传入场景相机的矩阵。 */
export const cumulusVertex = /* glsl */ `
uniform mat4 invProjection;
uniform mat3 cameraTurn;
varying vec3 ray;
void main(){
  ray=cameraTurn*(invProjection*vec4(position.xy,0.,1.)).xyz;
  gl_Position=vec4(position.xy,0.,1.);
}`;

/** 积云边缘本身是柔和的，且遮挡只取决于解析椭球，可以脱离场景深度在低分辨率中积分。 */
export const cumulusFragment = /* glsl */ `
uniform vec3 sunDir,observer,up;
uniform float observerC,altitude,gmst,time;
varying vec3 ray;
const float R = 6378.137;
const vec3 ellipsoid = vec3(1.,1.003364089821,1.);
${WEATHER_GLSL}
void main(){
  vec3 d=normalize(ray);
  vec3 dr=d*ellipsoid;
  float b=dot(dr,observer);
  float delta=b*b-dot(dr,dr)*observerC;
  float mu=dot(d,up);
  float surfaceDistance=1.e7;
  if(b<0. && delta>=0. && observerC>0.)surfaceDistance=observerC/(-b+sqrt(delta));
  vec2 span=layerSegment(mu,altitude,surfaceDistance);
  gl_FragColor=span.y>span.x?cloudLayer(d,mu,dot(up,sunDir),span):vec4(0.);
}`;
