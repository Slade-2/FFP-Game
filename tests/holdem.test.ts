import { describe, expect, it, vi } from 'vitest';
import * as rules from '../server/holdemRules';
import { HoldemHand, type HoldemAction } from '../server/holdemHand';
import { HoldemTournament } from '../server/holdem';
import { LEVEL_MS } from '../server/holdemRules';

function stacks(...amounts: number[]) {
  return amounts.map((chips, seat) => ({ chips, seat }));
}

function deck(input: string) {
  return input.split(' ').map(([r, s]) => ({ r: '456789TJQKA23'.indexOf(r), s: 'dchs'.indexOf(s) }));
}

describe('德州下注与行动顺序', () => {
  it('单挑庄家付小盲并先行动，翻牌后大盲先行动，四轮结束摊牌', () => {
    const hand = new HoldemHand([{ seat: 5, chips: 1500 }, { seat: 1, chips: 1500 }], 5, 20);
    expect([hand.button, hand.smallSeat, hand.bigSeat, hand.actor]).toEqual([5, 5, 1, 5]);
    expect(hand.players.map(p => p.bet)).toEqual([20, 10]);
    expect(hand.options(5)).toEqual({ call: 10, minRaise: 40, maxRaise: 1500, canRaise: true, canAllIn: true });
    hand.act(5, 'call');
    expect(hand.actor).toBe(1);
    hand.act(1, 'check');
    for (const count of [3, 4, 5]) {
      expect(hand.board).toHaveLength(count);
      expect(hand.players.map(p => p.bet)).toEqual([0, 0]);
      expect(hand.actor).toBe(1);
      expect(hand.options(1)?.minRaise).toBe(20);
      hand.act(1, 'check');
      expect(hand.actor).toBe(5);
      hand.act(5, 'check');
    }
    expect(hand.result?.showdown).toBe(true);
    expect(hand.potAmounts).toEqual([40]);
  });

  it('不能越位、过早过牌、非整数或越界加注，完整加注才更新最小增量', () => {
    const hand = new HoldemHand(stacks(1500, 1500, 1500, 1500), 0, 20);
    const before = JSON.stringify(hand);
    expect(() => hand.act(0, 'fold')).toThrow();
    expect(() => hand.act(3, 'check')).toThrow();
    expect(() => hand.act(3, 'call', 40)).toThrow();
    expect(() => hand.act(3, 'invalid' as HoldemAction)).toThrow();
    for (const amount of [undefined, -10, 39, 40.5, Infinity, NaN, 1501, '60' as unknown as number]) {
      expect(() => hand.act(3, 'raise', amount)).toThrow();
    }
    expect(JSON.stringify(hand)).toBe(before);
    hand.act(3, 'raise', 80);
    expect(hand.options(0)?.minRaise).toBe(140);
    expect(() => hand.act(0, 'raise', 139)).toThrow();
    hand.act(0, 'raise', 140);
    hand.act(1, 'fold');
    hand.act(2, 'call');
    expect(hand.options(3)).toMatchObject({ minRaise: 200, canRaise: true, call: 60 });
    hand.act(3, 'call');
    expect(hand.actor).toBe(2);
    expect(hand.options(2)?.minRaise).toBe(20);
    expect(() => hand.act(2, 'call')).toThrow();
    hand.act(2, 'raise', 20);
    expect(hand.options(3)?.minRaise).toBe(40);
  });

  it('短全下不重开已行动者的加注权，未行动的大盲仍可加注', () => {
    const hand = new HoldemHand(stacks(1500, 110, 1500, 1500), 0, 20);
    hand.act(3, 'raise', 80);
    hand.act(0, 'call');
    expect(hand.options(1)).toMatchObject({ canRaise: false, canAllIn: true });
    expect(() => hand.act(1, 'raise', 110)).toThrow();
    hand.act(1, 'allin');
    expect(hand.options(2)).toMatchObject({ minRaise: 170, canRaise: true, call: 90 });
    hand.act(2, 'call');
    expect(hand.options(3)).toMatchObject({ call: 30, canRaise: false, canAllIn: false });
    expect(() => hand.act(3, 'allin')).toThrow();
    expect(() => hand.act(3, 'raise', 180)).toThrow();
    hand.act(3, 'call');
    hand.act(0, 'fold');
    expect(hand.street).toBe('flop');
    expect(hand.actor).toBe(2);
    expect(hand.options(2)?.canRaise).toBe(true);
  });

  it('只剩一人可行动时先保留跟注决定，不能对空池加注，跟齐后自动发完', () => {
    const hand = new HoldemHand(stacks(400, 80), 0, 20);
    hand.act(0, 'call');
    hand.act(1, 'allin');
    expect(hand.options(0)).toMatchObject({ call: 60, canAllIn: false, canRaise: false });
    expect(hand.board).toHaveLength(0);
    hand.act(0, 'call');
    expect(hand.board).toHaveLength(5);
    expect(hand.actor).toBeNull();
    expect(hand.result?.showdown).toBe(true);
    expect(hand.potAmounts).toEqual([160]);
  });

  it('多人全下，依次分配主池、两个边池，单独退回多出的 800', () => {
    const hand = new HoldemHand(stacks(1000, 50, 100, 200), 0, 20,
      deck('Ad Kd Qd Jd Ac Kc Qc Jc 4h 2d 3c 7h 5c 9s 6c Td'));
    hand.act(3, 'allin');
    hand.act(0, 'allin');
    hand.act(1, 'call');
    expect(hand.potAmounts).toEqual([170, 300, 800]);
    hand.act(2, 'allin');
    expect(hand.result).toEqual({
      showdown: true, refund: { seat: 0, amount: 800 },
      awards: [
        { hand: '一对', amount: 200, winners: [{ seat: 1, amount: 200 }] },
        { hand: '一对', amount: 150, winners: [{ seat: 2, amount: 150 }] },
        { hand: '一对', amount: 200, winners: [{ seat: 3, amount: 200 }] },
      ],
    });
    expect(hand.players.map(p => p.chips)).toEqual([800, 200, 150, 200]);
  });

  it('只剩一人直接获胜，不发公共牌也不泄漏牌型，弃牌者的投入有效', () => {
    const hand = new HoldemHand(stacks(1500, 1500, 1500), 0, 20);
    hand.act(0, 'raise', 120);
    hand.act(1, 'fold');
    hand.act(2, 'fold');
    expect(hand.board).toHaveLength(0);
    expect(hand.result).toEqual({
      showdown: false, refund: { seat: 0, amount: 100 },
      awards: [{ hand: null, amount: 50, winners: [{ seat: 0, amount: 50 }] }],
    });
    expect(hand.players.map(p => p.chips)).toEqual([1530, 1490, 1480]);
  });

  it('短大盲按实际筹码扣除，多人仍需跟满大盲，单挑无需多下', () => {
    const multi = new HoldemHand(stacks(300, 300, 5), 0, 20);
    expect(multi.options(0)?.call).toBe(20);
    multi.act(0, 'call');
    multi.act(1, 'call');
    expect(multi.potAmounts).toEqual([15, 30]);
    const headsUp = new HoldemHand(stacks(300, 5), 0, 20);
    expect(headsUp.result?.refund).toEqual({ seat: 0, amount: 5 });
    expect(headsUp.potAmounts).toEqual([10]);
    expect(headsUp.board).toHaveLength(5);
  });

  it('超时欠注弃牌、能过则过，超时不影响下一手', () => {
    const hand = new HoldemHand(stacks(1500, 1500, 1500), 0, 20);
    hand.timeout();
    expect(hand.players[0].folded).toBe(true);
    hand.act(1, 'call');
    hand.timeout();
    expect(hand.street).toBe('flop');
    expect(hand.actor).toBe(1);
    hand.timeout();
    expect(hand.players[1].action).toBe('check');
    expect(hand.actor).toBe(2);
  });
});

