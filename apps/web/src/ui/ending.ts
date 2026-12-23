/** 卫星再入解体、箭体坠毁时弹出总结，可直接复位。 */
import type { Telemetry } from '@rocket-up/core';
import { store } from '../net';
import { h } from './dom';

export class Ending {
  private dialog = document.getElementById('endModal') as HTMLDialogElement;
  private shown = false;
  constructor() {
    this.dialog.addEventListener('close', () => {
      if (this.dialog.returnValue === 'reset') store.control('reset');
    });
    store.on('reset', () => {
      this.shown = false;
      if (this.dialog.open) this.dialog.close();
    });
  }
  update(tm: Telemetry) {
    const b = tm.breakup;
    if (!b || this.shown) return;
    this.shown = true;
    const sat = b.kind === 'satellite';
    document.getElementById('endTitle')!.textContent = sat ? '卫星再入解体' : '箭体坠毁';
    document.getElementById('endText')!.textContent = sat
      ? '轨道衰减后卫星进入稠密大气，气动加热使太阳翼、天线与舱体相继解体。'
      : '飞行失控后箭体撞击地面，任务终止。';
    const stats: [string, string][] = sat
      ? [
          ['解体位置', `${b.lat.toFixed(2)}°, ${b.lon.toFixed(2)}°`],
          ['解体高度', `${b.alt.toFixed(0)} km`],
          ['峰值热流', `${b.peakHeat.toFixed(0)} kW/m²`],
          ['最大过载', `${b.peakG.toFixed(1)} g`],
          ['再入历时', `${b.duration.toFixed(0)} s`],
          ['任务时间', `T+${(b.t / 60).toFixed(1)} min`],
        ]
      : [
          ['坠落位置', `${b.lat.toFixed(2)}°, ${b.lon.toFixed(2)}°`],
          ['触地速度', `${(b.speed ?? 0).toFixed(0)} m/s`],
          ['最大动压', `${b.peakG.toFixed(1)} kPa`],
          ['任务时间', `T+${b.t.toFixed(0)} s`],
        ];
    document.getElementById('endStats')!.replaceChildren(...stats.map(([k, v]) => h('div', {}, h('dt', { text: k }), h('dd', { text: v }))));
    this.dialog.returnValue = '';
    this.dialog.showModal();
  }
}
