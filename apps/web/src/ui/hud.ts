/**
 * 底部遥测面板：按任务阶段切换标签组（上升段：飞行 / 推进 / 制导；在轨：轨道 / 姿态 / 执行机构 / 电源测控），
 * 同一时刻只显示一个标签页，不堆叠。数值原位刷新，不重建 DOM。
 */
import type { Telemetry, SatSnap } from '@rocket-up/core';
import { lvlhMatrix, qToMat, qFromMat, qToEuler321, transpose, mulMM, RAD, ATT_MODE_NAMES } from '@rocket-up/core';
import { store } from '../net';
import { h, kvGrid, bar, f, fmtDur } from './dom';
import { recoveryPhase } from './status';
import { shipPhase } from './ship';

type Tab = { id: string; label: string; el: HTMLElement; update: (tm: Telemetry) => void };

export class TelemetryCard {
  private tabsEl = document.getElementById('tmTabs')!;
  private body = document.getElementById('tmBody')!;
  private groupKey = '';
  private tabs: Tab[] = [];
  private cur = '';
  private remembered: Record<string, string> = {};

  update(tm: Telemetry) {
    const key = (tm.sat ? 'orbit' : 'ascent') + (tm.capsule ? 'C' : tm.lunar ? 'L' : '') + (tm.recovery?.active ? '+' : '');
    if (key !== this.groupKey) this.buildGroup(key);
    this.tabs.find((t) => t.id === this.cur)?.update(tm);
  }

  private buildGroup(key: string) {
    this.groupKey = key;
    this.tabs =
      key.startsWith('orbitC')
        ? [tabCapsule()]
        : key.startsWith('orbitL')
          ? [tabLunar(), tabAttitude(), tabPower()]
          : key.startsWith('orbit') ? [tabOrbit(), tabAttitude(), tabActuators(), tabPower()] : [tabFlight(), tabProp(), tabGuidance()];
    if (key.endsWith('+')) this.tabs.push(tabCore());
    const keep = this.tabs.some((t) => t.id === this.cur) ? this.cur : undefined;
    this.tabsEl.innerHTML = '';
    for (const t of this.tabs) {
      const b = h('button', { text: t.label, 'data-t': t.id });
      b.addEventListener('click', () => this.show(t.id));
      this.tabsEl.append(b);
    }
    this.show(keep ?? this.remembered[key] ?? this.tabs[0].id);
  }

  show(id: string) {
    this.cur = id;
    this.remembered[this.groupKey] = id;
    this.tabsEl.querySelectorAll<HTMLElement>('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.t === id);
      b.setAttribute('aria-pressed', String(b.dataset.t === id));
    });
    const t = this.tabs.find((x) => x.id === id)!;
    this.body.replaceChildren(t.el);
    if (store.tm) t.update(store.tm);
  }
}

/* ---------------- 上升段 ---------------- */
function tabFlight(): Tab {
  const kv = kvGrid([
    { k: 'alt', label: '高度', unit: 'km' },
    { k: 'vi', label: '惯性速度', unit: 'm/s' },
    { k: 'vv', label: '垂直速度', unit: 'm/s' },
    { k: 'mach', label: '马赫数' },
    { k: 'q', label: '动压', unit: 'kPa' },
    { k: 'g', label: '轴向过载', unit: 'g' },
    { k: 'dr', label: '航程', unit: 'km' },
    { k: 'mass', label: '全箭质量', unit: 't' },
    { k: 'pitch', label: '俯仰角', unit: '°' },
    { k: 'aoa', label: '攻角', unit: '°' },
    { k: 'pa', label: '环境压力', unit: 'kPa' },
    { k: 'peak', label: '峰值动压', unit: 'kPa' },
  ]);
  const thr = bar('hot');
  const el = h('div', {}, kv.el, h('div', { class: 'sub', text: '推力 / 节流' }), thr.el);
  return {
    id: 'flight',
    label: '飞行',
    el,
    update(tm) {
      const R = tm.rocket;
      if (!R) return;
      kv.set('alt', f(R.alt / 1000, 2));
      kv.set('vi', f(R.vInertial, 0));
      kv.set('vv', f(R.vVert, 0));
      kv.set('mach', f(R.mach, 2));
      kv.set('q', f(R.dynQ / 1000, 1), R.dynQ > 0.92 * (store.config?.launcher.maxQ ?? 1e9) ? 'warn' : '');
      kv.set('g', f(R.accelG, 2), R.accelG > 0.95 * (store.config?.launcher.maxG ?? 9) ? 'warn' : '');
      kv.set('dr', f(R.downrange, 1));
      kv.set('mass', f(R.mass / 1000, 2));
      kv.set('pitch', f(R.pitch, 1));
      kv.set('aoa', f(R.aoa, 2), R.aoa > 4 && R.dynQ > 5000 ? 'bad' : '');
      kv.set('pa', f(R.ambientP / 1000, 2));
      kv.set('peak', f(store.peakDynQ / 1000, 1));
      thr.set(R.engineOn ? R.throttle : 0, R.engineOn ? `${f(R.throttle * 100, 0)} %` : '关机', `${f(R.thrust / 1000, 0)} kN`);
    },
  };
}