const entrants = [0, 2, 5].map(seat => ({ seat, nickname: '玩家' + seat }));

function act(game: HoldemTournament, action: HoldemAction, now: number) {
  game.act(game.hand.actor!, game.turnId, action, undefined, now);
}

describe('锦标赛时钟、隐私与晋级', () => {
  it('庄家与两盲顺时针跳过空位，越过五分钟的本手继续用旧盲注', () => {
    const game = new HoldemTournament(entrants, 0);
    const order = entrants.map(p => p.seat);
    const initial = game.snapshot(0, 0);
    const index = order.indexOf(initial.button);
    expect(initial).toMatchObject({
      smallSeat: order[(index + 1) % 3], bigSeat: order[(index + 2) % 3],
      actor: initial.button, deadline: 30_000, small: 10, big: 20, level: 1, nextAt: LEVEL_MS, nextSmall: 15,
    });
    act(game, 'fold', 1);
    act(game, 'fold', 2);
    expect(game.snapshot(2, 3).players.filter(p => p.cards.length)).toMatchObject([{ seat: 2 }]);
    expect(game.deadline).toBe(7002);
    game.tick(7001);
    expect(game.hand.button).toBe(initial.button);
    game.tick(LEVEL_MS - 10);
    expect(game.hand.button).toBe(initial.smallSeat);
    expect(game.hand.smallSeat).toBe(initial.bigSeat);
    expect(game.hand.bigSeat).toBe(initial.button);
    act(game, 'fold', LEVEL_MS + 1);
    expect(game.snapshot(0, LEVEL_MS + 1)).toMatchObject({ level: 1, small: 10, big: 20 });
    act(game, 'fold', LEVEL_MS + 2);
    game.tick(game.deadline);
    expect(game.snapshot(0, game.deadline)).toMatchObject({
      level: 2, small: 15, big: 30, nextSmall: 25, nextAt: LEVEL_MS * 2, handNumber: 3,
    });
  });

  it('行动编号、截止时刻和超时由服务端决定，重取快照不延时', () => {
    const game = new HoldemTournament(entrants, 1234);
    const { actor, deadline, turnId } = game.snapshot(0, 1234);
    expect(() => game.act(actor!, turnId, 'call', undefined, deadline)).toThrow();
    expect(game.snapshot(0, deadline - 2).deadline).toBe(deadline);
    game.tick(deadline);
    expect(game.hand.players.find(p => p.seat === actor)?.folded).toBe(true);
    expect(game.deadline).toBe(deadline + 30_000);
    expect(() => game.act(game.hand.actor!, turnId, 'call', undefined, deadline + 1)).toThrow();
    act(game, 'call', deadline + 2);
    game.tick(game.deadline);
    expect(game.hand.street).toBe('flop');
  });

  it('跨过多级时预告实际下手盲注，双盲耗尽筹码自动发完并淘汰，无需任何操作', () => {
    const game = new HoldemTournament(entrants.slice(0, 2), 0);
    const first = game.hand.button;
    game.tick(game.deadline);
    const now = 14 * LEVEL_MS;
    expect(game.snapshot(first, now)).toMatchObject({ level: 1, small: 10, nextSmall: 2000 });
    const shuffle = vi.spyOn(rules, 'shuffleDeck').mockReturnValueOnce(deck('Kd Ad Kc Ac 4h 2d 3c 7h 5c 9s 6c Td'));
    game.tick(now);
    shuffle.mockRestore();
    const state = game.snapshot(first, now);
    expect(state).toMatchObject({
      level: 15, small: 2000, big: 4000, actor: null, pots: [2980],
      result: { showdown: true, refund: { amount: 20 } },
    });
    expect(state.board).toHaveLength(5);
    expect(state.players.find(p => p.seat === first)).toMatchObject({ chips: 0, rank: 2 });
    expect(game.tick(game.deadline)).toMatchObject([{ rank: 1, scoreChange: 2 }, { seat: first, rank: 2, scoreChange: -2 }]);
  });

  it('摊牌时只公开未弃牌者，仍能看到自己弃掉的牌', () => {
    const game = new HoldemTournament(entrants, 0);
    const folded = game.hand.actor!;
    act(game, 'fold', 1);
    const viewer = game.hand.actor!;
    act(game, 'allin', 2);
    expect(game.snapshot(viewer, 2).players.filter(p => p.cards.length)).toMatchObject([{ seat: viewer }]);
    act(game, 'call', 3);
    expect(game.snapshot(viewer, 3).players.map(p => p.cards.length)).toEqual(entrants.map(p => p.seat === folded ? 0 : 2));
    expect(game.snapshot(folded, 3).players.every(p => p.cards.length === 2)).toBe(true);
  });

  it('多池单独结算，保留十秒结果再发下一手', () => {
    const game = new HoldemTournament(entrants, 0);
    act(game, 'fold', 1);
    act(game, 'fold', 2);
    const shuffle = vi.spyOn(rules, 'shuffleDeck').mockReturnValueOnce(deck('Kd Qd Ad Kc Qc Ac 4h 2d 3c 7h 5c 9s 6c Td'));
    game.tick(game.deadline);
    shuffle.mockRestore();
    const { button, smallSeat, bigSeat } = game.hand;
    for (const now of [8000, 9000, 10000]) act(game, 'allin', now);
    const snapshot = game.snapshot(button, 10_000);
    expect(snapshot).toMatchObject({
      pots: [4470, 20], deadline: 20_000,
      result: {
        awards: [
          { winners: [{ seat: button, amount: 4470 }] },
          { winners: [{ seat: smallSeat, amount: 20 }] },
        ],
        refund: { seat: smallSeat, amount: 10 },
      },
    });
    expect(snapshot.players.find(p => p.seat === bigSeat)?.rank).toBe(3);
    game.tick(19_999);
    expect(game.hand.result).toEqual(snapshot.result);
    game.tick(20_000);
    expect(game.snapshot(button, 20_000)).toMatchObject({ handNumber: 3, result: null });
  });

  it('三人同手全下，两人同时淘汰并列第二，展示后返回零和总成绩', () => {
    const shuffle = vi.spyOn(rules, 'shuffleDeck').mockReturnValueOnce(deck('Ad Kd Qd Ac Kc Qc 4h 2d 3c 7h 5c 9s 6c Td'));
    const game = new HoldemTournament(entrants, 0);
    shuffle.mockRestore();
    const winner = game.hand.smallSeat;
    for (const i of [1, 2, 3]) act(game, 'allin', i);
    const state = game.snapshot(winner, 4);
    expect(state.players.map(p => p.rank)).toEqual(entrants.map(p => p.seat === winner ? 1 : 2));
    expect(game.tick(state.deadline - 1)).toBeNull();
    const final = game.tick(state.deadline)!;
    expect(final.map(p => p.rank)).toEqual([1, 2, 2]);
    expect(final.map(p => p.scoreChange)).toEqual([4, -2, -2]);
    expect(final[0].seat).toBe(winner);
  });

  it('淘汰后保留名次，按钮跳过淘汰者，切到单挑规则', () => {
    const shuffle = vi.spyOn(rules, 'shuffleDeck').mockReturnValueOnce(deck('Kd Ad Qd Kc Ac Qc 4h 2d 3c 7h 5c 9s 6c Td'));
    const game = new HoldemTournament(entrants, 0);
    shuffle.mockRestore();
    const out = game.hand.smallSeat;
    const next = game.hand.bigSeat;
    act(game, 'fold', 1);
    act(game, 'allin', 2);
    act(game, 'call', 3);
    game.tick(game.deadline);
    const state = game.snapshot(out, 8000);
    expect(state).toMatchObject({ button: next, smallSeat: next, actor: next, options: null });
    expect(state.players.find(p => p.seat === out)).toMatchObject({ rank: 3, chips: 0, cards: [] });
    expect(state.players.reduce((n, p) => n + p.chips + p.bet, 0)).toBe(4500);
  });
});
