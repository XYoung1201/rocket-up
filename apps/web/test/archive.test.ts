import { describe, expect, it } from 'vitest';
import { parseFlights } from '../src/ui/archive';

const good = { id: 'f1', name: '甲', at: 1, met: 600, craft: 'RU-SAT', where: '500 × 500 km', config: { satelliteIndex: 0 }, state: { v: 1 } };
describe('存档列表读取', () => {
  it('保留完整条目，丢弃损坏和重复的条目', () => {
    const raw = JSON.stringify([good, { ...good }, { ...good, id: 'f2', state: null }, { ...good, id: 'f3', met: 'x' }, null, 5, { ...good, id: 'f4', name: 7, thumb: 'javascript:alert(1)' }]);
    const list = parseFlights(raw);
    expect(list.map((x) => x.id)).toEqual(['f1', 'f4']);
    expect(list[1].name).toBe('未命名');
    expect(list[1].thumb).toBeUndefined();
  });
  it('内容无法解析时返回空列表', () => {
    for (const s of [null, '', '{', '{}', '"a"']) expect(parseFlights(s)).toEqual([]);
  });
});