function tabProp(): Tab {
  const el = h('div');
  let bars: ReturnType<typeof bar>[] = [];
  let bBar: ReturnType<typeof bar> | null = null;
  let builtFor = '';
  const pills = h('div', { class: 'pills' });
  return {
    id: 'prop',
    label: '推进',
    el,
    update(tm) {
      const R = tm.rocket,
        L = store.config?.launcher;
      if (!R || !L) return;
      const sig = L.id + L.stages.length;
      if (sig !== builtFor) {
        builtFor = sig;
        el.innerHTML = '';
        bars = [];
        el.append(h('div', { class: 'sub', text: '推进剂余量' }));
        if (L.boosters) {
          bBar = bar('hot');
          el.append(h('div', { style: 'font-size:11.5px;color:var(--muted)', text: `助推器 ×${L.boosters.count}` }), bBar.el);
        } else bBar = null;
        L.stages.forEach((s) => {
          const b = bar();
          bars.push(b);
          el.append(h('div', { style: 'font-size:11.5px;color:var(--muted)', text: s.name }), b.el);
        });
        el.append(h('div', { class: 'sub', text: '分离状态' }), pills);
      }
      if (bBar)
        bBar.set(
          R.boosterPropCap ? R.boosterProp / R.boosterPropCap : 0,
          R.boosters ? `${f(R.boosterProp / 1000, 1)} t` : '已分离',
          R.boostersBurning ? '工作中' : '',
        );
      bars.forEach((b, i) => {
        const p = R.prop[i] ?? 0,
          cap = R.propCap[i] || 1;
        const on = R.stage === i && R.engineOn;
        b.set(
          p / cap,
          i < R.stage ? '已分离' : `${f(p / 1000, 1)} t`,
          on ? '点火' : i === R.stage ? '待机' : '',
          on ? 'hot' : '',
        );
      });
      const st = [
        ['助推器', L.boosters ? (R.boosters ? 'on' : '') : 'n'],
        ['整流罩', R.fairing ? 'on' : ''],
        ...L.stages.map((s, i) => [s.name, i >= R.stage ? 'on' : '']),
        ['载荷', R.payload ? 'on' : 'hot'],
      ].filter((x) => x[1] !== 'n');
      const html = st
        .map(([n, c]) => `<span class="pill ${c}">${n}${c === 'on' ? '' : c === 'hot' ? ' 已释放' : ' 已分离'}</span>`)
        .join('');
      if (pills.innerHTML !== html) pills.innerHTML = html;
    },
  };
}

