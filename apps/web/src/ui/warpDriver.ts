/**
 * 自动快进时的倍率指令。遥测回传有延迟，收到确认前看到的旧倍率不代表使用者改过设置。
 * 只有倍率已经确认、之后又变成别的值，或出现从没发出过的值，才算使用者接管。
 */
export interface WarpLink {
  readonly warp: number;
  readonly running: boolean;
  control(action: string, value?: number): void;
}

export class WarpDriver {
  private asked = 0;
  private at = 0;
  private settled = false;
  private ran = false;
  /** 还在途中、确认前可能回传的倍率 */
  private inFlight = new Set<number>();
  /** 改回当前倍率时，旧回传和确认的数值相同，要先等中间那条指令生效 */
  private stale = false;
  /** 指令往返时间 s，降速要提前这么久发出 */
  delay = 0.1;

  constructor(
    private link: WarpLink,
    private now = () => performance.now(),
  ) {}

  begin() {
    this.asked = 0;
    this.ran = this.link.running;
    this.settled = this.stale = false;
    this.inFlight = new Set([this.link.warp]);
    if (!this.ran) this.link.control('resume');
  }

  set(v: number) {
    if (v === this.asked) return;
    if (this.asked) this.inFlight.add(this.asked);
    this.inFlight.add(this.link.warp);
    this.stale = v === this.link.warp && !this.settled && this.asked !== 0;
    this.asked = v;
    this.settled = false;
    this.send();
  }
  private send() {
    this.at = this.now();
    this.link.control('warp', this.asked);
  }

  /** 每次刷新调用一次。返回使用者的接管方式，没有接管时为 null。 */
  poll(): 'warp' | 'pause' | null {
    const { warp, running } = this.link;
    if (running) this.ran = true;
    else if (this.ran) return 'pause';
    if (!this.asked) return null;
    if (warp !== this.asked || this.now() - this.at > 3000) this.stale = false;
    if (warp === this.asked) {
      if (this.stale) return null;
      if (!this.settled) this.delay = Math.min(2, (this.now() - this.at) / 1000);
      this.settled = true;
      this.inFlight.clear();
    } else if (this.settled || !this.inFlight.has(warp)) return 'warp';
    else if (this.now() - this.at > 3000) this.send();
    return null;
  }
}
