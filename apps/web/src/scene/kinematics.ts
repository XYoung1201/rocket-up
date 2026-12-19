/** 无渲染依赖的装配几何。尺寸为米，角度为弧度。 */
export function engineLayout(n: number, radius: number, vacuum: boolean, solid: boolean) {
  const centers: [number, number][] = [];
  if (n <= 1) {
    centers.push([0, 0]);
    return { centers, exit: radius * (solid ? 0.58 : vacuum ? 0.725 : 0.54) };
  }
  // 9 机采用八外一中。半径同时受相邻喷管间距和舱裙内壁限制。
  const outer = n === 9 ? 8 : n;
  const separation = Math.min(Math.sin(Math.PI / outer), n === 9 ? 0.5 : 1);
  const ring = (radius * 0.945) / (1 + separation);
  for (let k = 0; k < outer; k++) {
    const a = (2 * k * Math.PI) / outer + (outer === 4 ? Math.PI / 4 : 0);
    centers.push([ring * Math.cos(a), ring * Math.sin(a)]);
  }
  if (outer < n) centers.push([0, 0]);
  return { centers, exit: ring * separation * 0.94 };
}

export const ease = (v: number, a = 0, b = 1) => {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 三折翼的铰链中心线，在绕 Y 跟日之前求解。每块板由相邻铰点刚性连接。 */
export function arrayJoints(length: number, deploy: number, side: number) {
  const span = length / 3;
  const open = ease(deploy, 0.08, 1);
  const yoke = ease(deploy, 0, 0.42);
  const folded = Math.acos(Math.min(0.15, 0.065 / span));
  const angle = folded * (1 - open);
  const y = side * (0.093 + 0.507 * yoke);
  const z = -0.5 * span * Math.sin(angle);
  const points: [number, number][] = [[y, z]];
  for (let k = 0; k < 3; k++) {
    const [a, b] = points[k];
    points.push([a + side * span * Math.cos(angle), b + (k === 1 ? -1 : 1) * span * Math.sin(angle)]);
  }
  return { points, angle };
}

/** 单芯级台面较窄，中央需要为锁紧臂留位。几何喷头与粒子源共用这组横坐标。 */
export function waterOutlets(opening: number, boosters: boolean) {
  return boosters ? [-2, -1, 0, 1, 2].map((j) => j * opening * 0.297) : [-1.27, -0.83, 0.83, 1.27];
}
