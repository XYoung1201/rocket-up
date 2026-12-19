import type { VehicleGeometry } from '@rocket-up/core';

/** 根据实际箭体段长、直径和助推器构型绘制正投影视图。 */
export function elevation(g: VehicleGeometry) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const { fairing, stages, boosters } = g;
  const H = stages.reduce((height, s) => height + s.length, 0) + fairing.length;
  const unit = 160 / H;
  const width = Math.max(66, (stages[0].diameter + 2 * (boosters?.diameter ?? 0)) * unit + 24);
  svg.setAttribute('viewBox', [-width / 2, -6, width, 172].join(' '));
  svg.setAttribute('aria-hidden', 'true');
  const stroke = (d: string, style = '') => {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    p.setAttribute('class', style);
    svg.append(p);
  };
  for (let i = 0; i <= 16; i++) {
    let x = width * 0.47,
      l = i % 4 === 0 ? 8 : 3;
    stroke('M' + -x + ' ' + i * 10 + 'h' + l + 'M' + x + ' ' + i * 10 + 'h-' + l, 'ruler');
  }
  const panel = (x: number, y: number, r: number, l: number, n: number, solid: boolean, side = false) => {
    const pad = Math.min(l * 0.22, (solid ? 1.43 : 2.03) * unit);
    const end = y + l - pad;
    stroke(`M${x - r} ${y}h${r * 2}V${end}h${-r * 2}Z`, 'skin');
    for (const f of [0.085, 0.15, 0.83, 0.91]) {
      stroke(`M${x - r} ${y + (l - pad) * f}h${r * 2}`, f === 0.15 ? 'gold' : 'rib');
    }
    if (side) stroke(`M${x - r} ${y}q0 ${-r} ${r} ${-r * 2.65}q${r} ${r * 1.65} ${r} ${r * 2.65}Z`, 'skin');
    else stroke(`M${x + r * 0.61} ${y + (l - pad) * 0.15}v${(l - pad) * 0.68}`, 'rib');
    const count = Math.min(3, n);
    const radius = (r * 0.74) / count;
    for (let i = 0; i < count; i++) {
      const o = x + ((2 * i - count + 1) * r) / count;
      stroke(`M${o - radius * 0.48} ${end}l${-radius * 0.52} ${pad}h${radius * 2}l${-radius * 0.52} ${-pad}Z`, 'bell');
    }
  };
  let y = 0;
  const f = fairing.length * unit,
    r = fairing.diameter * 0.5 * unit,
    neck = stages[stages.length - 1].diameter * 0.5 * unit;
  stroke(
    `M0 0 Q${-r} ${f * 0.24} ${-r} ${f * 0.46}V${f * 0.88}L${-neck} ${f}H${neck}L${r} ${f * 0.88}V${f * 0.46}Q${r} ${f * 0.24} 0 0Z`,
    'skin',
  );
  stroke(`M${-r} ${f * 0.49}h${2 * r}M${-r} ${f * 0.84}h${2 * r}`, 'gold');
  y += f;
  for (let i = stages.length - 1; i >= 0; i--) {
    const s = stages[i];
    panel(0, y, s.diameter * 0.5 * unit, s.length * unit, i === 0 ? s.engines : 0, s.solid);
    if (i > 0)
      stroke(
        `M${-0.5 * s.diameter * unit} ${y + s.length * unit}v${-Math.min(s.length * 0.22, s.solid ? 1.43 : 2.03) * unit}h${s.diameter * unit}V${y + s.length * unit}Z`,
        'joint',
      );
    y += s.length * unit;
  }
  const b = boosters;
  if (b)
    for (const side of [-1, 1])
      panel(
        side * (stages[0].diameter + b.diameter + 0.31) * 0.5 * unit,
        160 - b.length * unit,
        b.diameter * 0.5 * unit,
        b.length * unit,
        b.engines,
        b.solid,
        true,
      );
  return svg;
}