function tabGuidance(): Tab {
  const kv = kvGrid([
    { k: 'mode', label: '制导模式', wide: true },
    { k: 'tgo', label: '剩余时间 tgo', unit: 's' },
    { k: 'conv', label: '收敛' },
    { k: 'A', label: '俯仰系数 A' },
    { k: 'B', label: '俯仰系数 B', unit: '1/s' },
    { k: 'rErr', label: '入轨高度偏差', unit: 'km' },
    { k: 'vrErr', label: '径向速度偏差', unit: 'm/s' },
    { k: 'yaw', label: '偏航修正', unit: '°' },
    { k: 'az', label: '发射方位', unit: '°' },
  ]);
  const plan = h('div', { class: 'note' });
  return {
    id: 'guid',
    label: '制导',
    el: h('div', {}, kv.el, plan),
    update(tm) {
      const G = tm.rocket?.guidance;
      if (!G) return;
      kv.set('mode', G.mode);
      kv.set('tgo', f(G.tgo, 1));
      kv.set('conv', G.converged ? '是' : '否', G.converged ? 'good' : 'warn');
      kv.set('A', f(G.A, 4));
      kv.set('B', f(G.B, 5));
      kv.set('rErr', f(G.rErr / 1000, 2));
      kv.set('vrErr', f(G.vrErr, 1));
      kv.set('yaw', f(G.yaw, 3));
      kv.set('az', store.plan ? f(store.plan.azimuthDeg, 2) : '—');
      const p = store.plan;
      const html = p
        ? `预规划：程序转弯 <b>${f(p.kickDeg, 2)}°</b>，预计 T+${f(p.insertionT, 0)} s 入轨，末级余量 <b>${f(p.propMargin, 0)} kg</b>`
        : '等待弹道规划…';
      if (plan.innerHTML !== html) plan.innerHTML = html;
    },
  };
}

/** 芯一级回收：阶段、离地高度、落点距离、推进剂与活动部件状态。 */
/* ---------------- 梦舟返回舱与揽月 ---------------- */
function tabCapsule(): Tab {
  const kv = kvGrid([
    { k: 'phase', label: '返回阶段' },
    { k: 'alt', label: '离地高度', unit: 'km' },
    { k: 'v', label: '相对速度', unit: 'm/s' },
    { k: 'vd', label: '下降速度', unit: 'm/s' },
    { k: 'g', label: '过载', unit: 'g' },
    { k: 'pg', label: '最大过载', unit: 'g' },
    { k: 'q', label: '驻点热流', unit: 'kW/m²' },
    { k: 'pq', label: '峰值热流', unit: 'kW/m²' },
    { k: 'bank', label: '侧倾角', unit: '°' },
    { k: 'miss', label: '距目标点', unit: 'km' },
    { k: 'll', label: '星下点', wide: true },
  ]);
  const drogue = bar(),
    main = bar();
  return {
    id: 'capsule',
    label: '返回舱',
    el: h('div', {}, kv.el, h('div', { class: 'sub', text: '降落伞' }), drogue.el, main.el),
    update(tm) {
      const C = tm.capsule;
      if (!C) return;
      kv.set('phase', shipPhase(tm) ?? '', C.sinceLanding ? 'good' : '');
      kv.set('alt', f(C.alt / 1000, 2));
      kv.set('v', f(C.speed, 1));
      kv.set('vd', f(C.vDown, 1));
      kv.set('g', f(C.decel, 2), C.decel > 6 ? 'bad' : '');
      kv.set('pg', f(C.peakG, 2));
      kv.set('q', f(C.heat, 0));
      kv.set('pq', f(C.peakHeat, 0));
      kv.set('bank', f(C.bank, 0));
      kv.set('miss', C.missKm === null ? '—' : f(C.missKm, 1));
      kv.set('ll', `${f(Math.abs(C.lat), 3)}°${C.lat >= 0 ? 'N' : 'S'}  ${f(Math.abs(C.lon), 3)}°${C.lon >= 0 ? 'E' : 'W'}`);
      drogue.set(C.drogue, '引导伞', f(C.drogue * 100, 0) + '%');
      main.set(C.main, '主伞', f(C.main * 100, 0) + '%');
    },
  };
}

