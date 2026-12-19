import * as T from 'three';

/** 固定容量轨迹。镜像写入第二段缓冲区，绕回后仍可用一次连续 drawRange 渲染。 */
export class FlightTrail extends T.BufferGeometry {
  private points: T.BufferAttribute;
  private end = 0;
  private count = 0;
  private last = new T.Vector3();

  constructor(
    private capacity: number,
    private spacing: number,
  ) {
    super();
    this.points = new T.BufferAttribute(new Float32Array(capacity * 6), 3).setUsage(T.DynamicDrawUsage);
    this.setAttribute('position', this.points);
    this.reset();
  }

  reset() {
    this.end = this.count = 0;
    this.setDrawRange(0, 0);
  }

  append(p: T.Vector3) {
    if (this.count && this.last.distanceToSquared(p) < this.spacing * this.spacing) return;
    this.last.copy(p);
    for (const k of [this.end, this.end + this.capacity]) {
      this.points.setXYZ(k, p.x, p.y, p.z);
    }
    this.points.needsUpdate = true;
    this.end = (this.end + 1) % this.capacity;
    this.count = Math.min(this.capacity, this.count + 1);
    this.setDrawRange(this.count === this.capacity ? this.end : 0, this.count);
  }
}
