import { describe, expect, it } from 'vitest';
import { Session } from '../src';

type Msg = { type: string; active?: boolean; [k: string]: unknown };
describe('涂装与回收方式的配置', () => {
  it('只换涂装时保留弹道规划，改回收方式时重新规划，非法值被忽略', async () => {
    const out: Msg[] = [];
    let plans = 0;
    const session = new Session(
      (m) => out.push(m as Msg),
      async () => {
        plans++;
        return { success: false } as never;
      },
      { launcherId: 'ru9r' } as never,
    );
    const config = (c: object) => session.handle({ type: 'configure', config: c } as never);
    await new Promise((r) => setTimeout(r, 20));
    const before = plans;
    config({ livery: 'carbon' });
    await new Promise((r) => setTimeout(r, 20));
    expect(plans).toBe(before);
    expect((session as unknown as { cfg: { launcher: { livery: string } } }).cfg.launcher.livery).toBe('carbon');
    config({ livery: 'nope' });
    expect((session as unknown as { cfg: { launcher: { livery: string } } }).cfg.launcher.livery).toBe('carbon');
    config({ recovery: 'downrange' });
    await new Promise((r) => setTimeout(r, 20));
    expect(plans).toBe(before + 1);
    expect((session as unknown as { cfg: { launcher: { recovery: string } } }).cfg.launcher.recovery).toBe('downrange');
    session.dispose();
  });
});