function tabLunar(): Tab {
  const kv = kvGrid([
    { k: 'phase', label: '飞行阶段' },
    { k: 'alt', label: '离地高度', unit: 'km' },
    { k: 'vv', label: '垂直速度', unit: 'm/s' },
    { k: 'vh', label: '水平速度', unit: 'm/s' },
    { k: 'hp', label: '近心点', unit: 'km' },
    { k: 'ha', label: '远心点', unit: 'km' },
    { k: 'a', label: '推力加速度', unit: 'm/s²' },
    { k: 'dv', label: '已用 Δv', unit: 'm/s' },
    { k: 'sun', label: '太阳高度角', unit: '°' },
    { k: 'll', label: '星下点', wide: true },
  ]);
  const thr = bar('hot');
  return {
    id: 'lunar',
    label: '着陆器',
    el: h('div', {}, kv.el, h('div', { class: 'sub', text: '主发动机' }), thr.el),
    update(tm) {
      const L = tm.lunar;
      if (!L) return;
      const bound = L.ha > 0 && L.ha < 1e8 && L.phase !== 'LANDED';
      kv.set('phase', shipPhase(tm) ?? '', L.phase === 'LANDED' ? 'good' : '');
      kv.set('alt', f(L.alt / 1000, 3));
      kv.set('vv', f(L.vVert, 2));
      kv.set('vh', f(L.vHoriz, 2));
      kv.set('hp', bound ? f(L.hp / 1000, 1) : '—');
      kv.set('ha', bound ? f(L.ha / 1000, 1) : '—');
      kv.set('a', f(L.accel, 2));
      kv.set('dv', f(L.dvUsed, 0));
      kv.set('sun', f(L.sunEl, 1));
      kv.set('ll', `${f(Math.abs(L.lat), 3)}°${L.lat >= 0 ? 'N' : 'S'}  ${f(Math.abs(L.lon), 3)}°${L.lon >= 0 ? 'E' : 'W'}`);
      thr.set(L.throttle, `推力 ${f(L.throttle * 100, 0)}%`, `${L.body === 'moon' ? '登月舱' : '着陆舱'}推进剂 ${f(L.prop, 0)} kg`);
    },
  };
}

function tabCore(): Tab {
  const kv = kvGrid([
    { k: 'phase', label: '回收阶段' },
    { k: 'alt', label: '离地高度', unit: 'km' },
    { k: 'v', label: '相对速度', unit: 'm/s' },
    { k: 'd', label: '距着陆点', unit: 'km' },
    { k: 'dr', label: '航程', unit: 'km' },
    { k: 'eng', label: '工作发动机', unit: '台' },
    { k: 'thr', label: '节流', unit: '%' },
    { k: 'grid', label: '栅格舵最大偏角', unit: '°' },
    { k: 'site', label: '着陆点', wide: true },
  ]);
  const prop = bar('hot');
  const pills = h('div', { class: 'pills' });
  return {
    id: 'core',
    label: '芯一级',
    el: h('div', {}, kv.el, h('div', { class: 'sub', text: '剩余推进剂' }), prop.el, pills),
    update(tm) {
      const C = tm.recovery;
      if (!C) return;
      kv.set('phase', recoveryPhase(C), C.failed ? 'bad' : C.landed ? 'good' : '');
      kv.set('alt', f(Math.max(0, C.alt - C.site.alt) / 1000, 2));
      kv.set('v', f(C.speed, 1));
      kv.set('d', f(C.distanceToSite / 1000, 2));
      kv.set('dr', f(C.downrange, 1));
      kv.set('eng', String(C.engineOn ? C.enginesOn : 0));
      kv.set('thr', C.engineOn ? f(C.throttle * 100, 0) : '0');
      kv.set('grid', f(Math.max(0, ...C.gridDefl.map(Math.abs)) * RAD, 1));
      kv.set('site', `${C.site.label} · ${f(C.site.lat, 2)}°, ${f(C.site.lon, 2)}°`);
      prop.set(C.prop / Math.max(1, C.prop0), `${f(C.prop / 1000, 2)} t`, `分离时 ${f(C.prop0 / 1000, 1)} t`);
      const html = [
        ['栅格舵', C.grid > 0.98 ? '已展开' : C.grid > 0.02 ? '展开中' : '收拢', C.grid > 0.02],
        ['着陆支腿', C.legs > 0.98 ? '已锁定' : C.legs > 0.02 ? '展开中' : '收拢', C.legs > 0.02],
        ['冷气姿控', C.rcsOn ? '喷气' : '待机', C.rcsOn],
      ]
        .map(([n, s, on]) => `<span class="pill ${on ? 'on' : ''}">${n} ${s}</span>`)
        .join('');
      if (pills.innerHTML !== html) pills.innerHTML = html;
    },
  };
}

