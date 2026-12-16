import { describe, expect, it } from 'vitest';
import { awardPot, buildPots, placeEliminations, rankHand, shuffleDeck, smallBlind } from '../server/holdemRules';

function rank(input: string) {
  return rankHand(input.split(' ').map(([r, s]) => ({ r: '456789TJQKA23'.indexOf(r), s: 'dchs'.indexOf(s) })));
}

describe('德州七选五', () => {
  const examples = [
    ['高牌', 'Ad Kc 9h 7c 6d 4s 2c'],
    ['一对', 'Ad Ac 9h 7c 6d 4s 2c'],
    ['两对', 'Ad Ac 9h 9c 6d 4s 2c'],
    ['三条', 'Ad Ac Ah 7c 6d 4s 2c'],
    ['顺子', 'Ad 2h 3c 4s 5d 5s Qh'],
    ['同花', '3h 4h 5h 7h 8h 6c 8c'],
    ['葫芦', 'Ad Ac Ah 7c 7d 7s 2c'],
    ['四条', 'Ad Ac Ah As 6d 4s 2c'],
    ['同花顺', 'Ah 2h 3h 4h 5h Kd 7c'],
  ];
  it.each(examples)('%s 及跨牌型比较', (name, cards) => {
    const value = rank(cards);
    expect(value.name).toBe(name);
    const index = examples.findIndex(item => item[0] === name);
    if (index) expect(value.value).toBeGreaterThan(rank(examples[index - 1][1]).value);
  });

  it.each([
    ['6 高顺子胜 A2345', '2h 3c 4d 5d 6s As 8d', 'Ad 2h 3c 4s 5d 5s Qh'],
    ['6 高同花顺胜 A2345', '2d 3d 4d 5d 6d As 8d', 'Ah 2h 3h 4h 5h Kd 7c'],
    ['A 高同花顺', 'Ts Js Qs Ks As 4h 2d', '9h Th Jh Qh Kh 2c 8d'],
    ['四条踢脚', '7d 7c 7h 7s Ad 4s 2c', '7d 7c 7h 7s Kd 4s 2c'],
    ['双三条选大葫芦', 'Ac Ad Ah Kc Kd Kh 2s', 'Ac Ad Ah Qc Qd Kh 2s'],
    ['同花第五张', 'Ac Kc 9c 6c 3c Kh 2s', 'Ac Kc 9c 6c 2c Kh 3s'],
    ['三条第二踢脚', 'Ad Ac Ah Kh 7d 5c 2d', 'Ad Ac Ah Kh 6d 5c 2d'],
    ['三对取最大两对和踢脚', 'Ad Ac Kh Kc Qh Qc 2d', 'Ad Ac Kh Kc Jh Jc 2d'],
    ['一对第三踢脚', 'Ad Ac Kc 9h 7c 3d 2c', 'Ad Ac Kc 9h 6c 3d 2c'],
    ['高牌第五张', 'Ad Kc 9h 7c 6d 4s 2c', 'Ad Kc 9h 7c 5d 4s 2c'],
  ])('%s', (_, high, low) => {
    expect(rank(high).value).toBeGreaterThan(rank(low).value);
  });

  it('花色不破平局，公共牌也能构成双方完全相同的最佳五张', () => {
    expect(rank('As Kh Qs Js Td 4s 3d')).toEqual(rank('Ac Kd Qs Js Td 2c 2h'));
    expect(rank('Ah Kh Qh Jh Th 2c 3h')).toEqual(rank('Ah Kh Qh Jh Th 9h 8h'));
  });

  it('每副洗过的牌含全部 52 张不同的牌', () => {
    const deck = shuffleDeck();
    expect(new Set(deck.map(c => c.r * 4 + c.s))).toEqual(new Set(Array.from({ length: 52 }, (_, i) => i)));
    expect(deck).toHaveLength(52);
    expect(shuffleDeck()).not.toEqual(deck);
  });
});

describe('边池、盲注与排名', () => {
  it('弃牌计入各池且无权分配，多个全下分别切池', () => {
    const pots = buildPots([10, 30, 50, 50, 20, 40].map((committed, seat) => ({
      seat, committed, folded: seat >= 4, chips: seat >= 3 ? 90 : 0,
    })));
    expect(pots).toEqual([
      { amount: 60, eligible: [0, 1, 2, 3] },
      { amount: 90, eligible: [1, 2, 3] },
      { amount: 50, eligible: [2, 3] },
    ]);
    const ranks = new Map(examplesForPot.map((cards, seat) => [seat, rank(cards)]));
    expect(pots.map(p => awardPot(p, ranks, 0).winners)).toEqual([
      [{ seat: 0, amount: 60 }], [{ seat: 1, amount: 90 }], [{ seat: 3, amount: 50 }],
    ]);
  });

  it('平局按庄家左侧起的赢家顺序分配奇数筹码，跳过空位和输家', () => {
    const high = rank('Ah Kh Qh Jh Th 2c 3h');
    const ranks = new Map([[0, high], [2, high], [4, rank('Ad Kc 9h 7c 6d 4s 2c')], [5, high]]);
    expect(awardPot({ amount: 101, eligible: [0, 2, 4, 5] }, ranks, 2).winners).toEqual([
      { seat: 5, amount: 34 }, { seat: 0, amount: 34 }, { seat: 2, amount: 33 },
    ]);
  });

  it('前 15 级按表，之后每两级翻倍', () => {
    expect(Array.from({ length: 19 }, (_, i) => smallBlind(i + 1))).toEqual([
      10, 15, 25, 50, 75, 100, 150, 200, 300, 400, 600, 800, 1000, 1500, 2000, 3000, 4000, 6000, 8000,
    ]);
  });

  it.each([
    [2, [2, -2]], [3, [4, 0, -4]], [4, [6, 2, -2, -6]],
    [5, [8, 4, 0, -4, -8]], [6, [10, 6, 2, -2, -6, -10]],
  ] as const)('%i 人按名次零和计分', (n, changes) => {
    const results = Array.from({ length: n }, (_, seat) => placeEliminations([{ seat, startingChips: 10 }], seat, n)[0]);
    expect(results.map(p => p.scoreChange)).toEqual(changes);
  });

  it('同手按起始筹码排名，并列平分所占名次，后续名次跳位', () => {
    expect(placeEliminations([300, 100, 300, 500].map((startingChips, seat) => ({ seat, startingChips })), 2, 6)).toEqual([
      { seat: 3, rank: 3, scoreChange: 2 },
      { seat: 0, rank: 4, scoreChange: -4 },
      { seat: 2, rank: 4, scoreChange: -4 },
      { seat: 1, rank: 6, scoreChange: -10 },
    ]);
  });
});

const examplesForPot = [
  'Ad Ac Ah 7c 7d 7s 2c', 'Ad Ac Ah 7c 6d 4s 2c', 'Ad Kc 9h 7c 6d 4s 2c',
  'Ad Ac 9h 7c 6d 4s 2c', 'Ah 2h 3h 4h 5h Kd 7c',
];
