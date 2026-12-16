import { describe, expect, it } from 'vitest';
import { beats, comparePlayStrength, detect, findAllWinningPlays, findSmallestWinningPlay, type Card } from '../server/rules';

const card = (r: number, s: number): Card => ({ r, s });

describe('牌型识别', () => {
  it('识别基础牌型', () => {
    expect(detect([card(0, 0)])?.type).toBe('SINGLE');
    expect(detect([card(0, 0), card(0, 2)])?.type).toBe('PAIR');
    expect(detect([card(0, 0), card(0, 1), card(0, 3)])?.type).toBe('TRIPLE');
    expect(detect([card(0, 0), card(0, 1), card(0, 2), card(12, 0), card(12, 3)])?.type)
      .toBe('FULL_HOUSE');
    expect(detect([card(3, 0), card(3, 1), card(3, 2), card(3, 3)])?.type).toBe('FOUR');
    expect(detect([card(3, 0), card(3, 1), card(3, 2), card(3, 3), card(12, 0)])?.type)
      .toBe('FOUR_WITH_ONE');
  });

  it('识别顺子、同花和同花顺，并优先识别同花顺', () => {
    expect(detect([card(0, 0), card(1, 1), card(2, 2), card(3, 3), card(4, 0)])?.type)
      .toBe('STRAIGHT');
    expect(detect([card(0, 0), card(2, 0), card(5, 0), card(9, 0), card(10, 0)])?.type)
      .toBe('FLUSH');
    expect(detect([card(0, 0), card(1, 0), card(2, 0), card(3, 0), card(4, 0)])?.type)
      .toBe('STRAIGHT_FLUSH');
  });

  it('仅允许 4~A 连续五张构成顺子', () => {
    expect(detect([card(0, 0), card(1, 1), card(2, 2), card(3, 3), card(4, 0)])).not.toBeNull();
    expect(detect([card(6, 0), card(7, 1), card(8, 2), card(9, 3), card(10, 0)])).not.toBeNull();
    expect(detect([card(10, 0), card(11, 1), card(12, 2), card(0, 3), card(1, 0)])).toBeNull();
    expect(detect([card(11, 0), card(12, 1), card(0, 2), card(1, 3), card(2, 0)])).toBeNull();
    expect(detect([card(0, 0), card(1, 1), card(2, 2), card(3, 3), card(11, 0)])).toBeNull();
    expect(detect([card(0, 0), card(1, 1), card(2, 2), card(3, 3), card(11, 0)])).toBeNull();
    expect(detect([card(0, 0), card(6, 1), card(7, 2), card(8, 3), card(9, 0)])).toBeNull();
  });

  it('拒绝非法张数、重复牌和无效编码', () => {
    expect(detect([])).toBeNull();
    expect(detect([card(0, 0), card(0, 0)])).toBeNull();
    expect(detect([card(0, 0), card(1, 0), card(2, 0), card(3, 0), card(4, 0), card(5, 0)]))
      .toBeNull();
    expect(detect([card(-1, 0)])).toBeNull();
    expect(detect([card(13, 0)])).toBeNull();
    expect(detect([card(0, 4)])).toBeNull();
  });
});

describe('提示候选', () => {
  it('领出返回最小单张，首手优先方块4', () => {
    const hand = [card(3, 2), card(0, 0), card(1, 1)];

    expect(findSmallestWinningPlay(hand, null)).toEqual([card(0, 0)]);
    expect(findSmallestWinningPlay(hand, null, true)).toEqual([card(0, 0)]);
  });

  it('跟牌返回刚好能管住的最小牌型', () => {
    const hand = [card(2, 0), card(2, 1), card(3, 0), card(7, 0)];

    expect(findSmallestWinningPlay(hand, [card(1, 0)])).toEqual([card(2, 0)]);
    expect(findSmallestWinningPlay(hand, [card(0, 0), card(0, 1)]))
      .toEqual([card(2, 0), card(2, 1)]);
  });

  it('同花能管最大的顺子，顺子不能管同花', () => {
    const straight = [card(6, 0), card(7, 1), card(8, 2), card(9, 3), card(10, 3)];
    const flush = [card(0, 0), card(1, 0), card(2, 0), card(3, 0), card(5, 0)];

    expect(findSmallestWinningPlay(flush, straight)).toEqual(flush);
    expect(findSmallestWinningPlay(straight, flush)).toBeNull();
  });
});

