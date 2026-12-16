import { describe, expect, it } from 'vitest';
import { GameEngine, type GameMode } from '../server/game';
import { type Card } from '../server/rules';
import { planTribute, type TributePlan } from '../server/tribute';

const seats = [0, 1, 2, 3];
const players = seats.map(seat => ({ seat, nickname: String(seat) }));
const key = (card: Card) => card.r * 4 + card.s;
const deck = Array.from({ length: 52 }, (_, i) => i);

function start(mode: GameMode, plan?: TributePlan) {
  let seed = 77;
  const events: string[] = [];
  const game = new GameEngine(players, mode, {
    rng: () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32),
    emit(event) { events.push(event); },
  });
  game.start(plan);
  return { game, events };
}

function finish(mode: GameMode, partnerOffset: number) {
  const { game, events } = start(mode);
  const leader = game.currentSeat;
  const order = seats.map(i => (leader + i) % 4);
  const card = game.getHand(order[partnerOffset]).find(c => c.r <= 6 && key(c) !== 0)!;
  if (mode !== 'dahua') game.call(leader, card.r, card.s);
  // 其他人都不跟牌，依次由首家、下家、对家出完。
  let limit = 200;
  let lastPlay;
  while (game.phase === 'playing' && limit-- > 0) {
    const seat = game.currentSeat;
    if (game.currentTable) game.pass(seat);
    else {
      const cards = [game.getHand(seat)[0]];
      lastPlay = { seat, cards, type: 'SINGLE' };
      game.play(seat, cards);
    }
  }
  expect(game.phase).toBe('over');
  expect(events.slice(-2)).toEqual(['game:rank', 'game:over']);
  expect(game.result!.lastPlay).toEqual(lastPlay);
  expect(game.result!.remainingHands).toEqual(seats.map(seat => game.getHand(seat)));
  return { game, events, order, result: game.result! };
}

describe('结算与下一局贡牌', () => {
  it.each(['dapengyou', 'tribute'] as const)('%s 同队前两名立即结算，只产生两次出完事件', mode => {
    const { game, events, result, order } = finish(mode, 1);
    expect(events.filter(e => e === 'game:rank')).toHaveLength(2);
    expect(result.rankedCount).toBe(2);
    expect(order.map(s => result.scoreChanges[s])).toEqual([4, 4, -4, -4]);
    expect(order.map(s => result.remainingHands[s].length)).toEqual([0, 0, 13, 13]);
    expect(() => game.pass(order[2])).toThrow();
    expect(result.nextTribute).toEqual(mode === 'tribute' ? {
      winners: order.slice(0, 2), losers: expect.arrayContaining(order.slice(2)), giveCount: 2, returnCount: 2,
    } : null);
  });

  it('打花打到第三人出完，第四人亮牌', () => {
    const { result, order } = finish('dahua', 0);
    expect(result.rankings).toEqual(order);
    expect(result.rankedCount).toBe(4);
    expect(result.remainingHands[order[3]]).toHaveLength(13);
    expect(result.nextTribute).toBeNull();
  });

  it.each(['dapengyou', 'tribute'] as const)('%s 非叫牌队包揽前两名也立即结算，独打输按第一名确定选牌顺序', mode => {
    for (const selfCall of [false, true]) {
      const { game, events } = start(mode);
      // 固定牌局中 3 号叫牌，梅花 4 在 2 号手上。0 号用方块 5 接过首轮。
      game.call(3, selfCall ? 2 : 0, selfCall ? 0 : 1);
      game.play(3, [{ r: 0, s: 0 }]);
      game.play(0, [{ r: 1, s: 0 }]);
      let limit = 150;
      while (game.phase === 'playing' && limit-- > 0) {
        const seat = game.currentSeat;
        if (game.currentTable) game.pass(seat);
        else game.play(seat, [game.getHand(seat)[0]]);
      }
      expect(events.slice(-2)).toEqual(['game:rank', 'game:over']);
      expect(game.result?.scoreChanges).toEqual(selfCall ? [4, 4, 4, -12] : [4, 4, -4, -4]);
      expect(game.result?.rankedCount).toBe(selfCall ? 1 : 2);
      if (mode === 'tribute') {
        expect(game.result?.nextTribute?.winners).toEqual(selfCall ? [0, 1, 2] : [0, 1]);
      } else {
        expect(game.result?.nextTribute).toBeNull();
      }
    }
  });

  it('一三单贡，一四免贡，独打赢收六张', () => {
    const { result, order: [a, b, c, d] } = finish('tribute', 2);
    expect(result.nextTribute).toEqual({ winners: [a, c], losers: [b, d], giveCount: 1, returnCount: 1 });
    expect(finish('tribute', 3).result.nextTribute).toBeNull();
    expect(finish('tribute', 0).result.nextTribute).toEqual({
      winners: [a], losers: expect.arrayContaining([b, c, d]), giveCount: 2, returnCount: 6,
    });
  });

  it('独打输，第一名先选，另两人比剩牌数，同张数从第一名的下家起排', () => {
    const plan = (counts: number[]) => planTribute([2, 1, 0, 3], [4, -12, 4, 4], counts);
    expect(plan([3, 8, 0, 4])).toEqual({ winners: [2, 0, 3], losers: [1], giveCount: 6, returnCount: 2 });
    expect(plan([4, 8, 0, 4])?.winners).toEqual([2, 3, 0]);
  });
});

