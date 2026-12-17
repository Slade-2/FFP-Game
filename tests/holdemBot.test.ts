import { describe, expect, it } from 'vitest';
import { HoldemTournament, scoreHumans } from '../server/holdem';
import { chooseHoldemMove } from '../server/holdemBot';

function cards(input: string) {
  return input.split(' ').map(([rank, suit]) => ({ r: '456789TJQKA23'.indexOf(rank), s: 'dchs'.indexOf(suit) }));
}

function view(hole: string, call: number, board?: string) {
  const table = new HoldemTournament([0, 1].map(seat => ({ seat, nickname: String(seat) })), 0);
  const snapshot = table.snapshot(table.hand.actor!, 0);
  const me = snapshot.players.find(p => p.seat === snapshot.actor)!;
  me.cards = cards(hole);
  if (board) snapshot.board = cards(board);
  Object.assign(me, { chips: 1500, bet: 0 });
  snapshot.options = { call, minRaise: Math.max(20, call * 2), maxRaise: 1500, canRaise: true, canAllIn: true };
  snapshot.pots = [Math.max(30, call + 20)];
  return snapshot;
}

describe('德州机器人', () => {
  it('按手牌强度、跟注成本、筹码深度和加注权选择动作', () => {
    const decide = (hole: string, call: number, roll = 0.5) => chooseHoldemMove(view(hole, call), () => roll);
    expect(decide('7s 2d', 500)).toEqual({ action: 'fold' });
    expect(decide('7s 2d', 0)).toEqual({ action: 'check' });
    expect(decide('Qs Td', 20)).toEqual({ action: 'call' });
    expect(decide('As Ah', 20)).toEqual({ action: 'raise', amount: 63 });
    expect(decide('As Ah', 1000)).toEqual({ action: 'allin' });
    const capped = view('As Ah', 10);
    capped.options!.canAllIn = capped.options!.canRaise = false;
    expect(chooseHoldemMove(capped, () => 0.01)).toEqual({ action: 'call' });
  });

  it('只读取本人底牌和公共信息，未知牌由标准牌组取样，不读取对手底牌', () => {
    const state = view('As Ks', 1000, 'Qs Js Ts 4h 5d');
    const other = state.players.find(p => p.seat !== state.actor)!;
    expect(other.cards).toEqual([]);
    Object.defineProperty(other, 'cards', { get() { throw Error('读了别人的底牌'); } });
    expect(chooseHoldemMove(state, () => 0.45)).toEqual({ action: 'allin' });
    state.players.find(p => p.seat === state.actor)!.cards = cards('2d 7h');
    let seed = 123;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    expect(chooseHoldemMove(state, random)).toEqual({ action: 'fold' });
  });

  it('机器人占据冠军或并列位时只按真人相对顺位计分，只有一名真人时得零分', () => {
    const order = [1, 2, 3, 3, 3, 6].map((rank, seat) => ({
      rank, seat, nickname: String(seat), scoreChange: 999, isBot: [0, 3].includes(seat),
    }));
    const scored = scoreHumans(order);
    expect(scored.map(p => p.rank)).toEqual([1, 2, 3, 3, 3, 6]);
    expect(scored.map(p => p.humanRank)).toEqual([undefined, 1, 2, undefined, 2, 4]);
    expect(scored.map(p => p.scoreChange)).toEqual([0, 6, 0, 0, 0, -6]);
    expect(scoreHumans(order.slice(0, 2)).map(p => p.scoreChange)).toEqual([0, 0]);
  });
});