describe('牌型大小比较', () => {
  it('单张仅允许同花色大点数或同点数大花色', () => {
    const diamondFour = [card(0, 0)];
    expect(beats(diamondFour, [card(0, 1)])).toBe(true);
    expect(beats(diamondFour, [card(0, 2)])).toBe(true);
    expect(beats(diamondFour, [card(1, 0)])).toBe(true);
    expect(beats(diamondFour, [card(1, 1)])).toBe(false);
    expect(beats(diamondFour, [card(0, 0)])).toBe(false);
  });

  it('对子先比点数，同点比最大花色', () => {
    expect(beats([card(0, 0), card(0, 1)], [card(1, 0), card(1, 1)])).toBe(true);
    expect(beats([card(0, 0), card(0, 1)], [card(0, 1), card(0, 2)])).toBe(true);
    expect(beats([card(0, 0), card(0, 2)], [card(0, 0), card(0, 1)])).toBe(false);
  });

  it('三张与四张只看点数，且不可跨牌型', () => {
    expect(beats([card(2, 0), card(2, 1), card(2, 2)], [card(3, 0), card(3, 1), card(3, 2)]))
      .toBe(true);
    expect(beats([card(2, 0), card(2, 1), card(2, 2)], [card(3, 0), card(3, 1), card(3, 2), card(3, 3)]))
      .toBe(false);
    expect(beats(
      [card(2, 0), card(2, 1), card(2, 2), card(2, 3)],
      [card(3, 0), card(3, 1), card(3, 2), card(3, 3)],
    )).toBe(true);
  });

  it('五张牌型按等级跨级比较', () => {
    const flush = [card(0, 0), card(2, 0), card(5, 0), card(9, 0), card(10, 0)];
    const straight = [card(0, 1), card(1, 2), card(2, 3), card(3, 0), card(4, 1)];
    const fullHouse = [card(0, 0), card(0, 1), card(0, 2), card(12, 0), card(12, 1)];
    const fourWithOne = [card(0, 0), card(0, 1), card(0, 2), card(0, 3), card(1, 0)];
    const straightFlush = [card(0, 3), card(1, 3), card(2, 3), card(3, 3), card(4, 3)];

    const ascending = [straight, flush, fullHouse, fourWithOne, straightFlush];
    for (const [i, previous] of ascending.entries()) {
      for (const [j, next] of ascending.entries()) {
        expect(beats(previous, next)).toBe(j > i);
        expect(Math.sign(comparePlayStrength(previous, next))).toBe(Math.sign(i - j));
      }
    }
  });

  it('五张牌型与不足五张的牌型不能互管', () => {
    const flush = [card(0, 0), card(1, 0), card(2, 0), card(3, 0), card(5, 0)];
    const four = [card(6, 0), card(6, 1), card(6, 2), card(6, 3)];
    for (let size = 1; size <= 4; size++) {
      const shorter = four.slice(0, size);
      expect(beats(shorter, flush)).toBe(false);
      expect(beats(flush, shorter)).toBe(false);
    }
  });

  it('同级五张牌型按最大牌比较，三带二和四带一按主牌点数比较', () => {
    expect(beats(
      [card(0, 1), card(1, 0), card(2, 0), card(3, 0), card(4, 0)],
      [card(1, 0), card(2, 0), card(3, 0), card(4, 0), card(5, 0)],
    )).toBe(true);
    expect(beats(
      [card(0, 0), card(0, 1), card(0, 2), card(12, 0), card(12, 1)],
      [card(1, 0), card(1, 1), card(1, 2), card(0, 0), card(0, 1)],
    )).toBe(true);
    expect(beats(
      [card(0, 0), card(0, 1), card(0, 2), card(0, 3), card(12, 0)],
      [card(1, 0), card(1, 1), card(1, 2), card(1, 3), card(0, 0)],
    )).toBe(true);
  });
});

describe('按结构搜索与逐张枚举等价', () => {
  const deck = Array.from({ length: 52 }, (_, id) => card(id >> 2, id % 4));
  const tables = [
    [8], [12, 13], [16, 17, 18], [0, 1, 2, 3], [0, 8, 16, 24, 32],
    [0, 5, 10, 15, 16], [0, 1, 2, 4, 5], [0, 1, 2, 3, 8], [0, 4, 8, 12, 16],
  ];

  it('九种桌牌的所有候选都按原顺序返回，等强牌的取舍不变', () => {
    // 连续同花、多个三张和四张、同点对子拆牌、两种花色组成的顺子。
    for (const ids of [
      [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48],
      [4, 5, 6, 7, 12, 13, 14, 15, 36, 37, 38, 48, 49],
      [0, 4, 5, 8, 9, 12, 13, 16, 17, 20, 21, 24, 25],
    ]) {
      const hand = ids.map(id => deck[id]);
      const reversed = [...hand].reverse();
      for (const tableIds of tables) {
        const table = tableIds.map(id => deck[id]);
        const expected: Card[][] = [];
        for (let mask = 1; mask < 1 << hand.length; mask++) {
          const cards = hand.filter((_, index) => mask & (1 << index));
          if (cards.length === table.length && beats(table, cards)) expected.push(cards);
        }
        expected.sort((a, b) => {
          for (let i = 0; i < a.length; i++) {
            const diff = a[i].r - b[i].r || a[i].s - b[i].s;
            if (diff) return diff;
          }
          return 0;
        });
        expect(findAllWinningPlays(reversed, table)).toEqual(expected);
        expect(findSmallestWinningPlay(reversed, table)).toEqual(expected.sort(comparePlayStrength)[0] ?? null);
      }
      expect(reversed).toEqual([...hand].reverse());
    }
  });
});
