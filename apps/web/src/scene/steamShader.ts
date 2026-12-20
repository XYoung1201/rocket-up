import { GRADE } from './steam';

export const steamShader = /* glsl */ `
uniform sampler3D plume;
uniform vec3 bounds;
const float grade=${GRADE};
struct Flow {
  float age;
  float hot;
  float size;
  float push;
  vec3 wind;
  float swirl;
  float spray;
};

float shape(vec3 q){
  vec3 coords=vec3(.5,0.,.5)+vec3(.5,1.,.5)*q/bounds;
  return textureLod(plume,coords,0.).r;
}

// 大涡由随时间变化的体素场给出。云团表面的细涡在随流坐标中倒推，
// 避免细节随包围盒整体拉伸，或在两个排气口镜像重复。
float steam(vec3 q, Flow f, float field) {
  if (field<.042) return 0.;
  float side=q.x<0.?-1.:1.;
  float x=abs(q.x);
  vec3 v=vec3(x-envelope.x+.228*f.size,q.y-.427*f.size,q.z);
  float swirl=(.47*f.swirl+.076*side)/(1.+.229*dot(v.xy,v.xy)/(f.size*f.size));
  float cs=cos(swirl),sn=sin(swirl);
  v.xy=mat2(cs,-sn,sn,cs)*v.xy;
  v.x*=side;
  float lengthScale=6.34+.78*f.size;
  vec3 st=v/lengthScale+vec3(.34*side,.51,-.234*side);
  // 两层 cellular 噪声雕出大团之间的沟壑，更细的 FBM 只打碎外缘。
  vec2 large=cells(st*.736+vec3(.04*side,-.053*f.age,.08));
  // 各层噪声都在 ±0.5 内。余下两层取到极值也不能改变结果时提前结束，输出与完整求值相同。
  float known=field+dot(large,vec2(.382,.884));
  if(known<-.401)return 0.;
  vec3 warp=vec3(large.g,-large.r,large.r-large.g)*.112;
  vec3 adv=st*1.87+warp+vec3(.043*side*f.age,-.11*f.age,.026*f.age);
  vec2 mid=cells(adv);
  known+=dot(mid,vec2(.178,.521));
  if(known<-.051)return 0.;
  if(known>.937)return .923+mid.r*.42+large.r*.35;
  vec2 fine=cells(adv*3.31+vec3(-.26,-f.age*.085,.021*f.age));
  float edge=known+dot(fine,vec2(.085,.245));
  float core=smoothstep(.432,.625,edge);
  float filaments=smoothstep(.254,.632,edge+fine.r*.28);
  return (.87+mid.r*.42+large.r*.35)*core+.053*filaments;
}

float steam(vec3 q, Flow f) {return steam(q,f,shape(q));}

// 导流板处的连续高温气流先穿过槽内的水，再从两端向外喷出。
// 温度比可见凝结物先到达槽口，火箭爬升后高温区迅速后退。
vec2 trench(vec3 p,Flow f){
  float x=abs(p.x);
  float rad=length(p.yz+vec2(5.18,0.));
  if (rad>8.1 || x>34. || f.hot<.003) return vec2(0.);
  vec3 uv=vec3(x-f.age*23.,p.y+4.7,p.z)*vec3(.026,.079,.065);
  uv.z+=sign(p.x)*.41;
  vec2 n=cells(uv);
  vec2 ripple=cells(uv*2.63+vec3(.48*f.age,0.,-.11*f.age));
  float a=n.g+.819*n.r+.51*ripple.g+.3*ripple.r;
  float r=rad/(2.77+x*.066+f.push*.64)-a*.77;
  float front=smoothstep(0.,.16,f.age-x*.013);
  float k=(1.-smoothstep(.37,1.23,r))*front;
  float burn=(1.-smoothstep(5.3,17.2+10.*f.push,x-a*12.));
  return vec2(k*(1.-smoothstep(14.,29.,x)), k*burn*max(0.,.82-r*.51+.53*a))*f.hot;
}


// 高压水束在平台内缘被热流打散，蒸汽先经喷管之间的空隙上卷，
// 助推器工作后才向台面外侧溢出。小尺度运动锚定在平台，不跟随箭体上升。
float sprayCloud(vec3 p,Flow f){
  if(f.spray<.001 || abs(p.y)>4.8)return 0.;
  float x=abs(p.x),z=abs(p.z);
  float port=opening*.82;
  float radial=length(p.xz);
  if(radial>opening+6.4)return 0.;
  float reach=clamp(f.age*1.92,0.,1.);
  float height=.28+.63*reach+.72*f.push;
  float up=clamp((p.y+.43)/height,0.,2.);
  float v=met*(1.+.56*f.push);
  vec3 uv=vec3(p.xz,p.y-2.94*v)*.126;
  uv.xy-=normalize(p.xz+vec2(.001))*(.13*f.age+.019*up);
  vec2 n=cells(uv);
  vec2 s=cells(uv*2.86+vec3(.1,.172,.152*v)+n.r*.228);
  vec2 m=cells(uv*6.71+vec3(0.,-.134*v,.359*v)+s.g*.198);
  float eddy=dot(n,vec2(.49,.88))+dot(s,vec2(.3,.48))+dot(m,vec2(.13,.27));
  float at=(z-port-up*(.365+.45*f.push))/(.94+.87*reach+.61*f.push);
  float side=length(vec3(at,p.y/height,x/(.89*opening+.96*up)));
  float rip=length(vec2((radial-port-up*.87)/(1.5+f.push),p.y/height));
  float roll=mix(side,min(side,rip),f.push*.85);
  float curtain=1.-smoothstep(.56,1.28,roll-eddy);
  float pulse=1.-smoothstep(.09,.639,f.age);
  return curtain*f.spray*(.245+.12*f.push+.21*pulse)*max(.05,1.+1.12*eddy);
}

// 喷流之后的烟层单独累积。透射率 T 留到全分辨率合成时再乘：front + T * back
// 与逐像素积分结果一致，低分辨率步进不会糊掉喷流边缘。
void padCloud(vec3 rd, float limit,float jetDepth,out vec4 front,out vec4 back) {
  front=back=vec4(0.);
  float age=max(0.,met-ignition);
  float release=smoothstep(0.,.39,met);
  float gain=smoothstep(.16,.76,age)*(1.-smoothstep(9.,41.,met));
  float pulse=.98+.044*sin(43.*met)+.028*cos(69.*met);
  Flow f;
  f.age=age;
  f.push=release;
  f.spray=smoothstep(.055,.26,age)*(1.-smoothstep(12.,68.,lift));
  f.size=max(5.2,envelope.y);
  f.hot=power*(1.-smoothstep(4.,74.,lift))*pulse;
  f.wind=vec3(1.43,0.,-.72)*max(0.,met-3.1);
  f.swirl=log(1.+age*.61)+.58*log(1.+max(0.,met)*.88);
  vec3 base=vec3(0.,grade,0.)+f.wind;
  vec2 hit=clipBox(padEye-base,rd,vec3(-bounds.x,0.,-bounds.z),bounds,limit);
  if(hit.y<=hit.x) return;
  // 步距与云表面厚度匹配。空域快速穿过，接近云团时自动加密积分。
  float fast=max(.075,(hit.y-hit.x)/63.);
  // 步距取可见细涡尺度的一半左右，起点抖动由低分辨率重建的四个邻域样本平均。
  float fine=min(fast,.114+f.size*.0086);
  float t=hit.x+(.5+.32*(jitter()-.5))*fine;
  float fire=power*pulse*(.48+.97*release)*(1.-smoothstep(39.,241.,lift));
  vec3 source=vec3(0.,max(-2.,lift-18.),0.);
  vec3 sky=mix(vec3(.009,.016,.033),vec3(.137,.166,.203),day);
  vec3 sun=mix(vec3(.019,.033,.057),vec3(.964,.873,.78),day);
  vec3 glow=mix(vec3(1.,.372,.063),vec3(.35,.64,1.12),clean);
  float scatter=1.+.62*pow(max(0.,dot(padSun,rd)),8.);
  float small=.14+f.size*.042, big=small*3.82;
  float visibility=1.;
  for(int i=0;i<156;i++) {
    if(t>=hit.y || visibility<.006) break;
    vec3 p=padEye+t*rd;
    vec3 q=p-base;
    float field=shape(q);
    float nearJet=1.-smoothstep(20.,36.,abs(p.x));
    float shell=max(smoothstep(.018,.26,field),nearJet*(1.-smoothstep(4.,8.,length(p.yz+vec2(5.,0.))))*step(.01,f.hot));
    float mist=0.;
    if(f.spray>.001 && abs(p.y)<5. && length(p.xz)<opening+6.5){
      shell=max(.914,shell);
      mist=sprayCloud(p,f);
    }
    float ds=mix(fast,fine,shell);
    ds=max(ds,(hit.y-t)/float(156-i)*smoothstep(75.,138.,float(i)));
    float rho=steam(q,f,field)*gain+mist;
    vec2 jet=trench(p,f);
    if(rho+jet.x>.002) {
      float top=smoothstep(-7.,f.size*.71,p.y);
      // 发动机暖光只照亮靠内的云壁，近端的反射与高空尾焰分开衰减。
      vec3 span=p-source;
      float d2=dot(span,span);
      float s1=steam(q+padSun*small,f)*gain;
      float s2=steam(q+padSun*big,f)*gain;
      float s3=shape(q+padSun*(2.62*big))*gain;
      float bulk=shape(q+padSun*(1.71*small))*gain;
      float occlusion=smoothstep(.29,.97,shape(q+vec3(0.,1.66*big,0.)));
      vec3 inward=span*min(.75,big*inversesqrt(max(.01,d2)));
      float block=steam(q-inward,f)*gain;
      float veil=smoothstep(.34,.73,shape(q-inward));
      float near=field*gain;
      float deep=smoothstep(.23,.82,s3);
      float incident=exp(-s1*2.83-s2*2.13-deep*2.16-smoothstep(.227,.689,bulk)*2.31);
      float slope=clamp(.48+(rho-s1)*.33+(near-bulk)*2.63,.16,1.12);
      float direct=incident*slope;
      vec3 c=sky*(.585+.51*top-.265*occlusion);
      c+=sun*((.68+.36*top)*direct*scatter+.113*sqrt(incident));
      float transmittance=.119+.881*exp(-2.57*block-1.47*veil);
      float face=clamp(.78+(rho-block)*.63,.23,1.27);
      float bounce=fire*transmittance*face/(1.+d2*.00265);
      vec3 toTrench=vec3(abs(p.x)-13.,p.y+4.,p.z);
      float reflected=f.hot*(.87+.63*release)/(1.+dot(toTrench,toTrench)*.027);
      float dust=(1.-smoothstep(.3,5.,q.y))*smoothstep(15.,32.,abs(p.x));
      c*=mix(vec3(1.),vec3(.83,.711,.55),dust);
      c+=glow*((3.01-1.33*day)*bounce+reflected*.97);
      if(mist>.001){
        float illumination=power*(.21+.88*f.push)+.44*(1.-smoothstep(.14,.49,age));
        float distance=length(p.xz)/opening;
        float shade=exp(-2.28*mist-.69*max(0.,distance-1.));
        vec3 lit=sky*.98+sun*(.167+.48*shade)+glow*illumination*(1.1+1.53*shade)/(1.+distance*distance*.76);
        c=mix(c,lit,mist/rho);
      }
      vec3 j=sky*.87+glow*(.155+jet.y*9.3)+vec3(3.1,2.16,.73)*jet.y*jet.y;
      c=mix(c,j,jet.x/max(.001,jet.x+rho));
      float tau=(rho*1.21+jet.x*.76)*ds;
      float alpha=1.-exp(-tau);
      vec4 layer=vec4(c,1.)*visibility*alpha;
      if(t>jetDepth)back+=layer;
      else front+=layer;
      visibility*=1.-alpha;
    }
    t+=ds;
  }
}
`;
