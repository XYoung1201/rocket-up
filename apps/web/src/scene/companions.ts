/** 伴星：每颗一个发光标记与二体预测轨道，轨道全景下同屏对比。 */
import * as THREE from 'three';
import type { CompanionSnap } from '@rocket-up/core';
import { elementsToRv, rvToElements } from '@rocket-up/core';
import { KM } from './util';
import { COMP_COLORS } from '../ui/colors';

interface Entry {
  marker: THREE.Mesh;
  line: THREE.Line;
  stamp: number;
}

export class CompanionLayer {
  group = new THREE.Group();
  private entries: Entry[] = [];
  private geo = new THREE.SphereGeometry(1, 12, 8);

  update(list: CompanionSnap[], center: THREE.Vector3, camera: THREE.Camera, now: number, show: boolean, orbits: boolean) {
    this.group.visible = show && list.length > 0;
    while (this.entries.length > list.length) {
      const e = this.entries.pop()!;
      e.marker.removeFromParent();
      e.line.removeFromParent();
      e.line.geometry.dispose();
      (e.marker.material as THREE.Material).dispose();
      (e.line.material as THREE.Material).dispose();
    }
    list.forEach((c, i) => {
      let e = this.entries[i];
      if (!e) {
        const color = new THREE.Color(COMP_COLORS[i]);
        const marker = new THREE.Mesh(this.geo, new THREE.MeshBasicMaterial({ color, toneMapped: false }));
        const line = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.6, depthWrite: false }));
        line.frustumCulled = false;
        this.group.add(marker, line);
        e = this.entries[i] = { marker, line, stamp: -1e9 };
      }
      e.marker.position.set(c.r[0] * KM, c.r[2] * KM, -c.r[1] * KM).add(center);
      // 屏幕上约 5 像素：按相机距离缩放。
      e.marker.scale.setScalar(Math.max(0.02, camera.position.distanceTo(e.marker.position) * 0.004));
      e.line.position.copy(center);
      e.line.visible = orbits;
      if (now - e.stamp > 2000) {
        e.stamp = now;
        e.line.geometry.dispose();
        e.line.geometry = new THREE.BufferGeometry().setFromPoints(orbitPoints(c));
      }
    });
  }
}

function orbitPoints(c: CompanionSnap): THREE.Vector3[] {
  const el = rvToElements(c.r, c.v);
  const pts: THREE.Vector3[] = [];
  if (!(el.e < 1)) return pts;
  for (let k = 0; k <= 180; k++) {
    const { r } = elementsToRv(el.a, el.e, el.i, el.raan, el.argp, (k / 180) * Math.PI * 2);
    pts.push(new THREE.Vector3(r[0] * KM, r[2] * KM, -r[1] * KM));
  }
  return pts;
}