/* ---------------- 在轨 ---------------- */
function tabOrbit(): Tab {
  const kv = kvGrid([
    { k: 'hp', label: '近地点高度', unit: 'km' },
    { k: 'ha', label: '远地点高度', unit: 'km' },
    { k: 'a', label: '半长轴', unit: 'km' },
    { k: 'e', label: '偏心率' },
    { k: 'i', label: '倾角', unit: '°' },
    { k: 'raan', label: '升交点赤经', unit: '°' },
    { k: 'argp', label: '近地点幅角', unit: '°' },
    { k: 'nu', label: '真近点角', unit: '°' },
    { k: 'T', label: '周期', unit: 'min' },
    { k: 'u', label: '纬度幅角', unit: '°' },
    { k: 'alt', label: '当前高度', unit: 'km' },
    { k: 'v', label: '速度', unit: 'm/s' },
    { k: 'll', label: '星下点', wide: true },
    { k: 'fd', label: '气动阻力', unit: 'mN' },
    { k: 'fs', label: '光压力', unit: 'mN' },
  ]);
  return {
    id: 'orbit',
    label: '轨道',
    el: kv.el,
    update(tm) {
      const S = tm.sat;
      if (!S) return;
      const e = S.el;
      kv.set('hp', f(e.hp / 1000, 2), e.hp < 160e3 ? 'bad' : '');
      kv.set('ha', e.ha < 0 ? '∞' : f(e.ha / 1000, 2));
      kv.set('a', f(e.a / 1000, 2));
      kv.set('e', f(e.e, 6));
      kv.set('i', f(e.i, 3));
      kv.set('raan', f(e.raan, 3));
      kv.set('argp', f(e.argp, 2));
      kv.set('nu', f(e.nu, 2));
      kv.set('T', e.period > 0 ? f(e.period / 60, 2) : '—');
      kv.set('u', f(e.argLat, 2));
      kv.set('alt', f(S.alt / 1000, 2));
      kv.set('v', f(S.speed, 1));
      kv.set('ll', `${f(Math.abs(S.lat), 3)}°${S.lat >= 0 ? 'N' : 'S'}  ${f(Math.abs(S.lon), 3)}°${S.lon >= 0 ? 'E' : 'W'}`);
      kv.set('fd', f(S.fDrag, 3));
      kv.set('fs', f(S.fSrp, 4));
    },
  };
}

