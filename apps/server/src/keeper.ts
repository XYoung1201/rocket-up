/**
 * 断线会话的短时保留：连接中断后仿真暂停，不占 CPU，客户端在时限内带令牌重连即可接回。
 * 数量有上限，超出时先放弃还没发射的，再放弃最早断开的。
 */
import type { Session } from '@rocket-up/core';

export class SessionKeeper {
  private held = new Map<string, { session: Session; timer: ReturnType<typeof setTimeout> }>();

  constructor(
    private keepMs = 5 * 60e3,
    private max = 20,
  ) {}

  get size() {
    return this.held.size;
  }

  hold(token: string, session: Session) {
    session.detach();
    if (this.held.size >= this.max) {
      const idle = [...this.held].find(([, x]) => x.session.sim.phase === 'PRELAUNCH');
      this.drop(idle?.[0] ?? this.held.keys().next().value!);
    }
    const timer = setTimeout(() => this.drop(token), this.keepMs);
    timer.unref?.();
    this.held.set(token, { session, timer });
  }

  /** 取回后由调用方负责重新接上连接 */
  take(token: string): Session | null {
    const x = this.held.get(token);
    if (!x) return null;
    clearTimeout(x.timer);
    this.held.delete(token);
    return x.session;
  }

  private drop(token: string) {
    this.take(token)?.dispose();
  }
}
