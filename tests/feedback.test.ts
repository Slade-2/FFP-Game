import { describe, expect, it } from 'vitest';
import { playNames } from '../client/src/cards';
import { chatFlight, findChatLane } from '../client/src/danmaku';
import { createBigPlayEffect, diffHoldemState, getPlayEffect } from '../client/src/experience';
import { chipCount, chipMoves, chipPath } from '../client/src/holdemChips';
import { HoldemTournament, type HoldemState } from '../server/holdem';
import { HoldemHand } from '../server/holdemHand';

function box(left: number, top: number, width: number, height: number) {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

describe('房间弹幕', () => {
  it('优先选中线，按可视区域避让手牌、操作区和公共牌', () => {
    const screen = box(0, 0, 390, 844);
    const hand = box(0, 680, 390, 164);
    expect(findChatLane(screen, [hand], 26)).toEqual({ left: 0, top: 409, width: 390 });
    const board = box(10, 340, 370, 150);
    expect(findChatLane(screen, [board, hand], 26)).toEqual({ left: 0, top: 490, width: 390 });
    expect(findChatLane(box(0, 90, 390, 210), [box(0, 90, 390, 210)], 26)).toBeNull();
  });

  it('横屏中央被占用时能在两边的空位飘过，重叠禁区不留下虚假的通道', () => {
    const screen = box(0, 0, 844, 390);
    const blocked = [box(560, 0, 284, 390), box(230, 0, 400, 390), box(0, 0, 12, 390)];
    expect(findChatLane(screen, blocked, 26)).toEqual({ left: 12, top: 182, width: 218 });
  });

  it('长消息以相同像素速度完整出屏，连续短消息排在前一条尾部以后', () => {
    const long = chatFlight(360, 1400);
    const next = chatFlight(360, 80, long.start + 1400);
    expect(long.duration).toBeGreaterThan(chatFlight(360, 80).duration);
    expect(next.start).toBeGreaterThan(long.start + 1400);
    const pos = (flight: typeof long, width: number, ms: number) =>
      flight.start - ms / flight.duration * (flight.start + width);
    for (const ms of [0, 3000, long.duration]) {
      expect(pos(next, 80, ms)).toBeGreaterThan(pos(long, 1400, ms) + 1400);
    }
    expect(pos(long, 1400, long.duration)).toBe(-1400);
    expect(chatFlight(640, 1400, undefined, -200).start).toBe(-200);
    expect(chatFlight(348, 240, 660, 620).start).toBe(684);
  });

  it('宽屏限制滚动速度，键盘占满画面时等到可视区域足够再显示', () => {
    const long = chatFlight(2000, 1300);
    expect((long.start + 1300) / long.duration * 1000).toBeCloseTo(155, 8);
    expect(findChatLane(box(0, 168, 390, 25), [], 26)).toBeNull();
    expect(findChatLane(box(0, 168, 390, 26), [], 26)).toEqual({ left: 0, top: 168, width: 390 });
  });
});

describe('各玩法牌型名称', () => {
  it.each([
    ['FULL_HOUSE', '葫芦', '葫芦'], ['FLUSH', '清一色', '同花'], ['FOUR_WITH_ONE', '炸弹', '四条'],
    ['STRAIGHT_FLUSH', '同花顺', '同花顺'],
  ])('%s 的出牌标签与特效使用 %s，德州仍用 %s', (type, label, holdem) => {
    expect(playNames[type]).toBe(label);
    expect(createBigPlayEffect(type)?.title).toBe(label);
    expect(createBigPlayEffect(holdem)?.title).toBe(holdem);
    expect(getPlayEffect(type).sfx).toBe(getPlayEffect(holdem).sfx);
  });

  it('德州九种标准名称保持原样，四张和五张的炸弹仍然区分', () => {
    const names = ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺'];
    expect(names.map(name => getPlayEffect(name).label)).toEqual(names);
    expect(getPlayEffect('FOUR').label).toBe('四张');
    expect(getPlayEffect('FOUR_WITH_ONE').label).toBe('炸弹');
  });
});

function tournament(chips: number[], cards?: string) {
  const players = chips.map((n, seat) => ({ seat, chips: n, nickname: '玩家' + seat }));
  const game = new HoldemTournament(players, 0);
  const deck = cards?.split(' ').map(([r, s]) => ({ r: '456789TJQKA23'.indexOf(r), s: 'dchs'.indexOf(s) }));
  game.hand = new HoldemHand(players, 0, 20, deck);
  return game;
}

function moves(prev: HoldemState | null, next: HoldemState, seat = 0, fresh = false) {
  return diffHoldemState(prev, next, seat, fresh).flatMap(event => chipMoves(event, next));
}

describe('德州筹码流向', () => {
  it('首次开局和下一手各推入两盲，入房重放和重复快照都不飞筹码', () => {
    const game = tournament([1500, 1500]);
    const first = structuredClone(game.snapshot(0, 0));
    expect(moves(null, first, 0, true)).toEqual([
      { kind: 'blind', seat: 0, amount: 10, pot: 0 }, { kind: 'blind', seat: 1, amount: 20, pot: 0 },
    ]);
    expect(moves(null, first)).toEqual([]);
    expect(moves(first, first)).toEqual([]);
    game.act(0, game.turnId, 'fold', undefined, 1);
    const result = game.snapshot(0, 2);
    expect(moves(first, result)).toEqual([
      { kind: 'award', seat: 1, amount: 20, pot: 0 }, { kind: 'refund', seat: 1, amount: 10, pot: 0 },
    ]);
    expect(moves(result, result)).toEqual([]);
    expect(moves(null, result)).toEqual([]);
    game.tick(game.deadline);
    expect(moves(result, game.snapshot(0, game.deadline))).toEqual([
      { kind: 'blind', seat: 1, amount: 10, pot: 0 }, { kind: 'blind', seat: 0, amount: 20, pot: 0 },
    ]);
  });

  it('跟注、加注和跨街只飞本次投入，过牌没有筹码', () => {
    const game = tournament([1500, 1500]);
    let prev = structuredClone(game.snapshot(0, 0));
    function act(action: 'call' | 'raise' | 'check', amount?: number) {
      game.act(game.hand.actor!, game.turnId, action, amount, 1);
      const next = structuredClone(game.snapshot(0, 1));
      const changes = moves(prev, next);
      prev = next;
      return changes;
    }
    expect(act('call')).toEqual([{ kind: 'bet', seat: 0, amount: 10, pot: 0 }]);
    expect(act('raise', 120)).toEqual([{ kind: 'bet', seat: 1, amount: 100, pot: 0 }]);
    expect(act('call')).toEqual([{ kind: 'bet', seat: 0, amount: 100, pot: 0 }]);
    expect(prev.street).toBe('flop');
    expect(act('check')).toEqual([]);
    expect(act('raise', 80)).toEqual([{ kind: 'bet', seat: 0, amount: 80, pot: 0 }]);
  });

  it('最后的全下同时收池时仍先投入，主池、边池、退回各自保留去向，四个视角一致', () => {
    const game = tournament([1000, 50, 100, 200], 'Ad Kd Qd Jd Ac Kc Qc Jc 4h 2d 3c 7h 5c 9s 6c Td');
    for (const seat of [3, 0, 1]) game.act(seat, game.turnId, 'allin', undefined, 1);
    const before = [0, 1, 2, 3].map(seat => structuredClone(game.snapshot(seat, 1)));
    game.act(2, game.turnId, 'allin', undefined, 2);
    for (const [seat, prev] of before.entries()) {
      const next = game.snapshot(seat, 2);
      expect(moves(prev, next, seat)).toEqual([
        { kind: 'allin', seat: 2, amount: 80, pot: 0 },
        { kind: 'award', seat: 1, amount: 200, pot: 0 },
        { kind: 'award', seat: 2, amount: 150, pot: 1 },
        { kind: 'award', seat: 3, amount: 200, pot: 2 },
        { kind: 'refund', seat: 0, amount: 800, pot: 2 },
      ]);
    }
  });

  it('公共牌平局按每池每人拆分，同一个座位可从多个池获奖', () => {
    const game = tournament([100, 50, 100], '4d 5d 6d 4h 5h 6h 7c Ts Js Qs 8c Ks 9c As');
    for (const seat of [0, 1]) game.act(seat, game.turnId, 'allin', undefined, 1);
    const prev = structuredClone(game.snapshot(1, 1));
    game.act(2, game.turnId, 'call', undefined, 2);
    expect(moves(prev, game.snapshot(1, 2), 1)).toEqual([
      { kind: 'allin', seat: 2, amount: 80, pot: 0 },
      { kind: 'award', seat: 1, amount: 50, pot: 0 },
      { kind: 'award', seat: 2, amount: 50, pot: 0 },
      { kind: 'award', seat: 0, amount: 50, pot: 0 },
      { kind: 'award', seat: 2, amount: 50, pot: 1 },
      { kind: 'award', seat: 0, amount: 50, pot: 1 },
    ]);
  });

  it('最后一笔普通跟注与平分底池同时结算时，保留完整收支', () => {
    const game = tournament([200, 100], '4d 5d 4h 5h 7c Ts Js Qs 8c Ks 9c As');
    game.act(0, game.turnId, 'raise', 80, 1);
    game.act(1, game.turnId, 'allin', undefined, 2);
    const prev = structuredClone(game.snapshot(0, 2));
    game.act(0, game.turnId, 'call', undefined, 3);
    expect(moves(prev, game.snapshot(0, 3))).toEqual([
      { kind: 'bet', seat: 0, amount: 20, pot: 0 },
      { kind: 'award', seat: 1, amount: 100, pot: 0 },
      { kind: 'award', seat: 0, amount: 100, pot: 0 },
    ]);
  });

  it('新一手短大盲不足额时按实际扣款推入，直接结算也能看到退筹', () => {
    const before = tournament([300, 5]).snapshot(0, 0);
    const next = { ...before, handNumber: 2 };
    const changes = moves(before, next);
    expect(changes.slice(0, 2)).toEqual([
      { kind: 'blind', seat: 0, amount: 10, pot: 0 }, { kind: 'blind', seat: 1, amount: 5, pot: 0 },
    ]);
    expect(changes.at(-1)).toEqual({ kind: 'refund', seat: 0, amount: 5, pot: 0 });
  });

  it('相对大盲增加筹码数并限制上限，从上下座位沿牌列外侧收付', () => {
    expect([10, 20, 80, 400, 9000].map(n => chipCount(n, 20))).toEqual([1, 2, 3, 5, 6]);
    const board = box(40, 290, 300, 88);
    for (const [seat, pot] of [
      [box(75, 570, 230, 75), box(105, 245, 20, 20)],
      [box(100, 60, 180, 50), box(255, 400, 20, 20)],
      [box(350, 300, 120, 70), box(105, 245, 20, 20)],
    ]) {
      const path = chipPath(seat, pot, board);
      expect(path[0].y).toBeGreaterThanOrEqual(seat.top);
      expect(path[0].y).toBeLessThanOrEqual(seat.bottom);
      expect(path.at(-1)).toEqual({ x: pot.left + 10, y: pot.top + 10 });
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i];
        expect(Math.max(a.x, b.x) < board.left || Math.min(a.x, b.x) > board.right
          || Math.max(a.y, b.y) < board.top || Math.min(a.y, b.y) > board.bottom).toBe(true);
      }
    }
  });
});