/** 姿态仪：左侧为相对 LVLH 的人工地平仪（滚转与俯仰），右侧为指向误差靶（对数半径） */
class Adi {
  cv = h('canvas', { class: 'adi', role: 'img', 'aria-label': '相对轨道坐标系的人工地平仪与对数指向误差靶' });
  private ctx = this.cv.getContext('2d')!;
  draw(S: SatSnap) {
    const cv = this.cv,
      dpr = Math.min(devicePixelRatio, 2);
    // 固定两个独立表盘的几何比例，按 CSS 实际宽度和设备像素比统一缩放。
    const width = Math.round((cv.clientWidth || 300) * dpr),
      height = Math.round((width * 155) / 300);
    if (cv.width !== width || cv.height !== height) {
      cv.width = width;
      cv.height = height;
    }
    const c = this.ctx;
    c.setTransform(width / 300, 0, 0, height / 155, 0, 0);
    c.clearRect(0, 0, 300, 155);
    const L = lvlhMatrix(S.r, S.v);
    const qlb = qFromMat(mulMM(transpose(L), qToMat(S.q)));
    const [roll, pitch, yaw] = qToEuler321(qlb).map((x) => x * RAD);
    // 左：地平仪
    const cx = 69,
      cy = 65,
      R = 57;
    c.save();
    c.beginPath();
    c.arc(cx, cy, R, 0, Math.PI * 2);
    c.clip();
    c.translate(cx, cy);
    c.rotate((-roll * Math.PI) / 180);
    const py = Math.max(-90, Math.min(90, pitch)) * 1.6;
    c.fillStyle = '#214b7d';
    c.fillRect(-200, -400 + py, 400, 400);
    c.fillStyle = '#684426';
    c.fillRect(-200, py, 400, 400);
    c.strokeStyle = '#fff';
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(-200, py);
    c.lineTo(200, py);
    c.stroke();
    c.fillStyle = 'rgba(255,255,255,0.75)';
    c.font = '9px monospace';
    c.textAlign = 'center';
    for (let p = -60; p <= 60; p += 10) {
      if (!p) continue;
      const y = py - p * 1.6;
      const w = p % 20 === 0 ? 22 : 12;
      c.fillRect(-w, y, 2 * w, 1);
      if (p % 20 === 0) c.fillText(String(p), w + 10, y + 3);
    }
    c.restore();
    c.strokeStyle = '#617c9c';
    c.lineWidth = 1;
    c.beginPath();
    c.arc(cx, cy, R, 0, Math.PI * 2);
    c.stroke();
    c.strokeStyle = '#ffc266';
    c.lineWidth = 2.5;
    c.beginPath();
    c.moveTo(cx - 34, cy);
    c.lineTo(cx - 12, cy);
    c.lineTo(cx - 6, cy + 6);
    c.moveTo(cx + 34, cy);
    c.lineTo(cx + 12, cy);
    c.lineTo(cx + 6, cy + 6);
    c.stroke();
    c.fillStyle = '#ffc266';
    c.fillRect(cx - 1.5, cy - 1.5, 3, 3);
    // 以固定机体标记为基准，刻度跟随地平线旋转。
    c.save();
    c.translate(cx, cy);
    c.rotate((-roll * Math.PI) / 180);
    for (let d = -60; d <= 60; d += 10) {
      c.save();
      c.rotate((d * Math.PI) / 180);
      c.fillStyle = d === 0 ? '#ffc04d' : 'rgba(255,255,255,.82)';
      c.fillRect(d === 0 ? -2 : -0.65, -R, d === 0 ? 4 : 1.3, d % 30 === 0 ? 7 : 3);
      c.restore();
    }
    c.restore();

    // 对数靶的每一环相差一个数量级，最外层显示不超过 180 度的误差。
    const tx = 230,
      ty = cy,
      TR = R;
    const rr = (deg: number) => Math.min(1, (Math.log10(Math.max(deg, 0.001)) + 3) / 5) * TR;
    c.lineWidth = 1;
    c.fillStyle = '#15263d';
    c.beginPath();
    c.arc(tx, ty, TR, 0, 2 * Math.PI);
    c.fill();
    for (const d of [0.01, 0.1, 1, 10, 100]) {
      c.beginPath();
      c.arc(tx, ty, rr(d), 0, 2 * Math.PI);
      c.strokeStyle = d === 100 ? '#617c9c' : '#394e6c';
      c.stroke();
    }
    c.beginPath();
    c.moveTo(tx - TR, ty);
    c.lineTo(tx + TR, ty);
    c.moveTo(tx, ty - TR);
    c.lineTo(tx, ty + TR);
    c.strokeStyle = '#50637b';
    c.stroke();
    c.font = '10px Arial, sans-serif';
    c.textAlign = 'center';
    c.lineWidth = 3;
    for (const [d, a] of [
      [0.1, 2.51],
      [1, 4.07],
      [10, -0.69],
    ]) {
      const x = tx + Math.cos(a) * rr(d),
        y = ty + Math.sin(a) * rr(d) + 3;
      c.strokeStyle = '#15263d';
      c.strokeText(d + '°', x, y);
      c.fillStyle = '#c0cfe5';
      c.fillText(d + '°', x, y);
    }
    c.lineWidth = 1;
    const ex = S.attErr[0],
      ey = S.attErr[1];
    const mag = Math.hypot(ex, ey);
    const rad = rr(S.attErrAngle);
    const ang = Math.atan2(-ey, ex);
    const px = tx + (mag > 1e-9 ? Math.cos(ang) : 0) * rad,
      pyy = ty + (mag > 1e-9 ? Math.sin(ang) : 0) * rad;
    const good = S.attErrAngle < 0.1;
    c.fillStyle = good ? '#5fffc4' : S.attErrAngle < 2 ? '#ffc266' : '#ff5e78';
    c.shadowColor = c.fillStyle;
    c.shadowBlur = 10;
    c.beginPath();
    c.arc(px, pyy, 4, 0, Math.PI * 2);
    c.fill();
    c.shadowBlur = 0;
    c.fillStyle = '#bbcade';
    c.textAlign = 'center';
    c.font = '12px "Microsoft YaHei", sans-serif';
    c.fillText('地平仪 · LVLH', cx, 145);
    const err = S.attErrAngle < 0.1 ? f(S.attErrAngle * 3600, 1) + '″' : f(S.attErrAngle, 2) + '°';
    c.fillText('指向误差  ' + err, tx, 145);
    return { roll, pitch, yaw };
  }
}