const single: TributePlan = { winners: [0, 1], losers: [2, 3], giveCount: 1, returnCount: 1 };
const double: TributePlan = { ...single, giveCount: 2, returnCount: 2 };
const won: TributePlan = { winners: [0], losers: [1, 2, 3], giveCount: 2, returnCount: 6 };
const lost: TributePlan = { winners: [2, 0, 1], losers: [3], giveCount: 6, returnCount: 2 };

function checkDeck(game: GameEngine) {
  const pool = [...game.tribute!.gifts, ...game.tribute!.returns].filter(item => item.to === null);
  const all = [...seats.flatMap(s => game.getHand(s)), ...pool.map(p => p.card)];
  expect(all.map(key).sort((a, b) => a - b)).toEqual(deck);
}

describe('新一局贡牌、还贡与选牌', () => {
  it.each([single, double, won, lost])('全程守恒，按序分配，每人收回 13 张 %j', plan => {
    const initial = start('tribute').game;
    const { game, events } = start('tribute', plan);
    const expected = plan.losers.flatMap(from =>
      initial.getHand(from).slice(-plan.giveCount).map(card => ({ card, from })))
      .sort((a, b) => key(b.card) - key(a.card));
    expect(game.tribute!.gifts).toEqual(expected.map((gift, i) => ({
      ...gift, to: plan === lost ? null : plan.winners[i % plan.winners.length],
    })));
    expect(game.phase).toBe('tribute');
    expect(() => game.call(0, 0, 1)).toThrow();
    expect(() => game.play(0, [])).toThrow();
    expect(() => game.pass(0)).toThrow();
    checkDeck(game);
    game.advanceTribute();

    if (plan === lost) {
      for (const seat of [...plan.winners, ...plan.winners]) {
        const { gifts, actors, stage } = game.tribute!;
        expect(stage).toBe('take');
        expect(actors).toEqual([seat]);
        const item = gifts.filter(item => item.to === null).at(-1)!;
        expect(() => game.exchangeCards(3, 'take', [item.card])).toThrow();
        game.exchangeCards(seat, 'take', [item.card]);
        expect(game.getHand(seat)).toContainEqual(item.card);
        checkDeck(game);
      }
    }

    expect(game.tribute!.stage).toBe('return');
    expect(game.tribute!.actors).toEqual(plan.winners);
    for (const seat of [...plan.winners].reverse()) {
      // 可将刚收到的贡牌全部还回。
      const received = game.tribute!.gifts.filter(item => item.to === seat).map(item => item.card);
      expect(received).toHaveLength(plan.returnCount);
      game.exchangeCards(seat, 'return', received);
      expect(() => game.exchangeCards(seat, 'return', received)).toThrow();
      checkDeck(game);
    }

    if (plan !== lost) {
      const order = [...new Set(expected.map(e => e.from))];
      for (let i = 0; i < expected.length; i++) {
        const seat = order[i % order.length];
        const { actors, stage, returns } = game.tribute!;
        expect(actors).toEqual([seat]);
        expect(stage).toBe('pick');
        const card = returns.find(item => item.to === null)!.card;
        expect(() => game.exchangeCards((seat + 1) % 4, 'pick', [card])).toThrow();
        if (i > 0) expect(() => game.exchangeCards(seat, 'pick', [returns[0].card])).toThrow();
        game.exchangeCards(seat, 'pick', [card]);
        expect(game.getHand(seat)).toContainEqual(card);
        checkDeck(game);
      }
    }
    expect(game.tribute!.stage).toBe('done');
    expect(game.tribute!.returns.every(item => item.to !== null)).toBe(true);
    expect(game.getCardCounts()).toEqual([13, 13, 13, 13]);
    expect(events).not.toContain('game:call-request');
    game.advanceTribute();
    expect(game.phase).toBe('calling');
    expect(game.currentSeat).toBe(initial.currentSeat);
    game.call(game.currentSeat, 0, 1);
    expect(game.phase).toBe('playing');
    game.play(game.currentSeat, [{ r: 0, s: 0 }]);
  });

  it('禁止越权、错张数、重复、他人牌及方块4，失败不改变手牌或换牌进度，托管可完成', () => {
    const holder = start('tribute').game.currentSeat;
    const plan = { ...won, winners: [holder], losers: seats.filter(s => s !== holder) };
    const { game } = start('tribute', plan);
    game.advanceTribute();
    const hand = game.getHand(holder);
    const state = game.tribute;
    const other = plan.losers[0];
    expect(hand).toHaveLength(19);
    expect(() => game.exchangeCards(other, 'return', hand.slice(1, 7))).toThrow();
    expect(() => game.exchangeCards(holder, 'return', hand.slice(0, 6))).toThrow('不能还贡方块4');
    expect(() => game.exchangeCards(holder, 'return', hand.slice(1, 6))).toThrow();
    expect(() => game.exchangeCards(holder, 'return', Array(6).fill(hand[1]))).toThrow();
    expect(() => game.exchangeCards(holder, 'return', [game.getHand(other)[0], ...hand.slice(1, 6)])).toThrow();
    expect(game.tribute).toEqual(state);
    expect(game.getHand(holder)).toEqual(hand);
    for (let i = 0; i < 7; i++) game.autoExchange(game.tribute!.actors[0]);
    expect(game.tribute!.stage).toBe('done');
    checkDeck(game);
    expect(game.getHand(holder)[0]).toEqual({ r: 0, s: 0 });
  });
});
