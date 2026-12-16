import { describe, expect, it } from 'vitest';
import { selectRange } from '../client/src/cards';

const hand = Array.from({ length: 13 }, (_, i) => ({ r: 12 - i, s: 1 }));

describe('手牌滑选', () => {
  it('单点切换，向右快速滑动也不会漏掉中间的牌', () => {
    expect(selectRange(hand, [], 2, 2)).toEqual([hand[2]]);
    expect(selectRange(hand, [hand[2]], 2, 2)).toEqual([]);
    expect(selectRange(hand, [], 2, 6)).toEqual(hand.slice(2, 7));
  });

  it('从右向左时按滑动方向取满五张，保留原有的选择', () => {
    const initial = [hand[0], hand[10]];
    expect(selectRange(hand, initial, 12, 1)).toEqual([...initial, hand[12], hand[11], hand[9]]);
    expect(selectRange(hand, initial, 12, 12)).toEqual([...initial, hand[12]]);
  });

  it('从选中的牌起滑只取消范围内的牌，回滑恢复原有选择', () => {
    const initial = [hand[1], hand[4], hand[6]];
    expect(selectRange(hand, initial, 4, 0)).toEqual([hand[6]]);
    expect(selectRange(hand, initial, 4, 3)).toEqual([hand[1], hand[6]]);
    expect(selectRange(hand, initial, 4, 7)).toEqual([hand[1]]);
  });
});