function tabAttitude(): Tab {
  const adi = new Adi();
  const kv = kvGrid([
    { k: 'mode', label: '工作模式', wide: true },
    { k: 'law', label: '控制律' },
    { k: 'err', label: '指向误差', unit: '°' },
    { k: 'roll', label: '滚转角', unit: '°' },
    { k: 'pitch', label: '俯仰角', unit: '°' },
    { k: 'yaw', label: '偏航角', unit: '°' },
    { k: 'est', label: '估计误差', unit: '″' },
    { k: 'wx', label: '角速度 X', unit: '°/s' },
    { k: 'wy', label: '角速度 Y', unit: '°/s' },
    { k: 'wz', label: '角速度 Z', unit: '°/s' },
    { k: 'w', label: '角速度模', unit: '°/s' },
  ]);
  const estimate = kvGrid([
    { k: 'sig', label: '估计 1σ', unit: '″' },
    { k: 'bias', label: '陀螺零偏估计 · X / Y / Z', unit: '°/h', wide: true },
    { k: 'truth', label: '陀螺零偏真值 · X / Y / Z', unit: '°/h', wide: true },
  ]);
  const pills = h('div', { class: 'pills' });
  return {
    id: 'att',
    label: '姿态',
    el: h(
      'div',
      { class: 'att-telemetry' },
      h('div', { class: 'att-core' }, adi.cv, kv.el),
      h('div', { class: 'att-sensors' }, h('em', { text: '敏感器' }), pills),
      estimate.el,
    ),
    update(tm) {
      const S = tm.sat;
      if (!S) return;
      const angle = adi.draw(S);
      kv.set('roll', f(angle.roll, 2));
      kv.set('pitch', f(angle.pitch, 2));
      kv.set('yaw', f(angle.yaw, 2));
      kv.set('mode', `${ATT_MODE_NAMES[S.mode]}${S.autoSeq ? ' · 自动序列' : ''}`);
      kv.set('err', f(S.attErrAngle, 4), S.attErrAngle < 0.1 ? 'good' : S.attErrAngle > 5 ? 'bad' : 'warn');
      const wm = Math.hypot(...S.w);
      kv.set('w', f(wm, 4), wm > 1 ? 'warn' : '');
      kv.set('wx', f(S.w[0], 4));
      kv.set('wy', f(S.w[1], 4));
      kv.set('wz', f(S.w[2], 4));
      kv.set('law', S.law);
      kv.set('est', S.estimatorReady ? f(S.estErr, 1) : '未初始化', S.estErr > 60 ? 'warn' : '');
      estimate.set('sig', f(Math.hypot(...S.estSigma), 1));
      estimate.set('bias', S.biasEst.map((x) => f(x, 2)).join(' / '));
      estimate.set('truth', S.biasTrue.map((x) => f(x, 2)).join(' / '));
      const html =
        `<span class="pill ${S.stHeads[0] ? 'on' : ''}">星敏 A</span><span class="pill ${S.stHeads[1] ? 'on' : ''}">星敏 B</span>` +
        `<span class="pill on">陀螺</span><span class="pill ${S.illum > 0.05 ? 'on' : ''}">太阳敏感器</span><span class="pill on">磁强计</span>` +
        `<span class="pill ${S.estimatorReady ? 'on' : 'hot'}">MEKF</span>`;
      if (pills.innerHTML !== html) pills.innerHTML = html;
    },
  };
}

