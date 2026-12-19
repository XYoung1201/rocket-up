/** 以当前经度为中央经线的等距圆柱投影。保持像素比例，画面内最多显示一周。 */
export const rad = (x: number) => (x * Math.PI) / 180;
export const deg = (x: number) => (x * 180) / Math.PI;
export const wrap = (x: number) => ((((x + 180) % 360) + 360) % 360) - 180;

export function groundProjection(width: number, height: number, lat: number, lon: number) {
  const span = Math.max(width, 2 * height);
  const scale = span / 360;
  // 高纬度跟踪限制在两极之间，不能在地图上下出现空白。
  const eq = Math.min(90 * scale, Math.max(height - 90 * scale, height / 2 + lat * scale));
  const x = (l: number) => width / 2 + wrap(l - lon) * scale;
  const y = (p: number) => eq - p * scale;
  return { span, scale, x, y };
}

/** 求球面小圆上的点，包含环绕极点、跨日界线的足迹。 */
export function footprint(lat: number, lon: number, angle: number) {
  const sl = Math.sin(rad(lat)),
    cl = Math.cos(rad(lat));
  const ca = Math.cos(angle),
    sa = Math.sin(angle);
  const points: [number, number][] = [];
  for (let i = 0; i <= 96; i++) {
    const az = (i * Math.PI) / 48;
    const a = Math.asin(Math.min(1, Math.max(-1, sl * ca + cl * sa * Math.cos(az))));
    const b = Math.atan2(Math.sin(az) * sa * cl, ca - sl * Math.sin(a));
    points.push([deg(a), wrap(lon + deg(b))]);
  }
  return points;
}
