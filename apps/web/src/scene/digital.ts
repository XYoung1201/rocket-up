/**
 * 数字地球着色片段：仅依赖一张 4096×2048 灰度海陆掩膜（≈110 KB），不使用任何地表颜色贴图。
 * 陆地 = 等面积点阵（随视距自动三级 LOD），海岸线发光描边，经纬网，晨昏线，夜侧城市光点。
 * 地球主体与发射场地表球冠共用同一函数，保证近地与轨道视角风格一致、无缝衔接。
 */
export const DIGITAL_GLSL = /* glsl */ `
uniform sampler2D landMask;
float dHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec2 llToUv(vec2 ll){ return vec2((ll.x + 180.0) / 360.0, (ll.y + 90.0) / 180.0); }

// 等面积点阵：返回 x=点强度, y=格心海陆值, z=格元随机数
vec3 dotGrid(vec2 ll, float cell, float footprint){
  float row = floor((ll.y + 90.0) / cell);
  float latc = (row + 0.5) * cell - 90.0;
  float cl = max(cos(radians(latc)), 1e-3);
  float n = max(1.0, floor(360.0 * cl / cell));
  float cw = 360.0 / n;
  float col = floor((ll.x + 180.0) / cw);
  vec2 c = vec2((col + 0.5) * cw - 180.0, latc);
  vec2 d = ll - c;
  d.x = (d.x - 360.0 * floor(d.x / 360.0 + 0.5)) * cl;
  float r = length(d) / cell;
  float aa = clamp(footprint / cell, 0.004, 0.25);
  float land = textureLod(landMask, llToUv(c), 0.0).r;
  float dotv = 1.0 - smoothstep(0.27 - aa, 0.27 + aa, r);
  return vec3(dotv, land, dHash(vec2(row, col) + cell));
}

/**
 * ll: (经度, 纬度) 度；footprint: 每像素对应的纬度跨度（度）；ndl: 法线·太阳方向
 * 返回线性空间颜色（不含大气边缘）
 */
vec3 digitalSurface(vec2 ll, float footprint, float ndl){
  float L = smoothstep(-0.06, 0.28, ndl);
  float m = texture2D(landMask, llToUv(ll)).r;
  // 海洋：深蓝底色，日侧略亮
  vec3 col = mix(vec3(0.004, 0.010, 0.022), vec3(0.010, 0.032, 0.070), L);
  // 陆地底色（极淡）
  col = mix(col, mix(vec3(0.010, 0.020, 0.030), vec3(0.022, 0.060, 0.085), L), smoothstep(0.35, 0.65, m) * 0.9);
  // 三级点阵 LOD：目标每格约 7 像素
  float target = footprint * 7.0;
  float lv = clamp(log2(target / 0.01) / 2.0, 0.0, 3.0); // 0.01° / 0.04° / 0.16° / 0.64°
  float i0 = floor(lv); float fr = lv - i0;
  vec3 dotCol = vec3(0.0);
  for (int k = 0; k < 2; k++){
    float idx = min(i0 + float(k), 3.0);
    float w = k == 0 ? 1.0 - fr : fr;
    if (w < 0.01) continue;
    float cell = 0.01 * pow(4.0, idx);
    vec3 g = dotGrid(ll, cell, footprint);
    float isLand = smoothstep(0.45, 0.55, g.y);
    vec3 dayC = mix(vec3(0.05, 0.26, 0.38), vec3(0.16, 0.58, 0.74), L);
    vec3 nightC = vec3(0.05, 0.12, 0.20);
    vec3 c = mix(nightC, dayC, L) * isLand;
    // 夜侧城市光点
    float city = step(0.90, g.z) * isLand * (1.0 - smoothstep(-0.12, 0.02, ndl));
    c = mix(c, vec3(1.0, 0.62, 0.22) * 1.1, city);
    // 海洋上稀疏的暗点阵，增强“数字”质感
    c += vec3(0.010, 0.030, 0.060) * (1.0 - isLand) * (0.35 + 0.65 * L) * step(0.8, g.z);
    dotCol += c * g.x * w;
  }
  col += dotCol;
  // 海岸线发光
  float fw = max(fwidth(m), 1e-4);
  float coast = 1.0 - smoothstep(0.0, fw * 1.6 + 0.02, abs(m - 0.5));
  col += vec3(0.25, 0.85, 1.0) * coast * (0.25 + 0.55 * L);
  // 经纬网（15°）与赤道 / 回归线
  vec2 g15 = abs(fract(ll / 15.0 + 0.5) - 0.5) * 15.0;
  g15.x *= cos(radians(ll.y));
  float gl = 1.0 - smoothstep(0.0, footprint * 1.3, min(g15.x, g15.y));
  float eq = 1.0 - smoothstep(0.0, footprint * 1.6, abs(ll.y));
  float trop = 1.0 - smoothstep(0.0, footprint * 1.3, abs(abs(ll.y) - 23.44));
  col += vec3(0.20, 0.55, 0.85) * gl * 0.10 + vec3(0.35, 0.8, 1.0) * eq * 0.22 + vec3(1.0, 0.75, 0.35) * trop * 0.08;
  // 晨昏线
  col += vec3(1.0, 0.55, 0.18) * exp(-abs(ndl) / 0.004) * 0.16;
  return col;
}
`;