function tabActuators(): Tab {
  const el = h('div');
  const wheelBars: ReturnType<typeof bar>[] = [];
  const wheels = h('div');
  const kv = kvGrid([
    { k: 'h', label: '飞轮合成角动量', unit: 'N·m·s' },
    { k: 'sat', label: '飞轮饱和' },
    { k: 'rcs', label: 'RCS 推力器' },
    { k: 'tc', label: '控制力矩', unit: 'mN·m' },
  ]);
  const mtq = [bar('c'), bar('c'), bar('c')];
  const dist = kvGrid([
    { k: 'gg', label: '重力梯度', unit: 'μN·m' },
    { k: 'aero', label: '气动', unit: 'μN·m' },
    { k: 'srp', label: '光压', unit: 'μN·m' },
    { k: 'mag', label: '剩磁', unit: 'μN·m' },
  ]);
  el.append(
    h('div', { class: 'sub', text: '反作用飞轮（金字塔构型）' }),
    wheels,
    kv.el,
    h('div', { class: 'sub', text: '磁力矩器 A·m²' }),
    ...mtq.map((m) => m.el),
    h('div', { class: 'sub', text: '环境扰动力矩' }),
    dist.el,
  );
  const nrm = (v: number[]) => Math.hypot(...v);
  return {
    id: 'act',
    label: '执行机构',
    el,
    update(tm) {
      const S = tm.sat;
      if (!S) return;
      const hMax = store.config?.satellite.rw.hMax ?? 1;
      while (wheelBars.length < S.wheelH.length) {
        const b = bar('c');
        wheelBars.push(b);
        wheels.append(b.el);
      }
      S.wheelH.forEach((hh, i) =>
        wheelBars[i].set(
          hh / hMax,
          `RW${i + 1}  ${f(S.wheelRpm[i], 0)} rpm`,
          `${f(hh, 2)} N·m·s`,
          Math.abs(hh) > 0.9 * hMax ? 'bad' : '',
        ),
      );
      kv.set('h', f(S.hTotal, 3));
      kv.set('sat', S.wheelSat ? '卸载中' : '正常', S.wheelSat ? 'warn' : 'good');
      kv.set('rcs', S.rcsOn ? `点火 ${f(nrm(S.tauRcs), 2)} N·m` : '待机', S.rcsOn ? 'warn' : '');
      kv.set('tc', f(nrm(S.tauCtrl), 3));
      const mMax = store.config?.satellite.mtq.mMax ?? 1;
      S.mtq.forEach((m, i) => mtq[i].set(m / mMax, 'XYZ'[i], f(m, 1)));
      dist.set('gg', f(nrm(S.tauGG), 2));
      dist.set('aero', f(nrm(S.tauAero), 2));
      dist.set('srp', f(nrm(S.tauSrp), 3));
      dist.set('mag', f(nrm(S.tauMag), 2));
    },
  };
}

function tabPower(): Tab {
  const soc = bar();
  const kv = kvGrid([
    { k: 'gen', label: '帆板发电', unit: 'W' },
    { k: 'load', label: '负载功耗', unit: 'W' },
    { k: 'illum', label: '光照' },
    { k: 'sada', label: '帆板转角', unit: '°' },
    { k: 'mass', label: '整星质量', unit: 'kg' },
    { k: 'prop', label: '推进剂', unit: 'kg' },
  ]);
  const st = h('div');
  return {
    id: 'pwr',
    label: '电源测控',
    el: h(
      'div',
      {},
      h('div', { class: 'sub', text: '蓄电池' }),
      soc.el,
      kv.el,
      h('div', { class: 'sub', text: '地面站可见性' }),
      st,
    ),
    update(tm) {
      const S = tm.sat;
      if (!S) return;
      soc.set(
        S.power.soc,
        `SOC ${f(S.power.soc * 100, 1)} %`,
        S.power.gen > S.power.load ? '充电' : '放电',
        S.power.soc < 0.3 ? 'bad' : '',
      );
      kv.set('gen', f(S.power.gen, 0));
      kv.set('load', f(S.power.load, 0));
      kv.set(
        'illum',
        S.illum > 0.99 ? '日照' : S.illum < 0.01 ? '地影' : `半影 ${f(S.illum * 100, 0)}%`,
        S.illum < 0.01 ? 'warn' : 'good',
      );
      kv.set('sada', f(S.sada, 1));
      kv.set('mass', f(S.mass, 1));
      kv.set('prop', f(S.prop, 2));
      const rows = [...tm.stations]
        .sort((a, b) => Number(b.visible) - Number(a.visible) || b.el - a.el)
        .map(
          (s) =>
            `<div class="mnv ${s.visible ? 'burning' : ''}" style="grid-template-columns:1fr auto"><b>${s.name}</b><span class="st" style="color:${s.visible ? 'var(--green)' : 'var(--muted2)'}">${s.visible ? 'AOS 跟踪' : 'LOS'}</span>` +
            `<small>仰角 ${f(s.el, 1)}°  方位 ${f(s.az, 1)}°</small><small>${f(s.range, 0)} km</small></div>`,
        )
        .join('');
      if (st.innerHTML !== rows) st.innerHTML = rows;
    },
  };
}

export { fmtDur };
