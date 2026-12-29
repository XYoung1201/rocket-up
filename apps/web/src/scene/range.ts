/** 工位之外的场区。高程和植被为程序化近景，外缘淡出到全球地表。 */
import * as T from 'three';
import { Hardware, TAU, finish, radial } from './hardware';
import { noiseMap } from './noise';
import { rand, canvasTex } from './util';
import type { PadPalette } from './gantry';
import { forest, type SkyLight } from './vegetation';
import { siding, buildingSign } from './surfaces';
import { WEATHER_GLSL } from './weather';
import { hangars } from './apronLight';

const groundShader = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform sampler2D noiseMap;
uniform float day,fade;
uniform vec2 coast;
varying vec3 vLocal,vEye;
uniform vec3 up,sunDir,observer;
uniform bool digital;
uniform sampler2D cloudBuffer;
uniform vec2 screenTexel;
uniform float altitude,time,gmst;
const float R=6378.137;
${WEATHER_GLSL}
void main(){
  #include <logdepthbuf_fragment>
  vec2 p=vLocal.xz;
  float range=length(p);
  float horizon=length(vEye);
  vec4 coarse=texture2D(noiseMap,p*.00032);
  vec4 f=texture2D(noiseMap,p*.0015);
  vec3 speck=texture2D(noiseMap,p*.005).rgb;
  float shore=dot(p,coast)+(coarse.g-.5)*957.+(f.r-.5)*119.+speck.b*14.;
  float water=smoothstep(930.,953.,shore);
  vec2 blocks=(p+coarse.gb*16.)/vec2(217.,126.);
  vec2 grid=abs(fract(blocks)-.5);
  vec3 meadow=mix(vec3(.065,.081,.038),vec3(.194,.201,.088),smoothstep(.31,.78,f.r));
  vec3 shrubs=mix(vec3(.018,.045,.029),vec3(.095,.147,.055),clamp(coarse.g+f.b+speck.b-.82,0.,1.));
  vec3 ground=mix(meadow,shrubs,smoothstep(.34,.69,coarse.r)+.06*speck.r);
  ground*=.62+speck.g*.7+coarse.a*.14;
  vec3 parcel=textureLod(noiseMap,(floor(blocks)+.5)*.029,0.).rgb;
  float clearings=smoothstep(.435,.62,coarse.b+.33*(parcel.r-.5))*smoothstep(229.,443.,range);
  vec3 plantation=mix(vec3(.039,.088,.021),vec3(.256,.17,.059),smoothstep(.32,.73,parcel.b));
  ground=mix(ground,plantation*(.69+speck.g*.57),clearings*.72);
  float paths=smoothstep(.484,.498,max(grid.x,grid.y))*(1.-smoothstep(960.,4000.,horizon));
  ground=mix(ground,vec3(.236,.197,.117),paths*(.18+.6*clearings));
  ground=mix(ground,vec3(.34,.29,.198),smoothstep(895.,930.,shore));
  vec3 sea=mix(vec3(.014,.243,.234),vec3(.006,.066,.119),smoothstep(900.,1670.,shore));
  sea+=.051*coarse.g+(.64+.21*speck.b)*(1.-smoothstep(940.,968.,shore));
  ground=mix(ground,sea,water);
  vec2 bend=smoothstep(vec2(390.),vec2(1190.),abs(p.yx))*sin(p.yx*.0036)*117.;
  float road=min(abs(p.x-21.-bend.x),abs(p.y+57.+bend.y));
  float pavement=(1.-smoothstep(802.,887.,shore))*(1.-smoothstep(1580.,2960.,range));
  ground=mix(ground,vec3(.132,.141,.149),(1.-smoothstep(5.5,6.2,road))*pavement);
  float shape=1.-smoothstep(.12,.42,abs(road-4.76));
  ground+=shape*vec3(.47,.45,.36)*(1.-smoothstep(200.,1010.,horizon))*pavement;
  vec3 d=transpose(mat3(viewMatrix))*normalize(vEye);
  float mu=dot(up,d),sunHeight=dot(up,sunDir);
  vec3 normal=normalize(cross(dFdx(vEye),dFdy(vEye)));
  float slope=dot(normal,mat3(viewMatrix)*sunDir)-sunHeight;
  ground*=clamp(1.+slope*1.24*(1.-water),.66,1.28);
  if(weather&&!digital&&altitude>.18){
    float shadow=cloudShadow(d,horizon*.001,mu,sunHeight);
    ground*=mix(1.,shadow,smoothstep(.18,1.5,altitude));
  }
  ground*=(.025+.97*day)*(1.-.52*storm.w)*(1.-.24*storm.y*(1.-water));
  ground+=ground*storm.z*vec3(2.2,2.6,3.4);
  vec3 air=mix(vec3(.004,.008,.02),vec3(.462,.693,.894),day);
  air=overcast(air,day);
  float fog=1.-exp(-horizon*(1.+3.4*storm.y)*mix(.000259,.000069,smoothstep(.1,4.,altitude)));
  vec3 col=mix(ground,air,fog);
  // 云底高于全部地形，从云上俯视时与地球视线的积分区间相同，直接复用低分辨率云层。
  if(weather&&!digital&&altitude>1.71&&altitude<45.){
    vec4 cover=texture2D(cloudBuffer,gl_FragCoord.xy*screenTexel);
    col=col*(1.-cover.a)+cover.rgb;
  }
  gl_FragColor=vec4(col,fade*(1.-smoothstep(8500.,19600.,range)));
}`;

export function landscape(site: string, sky: Record<string, T.IUniform>) {
  const N = 168,
    size = N + 1;
  const coast =
    site === 'wenchang'
      ? new T.Vector2(0.83, 0.54)
      : site === 'kourou'
        ? new T.Vector2(0.61, -0.79)
        : site === 'canaveral'
          ? new T.Vector2(0.98, 0.16)
          : new T.Vector2();
  const pos: number[] = [],
    indices: number[] = [];
  const axis = (i: number) => {
    const t = (i - N * 0.5) / (N * 0.5);
    return Math.sign(t) * 119 * (Math.exp(Math.abs(t) * 5.18) - 1);
  };
  for (let i = 0; i < size; i++)
    for (let j = 0; j < size; j++) {
      const x = axis(j),
        z = axis(i);
      const radius = Math.hypot(x, z);
      const ridge = Math.sin(x * 0.00218 + Math.sin(z * 0.00037) * 8) * Math.sin(z * 0.0016 + Math.cos(x * 0.003) * 0.34);
      const hills =
        (0.56 + ridge * 0.34 + Math.sin(z * 0.004 + x * 0.013) * 0.092) *
        Math.min(1, Math.max(0, (radius - 1490) / 4400)) *
        (site === 'xichang' ? 1130 : 354);
      // 海岸坡面跨多个网格渐变，避免侧视时沿网格边缘出现台阶。
      const slope = coast.lengthSq() ? 1 - T.MathUtils.smoothstep(coast.x * x + coast.y * z, -270, 785) : 1;
      const height = -8.47 - radius ** 2 / 12756274 + slope * hills;
      pos.push(x, height, z);
      if (i < N && j < N) {
        const a = i * size + j;
        indices.push(a, a + size, a + 1, a + 1, a + size, a + size + 1);
      }
    }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setIndex(indices);
  const mat = new T.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    uniforms: {
      noiseMap: { value: noiseMap },
      day: { value: 1 },
      fade: { value: 1 },
      coast: { value: coast },
      clouds3D: sky.clouds3D,
      observer: sky.observer,
      sunDir: sky.sunDir,
      up: sky.up,
      weather: sky.weather,
      storm: sky.storm,
      altitude: sky.altitude,
      time: sky.time,
      gmst: sky.gmst,
      digital: sky.digital,
      cloudBuffer: sky.cloudBuffer,
      screenTexel: sky.screenTexel,
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vLocal,vEye;
      void main(){
        vLocal=position;
        vec4 eye=modelViewMatrix*vec4(position,1.);
        vEye=eye.xyz*1000.;
        gl_Position=projectionMatrix*eye;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: groundShader,
  });
  const ground = new T.Mesh(geo, mat);
  ground.renderOrder = -2;
  return ground;
}

function apronSurface() {
  const rng = rand(602);
  const map = canvasTex(1536, 1536, (c, w, h) => {
    c.fillStyle = '#888988';
    c.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 48)
      for (let x = 0; x < w; x += 48) {
        const shade = Math.round(122 + rng() * 26);
        c.fillStyle = 'rgb(' + [shade, shade + 1, shade + 1] + ')';
        c.fillRect(x + 1, y + 1, 47, 47);
        c.strokeStyle = 'rgba(50,44,37,.37)';
        c.strokeRect(x + 0.5, y + 0.5, 48, 48);
      }
    for (let i = 0; i < 125000; i++) {
      c.fillStyle = rng() > 0.5 ? 'rgba(245,245,234,.16)' : 'rgba(43,46,48,.19)';
      c.fillRect(rng() * w, rng() * h, rng() * 2 + 1, rng() * 2 + 1);
    }
    c.translate(w / 2, h / 2);
    c.fillStyle = '#454849';
    for (const j of [-1, 1]) {
      c.fillRect(155 * j - 48, -w / 2, 96, w);
      c.fillRect(-w / 2, 443 * j - 49, w, 98);
    }
    for (const j of [-1, 1]) {
      c.fillStyle = '#d2c49c';
      for (const i of [-1, 1]) {
        c.fillRect(155 * j + 42 * i, -w / 2, 2.9, w);
        c.fillRect(-w / 2, 443 * j + 43 * i, w, 3.4);
      }
      for (let x = -w / 2; x < w / 2; x += 48) {
        c.fillRect(155 * j, x, 2.5, 27);
        c.fillRect(x, 443 * j, 28, 2.5);
      }
    }
    c.strokeStyle = '#e0ab50';
    c.lineWidth = 4;
    c.strokeRect(-273, -182, 546, 364);
    c.setLineDash([14, 12]);
    c.lineWidth = 3;
    c.beginPath();
    c.arc(0, 0, 352, 0, TAU);
    c.stroke();
    const stain = c.createRadialGradient(0, 0, 4, 0, 0, 216);
    stain.addColorStop(0, 'rgba(11,9,6,.84)');
    stain.addColorStop(1, 'rgba(46,31,17,0)');
    c.fillStyle = stain;
    c.scale(1.81, 0.72);
    c.fillRect(-216, -216, 432, 432);
  });
  map.anisotropy = 8;
  return finish(0xffffff, 0.95, 0.018, { map });
}

function lightningMast(m: PadPalette, height: number) {
  const hw = new Hardware();
  const n = 14;
  const loc = (i: number, h: number) => radial((TAU * i) / 3, 2.24 - (1.87 * h) / n, (height * h) / n);
  for (let j = 0; j < n; j++) {
    const surface = j >= 12 ? m.red : j >= 9 ? m.white : m.steel;
    for (let k = 0; k < 3; k++) {
      hw.rod(surface, loc(k, j), loc(k, j + 1), 0.156 - j * 0.005);
      hw.rod(surface, loc(k, j), loc(k + 1, j), 0.074, 6);
      hw.rod(surface, loc(k, j), loc(k + 1, j + 1), 0.062, 5);
      hw.rod(surface, loc(k, j + 1), loc(k + 1, j), 0.062, 5);
    }
    if (j % 4 === 3) hw.cyl(m.alloy, [0, (height * j) / n, 0], 2.51 - (1.87 * j) / n, 0.17, 8);
  }
  hw.cyl(m.white, [0, height + 3.26, 0], 0.33, 6.65, 12, 0.15);
  hw.cyl(m.red, [0, height + 6.41, 0], 0.18, 1.2, 12);
  hw.cyl(m.beacon, [0, height + 7.18, 0], 0.29, 0.42, 12);
  hw.cyl(m.concrete, [0, 1, 0], 3.4, 2, 12, 2.92);
  return hw.build('避雷塔', false);
}

const MASTS = [
  [-80, -57],
  [41, -86],
  [92, 20],
  [-52, 88],
];
/** 避雷塔尖位置，雷暴时闪电可能落在这里 */
export const mastTips = (H: number) => MASTS.map(([x, z]) => new T.Vector3(x, H * 1.235 - 1.1, z));

export function rangeFacilities(m: PadPalette, H: number, site: string, sky: SkyLight, coast: T.Vector2, waterZ: number) {
  const group = new T.Group();
  const hw = new Hardware();
  const cladding = siding();
  const sign = buildingSign();
  const apron = new T.Mesh(new T.PlaneGeometry(192, 192), apronSurface());
  apron.rotation.x = -Math.PI / 2;
  apron.position.y = -8.34;
  apron.name = '场坪';
  apron.receiveShadow = true;
  group.add(apron);
  const mast = lightningMast(m, H * 1.235);
  for (const [x, z] of MASTS) {
    const tower = mast.clone();
    tower.position.set(x, -8.43, z);
    group.add(tower);
    for (const d of [-1, 1]) hw.rod(m.steel, [x, H * 1.13 - 8, z], [x + d * 13, -8.12, z + 21], 0.031, 5);
  }

  // 支腿、低温球罐、环形操作台和输送管
  for (let i = 0; i < 4; i++) {
    const x = 24 + 21 * i,
      z = -127 + i * 3;
    const r = 7.4;
    hw.add(new T.SphereGeometry(r, 28, 16), m.white, [x, 2, z]);
    hw.ring(m.ivory, [x, 2, z], r + 0.12, 0.13);
    hw.ring(m.alloy, [x, -2.4, z], r * 0.84, 0.161);
    hw.cyl(m.ivory, [x, 9.54, z], 1.41, 0.67);
    hw.ring(m.gold, [x, 10.32, z], 1.23, 0.073);
    hw.ring(m.steel, [x, 2.05, z], r + 0.52, 0.23, 48, 6);
    hw.ring(m.gold, [x, 3.12, z], r + 0.61, 0.055, 48, 6);
    for (let j = 0; j < 24; j++) {
      const a = (j * TAU) / 24;
      hw.cyl(m.gold, [x + Math.cos(a) * (r + 0.61), 2.58, z + Math.sin(a) * (r + 0.61)], 0.047, 1.1, 5);
    }
    for (let j = 0; j < 8; j++) {
      const a = (j * TAU) / 8;
      const dx = x + Math.cos(a) * r * 0.782,
        dz = z + Math.sin(a) * r * 0.782;
      hw.cyl(m.steel, [dx, -5.29, dz], 0.225, 6.37, 9);
    }
    hw.pipe(
      m.ivory,
      [
        [x, -4.3, z],
        [x, -6.5, z],
        [x, -6.69, z + 9],
        [x, -7.45, -48],
        [17, -7.52, -34],
      ],
      0.36,
    );
  }
  // 水塔
  const x = 47,
    z = -47;
  for (let i = 0; i < 8; i++) {
    const a = (TAU * i) / 8,
      b = (TAU * (i + 1)) / 8;
    const dx = x + 3.26 * Math.cos(a),
      dz = z + 3.26 * Math.sin(a);
    hw.cyl(m.white, [dx, 4, dz], 0.29, 24.8, 10);
    for (let j = 0; j < 3; j++)
      hw.rod(m.steel, [dx, j * 8 - 8, dz], [x + 3.26 * Math.cos(b), j * 8, z + 3.26 * Math.sin(b)], 0.121, 6);
  }
  hw.cyl(m.blue, [x, 4, z], 0.89, 24.8, 16);
  hw.cyl(m.ivory, [x, 16.6, z], 3.46, 3.1, 36, 6.21);
  hw.cyl(m.white, [x, 21, z], 6.2, 6, 36);
  hw.cyl(m.blue, [x, 23.15, z], 6.23, 0.84, 36);
  hw.cyl(m.alloy, [x, 24.32, z], 6.35, 0.67, 36, 1.36);
  hw.ring(m.gold, [x, 18.15, z], 6.43, 0.105);
  hw.ring(m.steel, [x, 18.04, z], 6.52, 0.31);
  hw.ring(m.gold, [x, 19.19, z], 6.73, 0.062);
  for (let j = 0; j < 28; j++) {
    const a = (j * TAU) / 28;
    hw.cyl(m.gold, [x + Math.cos(a) * 6.73, 18.68, z + Math.sin(a) * 6.73], 0.052, 1.12, 5);
  }
  for (const d of [-1, 1]) {
    hw.cyl(m.steel, [x + d * 0.34, 8.26, z + 4.25], 0.072, 32.84, 6);
    hw.cyl(m.steel, [x + d * 0.34, 21.68, z + 6.55], 0.061, 7.46, 6);
  }
  for (let k = 0; k < 82; k++) {
    const y = -7.9 + k * 0.397,
      zz = z + (y > 17.24 ? 6.55 : 4.25);
    hw.rod(m.alloy, [x - 0.34, y, zz], [x + 0.34, y, zz], 0.054, 6);
  }
  hw.cyl(m.beacon, [x, 24.83, z], 0.237, 0.35);
  hw.pipe(
    m.blue,
    [
      [x, -6.53, z],
      [x, -7.49, z + 2],
      [x, -7.49, z + 8],
      [x, -7.49, -22],
      [x, -7.49, -18],
      [x - 2, -7.41, -16],
      [x - 12, -7.41, -16],
      [28, -7.41, -16],
      [26, -7.41, -14],
      [26, -7.41, -waterZ],
    ],
    0.41,
    16,
  );
  hw.rod(m.blue, [26, -7.41, -waterZ], [26, -7.41, waterZ], 0.38, 16);
  for (const d of [-1, 1]) {
    const p = d * waterZ;
    hw.rod(m.blue, [26, -7.41, p], [22, -7.41, p], 0.315);
    hw.pipe(
      m.blue,
      [
        [22, -7.41, p],
        [21, -7.62, p],
        [21, -9.51, p],
        [16, -9.51, p],
        [16, -7.62, p],
        [14.3, -7.47, p],
      ],
      0.29,
      14,
    );
    for (const a of [14.3, 22, 26]) {
      hw.box(m.concrete, [a, -7.99, p], [1.26, 0.67, 1.37]);
      hw.rod(m.steel, [a - 0.13, -7.41, p], [a + 0.13, -7.41, p], 0.44, 12);
    }
  }

  // 总装厂房及矮层设备间
  for (const [xx, zz, w, d, h] of hangars) {
    const y = h * 0.5 - 8.34;
    hw.box(cladding, [xx, y, zz], [w, h, d]);
    hw.box(m.steel, [xx, y + h * 0.5 - 0.46, zz], [w + 0.8, 1.04, d + 0.8]);
    hw.box(m.blue, [xx, y + h * 0.32, zz], [w + 0.19, h * 0.108, d + 0.3]);
    hw.box(m.dark, [xx, y - h * 0.13, zz + d / 2], [w * 0.45, h * 0.74, 0.53]);
    if (h > 30) hw.add(new T.PlaneGeometry(18, 6), sign, [xx + 0.367 * w, y + h * 0.116, zz + d * 0.5 + 0.43]);
    for (const side of [-1, 1]) {
      for (let j = 0; j < (h > 30 ? 5 : 2); j++) {
        const dx = xx + side * w * 0.362;
        const dy = y + h * (0.164 - j * 0.113);
        hw.box(m.glass, [dx, dy, zz + d * 0.5 + 0.189], [0.174 * w, 0.041 * h, 0.24]);
        for (let k = -2; k <= 2; k++) {
          hw.box(m.ivory, [dx + k * w * 0.03, dy, zz + d * 0.5 + 0.344], [0.159, 0.042 * h, 0.091]);
          if ((j + k) % 3 === 0)
            hw.box(m.lamp, [dx + (k + 0.5) * w * 0.03, dy, zz + d * 0.5 + 0.342], [0.023 * w, 0.034 * h, 0.04]);
        }
      }
      for (const k of [0.247, 0.476]) hw.box(m.ivory, [xx + side * k * w, y, zz + d * 0.5 + 0.19], [0.011 * w, h, 0.32]);
      for (const k of [-0.32, 0, 0.32])
        hw.box(m.glass, [xx + side * (w * 0.5 + 0.057), y - 0.14 * h, zz + k * d], [0.2, 0.16 * h, 0.189 * d]);
    }
    for (let j = 1; j < 10; j++) {
      hw.box(m.ivory, [xx, y - h * 0.5 + h * 0.072 * j, zz + d / 2 + 0.34], [w * 0.43, h * 0.065, 0.21]);
      hw.box(m.white, [xx + (j / 10 - 0.5) * w, y + h * 0.32, zz + d / 2 + 0.3], [0.42, h * 0.122, 0.19]);
    }
    for (const side of [-1, 1]) hw.box(m.white, [xx + side * w * 0.25, y + h * 0.5 + 0.62, zz], [w * 0.165, 1.44, d * 0.16]);
  }
  for (let i = -4; i <= 4; i++)
    for (const d of [-1, 1]) {
      hw.cyl(m.steel, [i * 19, -5.82, d * 61], 0.106, 5.03, 8);
      hw.box(m.lamp, [i * 19, -3.26, d * 61], [0.51, 0.173, 0.434]);
    }
  group.add(hw.build('场区地面设备', false));
  group.add(forest(site, sky, coast));
  return group;
}
