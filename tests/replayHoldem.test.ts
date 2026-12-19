import { describe, expect, it, vi } from 'vitest';
import { GameDatabase } from '../server/db';
import { HoldemTournament, scoreHumans, type TournamentResult } from '../server/holdem';
import { chooseHoldemMove } from '../server/holdemBot';
import { HoldemHand, type HoldemAction } from '../server/holdemHand';
import * as rules from '../server/holdemRules';
import { LEVEL_MS } from '../server/holdemRules';
import {
  HoldemReplayRecorder,
  type HoldemReplayFrame,
  type ReplayArchiveInput,
} from '../server/replay';

function deck(input: string) {
  return input.split(' ').map(([r, s]) => ({ r: '456789TJQKA23'.indexOf(r), s: 'dchs'.indexOf(s) }));
}

function decodeHoldemFrames(archive: ReplayArchiveInput, owner = 'h0'): HoldemReplayFrame[] {
  const db = new GameDatabase(':memory:');
  for (const m of archive.members) {
    db.getOrCreatePlayer(m.owner, 'P' + m.seat);
  }
  const res = db.archiveReplay(archive);
  expect(res.ok).toBe(true);
  // 整场锦标赛只占一个名额
  expect(db.listReplays(owner)).toHaveLength(1);
  const detail = db.getReplayDetail(owner, archive.meta.replayId);
  expect(detail.status).toBe('ok');
  const frames: HoldemReplayFrame[] = [];
  if (detail.status === 'ok') {
    for (const chunk of detail.detail.chunks) {
      const ch = db.getReplayChunk(owner, archive.meta.replayId, chunk.part);
      expect(ch.status).toBe('ok');
      if (ch.status === 'ok') frames.push(...(ch.chunk.frames as HoldemReplayFrame[]));
    }
  }
  db.close();
  return frames;
}

describe('阶段 3：德州单手观察点、整场目录与验收牌例', () => {
  it('第 2 节固定牌例（1000/50/100/200 三池退筹）逐步精确还原', () => {
    const seats = [0, 1, 2, 3].map(seat => ({ seat, nickname: `玩家${seat}`, isBot: false }));
    const recorder = new HoldemReplayRecorder({
      roomId: '3001',
      roomKind: 'normal',
      scored: false,
      seats,
      humans: seats.map(s => ({ owner: `h${s.seat}`, seat: s.seat })),
      startedAt: 1_700_000_000_000,
    });

    const hand = new HoldemHand(
      [1000, 50, 100, 200].map((chips, seat) => ({ seat, chips })),
      0,
      20,
      deck('Ad Kd Qd Jd Ac Kc Qc Jc 4h 2d 3c 7h 5c 9s 6c Td'),
      recorder.handObserver(1, 1, []),
    );
    // 非法行动不产生额外步骤
    expect(() => hand.act(0, 'fold')).toThrow();
    hand.act(3, 'allin', undefined, 'human');
    hand.act(0, 'allin', undefined, 'bot');
    hand.act(1, 'call', undefined, 'human');
    hand.act(2, 'allin', undefined, 'human');

    const overResult: TournamentResult = [
      { seat: 0, nickname: '玩家0', rank: 1, scoreChange: 6 },
      { seat: 1, nickname: '玩家1', rank: 2, scoreChange: 2 },
      { seat: 3, nickname: '玩家3', rank: 3, scoreChange: -2 },
      { seat: 2, nickname: '玩家2', rank: 4, scoreChange: -6 },
    ];
    recorder.recordTournamentOver(overResult, 1_700_000_010_000);
    const archive = recorder.seal(null)!;
    const frames = decodeHoldemFrames(archive);

    // 精确校验每一步（共 11 步：0 deal, 1 blinds, 2 s3 allin, 3 s0 allin, 4 s1 call->allin, 5 s2 allin, 6 flop, 7 turn, 8 river, 9 hand-result, 10 tournament-over）
    expect(frames).toHaveLength(11);
    expect(frames.map(f => f.action)).toEqual([
      'deal', 'blinds', 'allin', 'allin', 'call', 'allin', 'street', 'street', 'street', 'hand-result', 'tournament-over',
    ]);

    // Frame 0: 发完底牌，未扣盲
    expect(frames[0].board).toEqual([]);
    expect(frames[0].pots).toEqual([]);
    expect(frames[0].players.map(p => p.chips)).toEqual([1000, 50, 100, 200]);
    expect(frames[0].players.every(p => p.cards.length === 2)).toBe(true);
    expect(frames[0].nextActors).toEqual([]);

    // Frame 1: 两盲扣款，行动席为 3
    expect(frames[1].params).toMatchObject({
      smallSeat: 1, smallPosted: 10, bigSeat: 2, bigPosted: 20, nominalSmall: 10, nominalBig: 20,
    });
    expect(frames[1].players.map(p => p.chips)).toEqual([1000, 40, 80, 200]);
    expect(frames[1].nextActors).toEqual([3]);

    // Frame 2: 3 号全下 200
    expect(frames[2].actorSeat).toBe(3);
    expect(frames[2].source).toBe('human');
    expect(frames[2].params).toMatchObject({ payment: 200, betAfter: 200, allIn: true, calledAllIn: false });
    expect(frames[2].nextActors).toEqual([0]);

    // Frame 3: 0 号机器人全下 1000
    expect(frames[3].actorSeat).toBe(0);
    expect(frames[3].source).toBe('bot');
    expect(frames[3].params).toMatchObject({ payment: 1000, betAfter: 1000, allIn: true });
    expect(frames[3].nextActors).toEqual([1]);

    // Frame 4: 1 号跟注至全下（40 -> 50），此时 2 号仍有 80，桌面无公共牌
    expect(frames[4].actorSeat).toBe(1);
    expect(frames[4].params).toMatchObject({
      requestedAction: 'call',
      effectiveAction: 'allin',
      payment: 40,
      betAfter: 50,
      allIn: true,
      calledAllIn: true,
    });
    expect(frames[4].pots).toEqual([170, 300, 800]);
    expect(frames[4].players[2].chips).toBe(80);
    expect(frames[4].board).toEqual([]);
    expect(frames[4].nextActors).toEqual([2]);

    // Frame 5: 2 号补入 80 至 100 全下，行动席为空（准备自动发公共牌）
    expect(frames[5].actorSeat).toBe(2);
    expect(frames[5].params).toMatchObject({ payment: 80, betAfter: 100, allIn: true });
    expect(frames[5].players.map(p => p.chips)).toEqual([0, 0, 0, 0]);
    expect(frames[5].board).toEqual([]);
    expect(frames[5].nextActors).toEqual([]);

    // Frame 6, 7, 8: 翻牌 3 张 -> 转牌 4 张 -> 河牌 5 张，均为 autoRunout 且无等待行动席
    expect(frames[6]).toMatchObject({ street: 'flop', actor: null, nextActors: [], params: { autoRunout: true } });
    expect(frames[6].board).toHaveLength(3);
    expect(frames[7]).toMatchObject({ street: 'turn', actor: null, nextActors: [], params: { autoRunout: true } });
    expect(frames[7].board).toHaveLength(4);
    expect(frames[8]).toMatchObject({ street: 'river', actor: null, nextActors: [], params: { autoRunout: true } });
    expect(frames[8].board).toHaveLength(5);

    // Frame 9: 退回 0 号席 800，三池依次派出 200、150、200，结余 800、200、150、200
    expect(frames[9].handResult).toEqual({
      showdown: true,
      refund: { seat: 0, amount: 800 },
      awards: [
        { hand: '一对', amount: 200, winners: [{ seat: 1, amount: 200 }] },
        { hand: '一对', amount: 150, winners: [{ seat: 2, amount: 150 }] },
        { hand: '一对', amount: 200, winners: [{ seat: 3, amount: 200 }] },
      ],
    });
    expect(frames[9].players.map(p => p.chips)).toEqual([800, 200, 150, 200]);
    // 筹码守恒
    expect(frames[9].players.reduce((sum, p) => sum + p.chips, 0)).toBe(1350);
  });

  it('短盲构造期间直接自动跑完结算与升盲淘汰均能完整录制', () => {
    const entrants = [0, 4].map(seat => ({ seat, nickname: `玩家${seat}` }));
    const recorder = new HoldemReplayRecorder({
      roomId: '3002',
      roomKind: 'normal',
      scored: false,
      seats: entrants.map(e => ({ ...e, isBot: false })),
      humans: entrants.map(e => ({ owner: `h${e.seat}`, seat: e.seat })),
      startedAt: 0,
    });
    const game = new HoldemTournament(entrants, 0, recorder.tournamentObserver());
    // 第 1 手超时弃牌
    game.tick(game.deadline);
    // 跳至第 15 级（2000/4000），双盲耗尽筹码构造期间直接自动跑完并淘汰
    const now = 14 * LEVEL_MS;
    const shuffle = vi.spyOn(rules, 'shuffleDeck').mockReturnValueOnce(
      deck('Kd Ad Kc Ac 4h 2d 3c 7h 5c 9s 6c Td'),
    );
    game.tick(now);
    shuffle.mockRestore();
    const finalOrder = game.tick(game.deadline)!;
    expect(finalOrder).toHaveLength(2);
    recorder.recordTournamentOver(scoreHumans(finalOrder), game.deadline);

    const archive = recorder.seal(null)!;
    const frames = decodeHoldemFrames(archive, 'h0');
    const hand1 = frames.filter(f => f.handNumber === 1);
    const hand2 = frames.filter(f => f.handNumber === 2 && f.action !== 'tournament-over');

    // 第 1 手：超时弃牌收池，无公共牌，双方底牌均记录
    expect(hand1.some(f => f.action === 'fold' && f.source === 'timeout')).toBe(true);
    const h1Result = hand1.find(f => f.action === 'hand-result')!;
    expect(h1Result.board).toEqual([]);
    expect(h1Result.handResult?.showdown).toBe(false);
    expect(h1Result.players.every(p => p.cards.length === 2)).toBe(true);

    // 第 2 手：deal -> blinds (2000/4000 标称，实际扣款 <=1500) -> flop -> turn -> river -> hand-result
    expect(hand2.map(f => f.action)).toEqual(['deal', 'blinds', 'street', 'street', 'street', 'hand-result']);
    expect(hand2[0].level).toBe(15);
    expect(hand2[1].nextActors).toEqual([]);
    expect(hand2[1].params?.nominalBig).toBe(4000);
    expect(hand2[1].params?.bigPosted).toBeLessThanOrEqual(1500);
    const h2Result = hand2[hand2.length - 1];
    expect(h2Result.players.reduce((sum, p) => sum + p.chips, 0)).toBe(3000);
    expect(h2Result.params?.eliminated).toHaveLength(1);

    const overFrame = frames[frames.length - 1];
    expect(overFrame.action).toBe('tournament-over');
    expect(overFrame.tournamentResult).toEqual(scoreHumans(finalOrder));
  });

  it('覆盖空座、短全下、跨街、平分余筹、并列淘汰与机器人夺冠', () => {
    // 场景 A：单手平分余筹（按钮左侧首家多得 1 筹码）
    const splitRecorder = new HoldemReplayRecorder({
      roomId: '3003',
      roomKind: 'normal',
      scored: false,
      seats: [0, 2, 5].map(seat => ({ seat, nickname: `P${seat}`, isBot: false })),
      humans: [{ owner: 'h0', seat: 0 }],
      startedAt: 0,
    });
    // 公共牌为杂色大顺子 Tc-Jd-Qh-Ks-As，使未弃牌者平分底池
    const splitHand = new HoldemHand(
      [{ seat: 0, chips: 100 }, { seat: 2, chips: 100 }, { seat: 5, chips: 100 }],
      0,
      20,
      deck('4d 4c 4h 5d 5c 5h 6s Tc Jd Qh 7s Ks 8s As'),
      splitRecorder.handObserver(1, 1, []),
    );
    splitHand.act(0, 'fold');
    splitHand.act(2, 'raise', 45);
    splitHand.act(5, 'call');
    for (let s = 0; s < 3; s++) {
      splitHand.act(2, 'check');
      splitHand.act(5, 'check');
    }
    expect(splitHand.result?.showdown).toBe(true);
    expect(splitHand.result?.awards[0].winners).toHaveLength(2);
    splitRecorder.recordTournamentOver([
      { seat: 0, nickname: 'P0', rank: 3, scoreChange: -4 },
      { seat: 2, nickname: 'P2', rank: 1, scoreChange: 4 },
      { seat: 5, nickname: 'P5', rank: 2, scoreChange: 0 },
    ], 1000);
    const splitFrames = decodeHoldemFrames(splitRecorder.seal(null)!, 'h0');
    // 跨街时每条普通街都有非空 nextActors（非 autoRunout）
    const streetFrames = splitFrames.filter(f => f.action === 'street');
    expect(streetFrames).toHaveLength(3);
    expect(streetFrames.every(f => f.params?.autoRunout === false && f.nextActors.length === 1)).toBe(true);
    // 奇数底池平分余筹 + 短全下验证
    const oddRecorder = new HoldemReplayRecorder({
      roomId: '3004',
      roomKind: 'normal',
      scored: false,
      seats: [0, 2, 5].map(seat => ({ seat, nickname: `P${seat}`, isBot: false })),
      humans: [{ owner: 'h0', seat: 0 }],
      startedAt: 0,
    });
    const oddHand = new HoldemHand(
      [{ seat: 0, chips: 100 }, { seat: 2, chips: 100 }, { seat: 5, chips: 100 }],
      0,
      10,
      deck('4d 4c 4h 5d 5c 5h 6s Tc Jd Qh 7s Ks 8s As'),
      oddRecorder.handObserver(1, 1, []),
    );
    // button=0, sb=2 (5), bb=5 (10). 0 calls 10 -> pot 25? Wait: 2 folds (leaves 5 dead!), 0 & 5 split 25 -> 13 and 12!
    oddHand.act(0, 'call');
    oddHand.act(2, 'fold');
    oddHand.act(5, 'check');
    for (let s = 0; s < 3; s++) {
      oddHand.act(5, 'check');
      oddHand.act(0, 'check');
    }
    expect(oddHand.result?.awards[0].amount).toBe(25);
    expect(oddHand.result?.awards[0].winners).toEqual([
      { seat: 5, amount: 13 },
      { seat: 0, amount: 12 },
    ]);
    oddRecorder.recordTournamentOver([
      { seat: 0, nickname: 'P0', rank: 1, scoreChange: 4 },
      { seat: 2, nickname: 'P2', rank: 3, scoreChange: -4 },
      { seat: 5, nickname: 'P5', rank: 2, scoreChange: 0 },
    ], 1000);
    const oddFrames = decodeHoldemFrames(oddRecorder.seal(null)!, 'h0');
    const oddResult = oddFrames.find(f => f.action === 'hand-result')!;
    expect(oddResult.handResult?.awards[0].winners).toEqual([{ seat: 5, amount: 13 }, { seat: 0, amount: 12 }]);
    expect(oddResult.players.reduce((sum, p) => sum + p.chips, 0)).toBe(300);

    // 场景 A2：短全下（110 筹码短全下，不重开已行动者加注权，随后正常进入翻牌）
    const shortRecorder = new HoldemReplayRecorder({
      roomId: '3007',
      roomKind: 'normal',
      scored: false,
      seats: [0, 1, 2, 3].map(seat => ({ seat, nickname: `S${seat}`, isBot: false })),
      humans: [{ owner: 'h0', seat: 0 }],
      startedAt: 0,
    });
    const shortHand = new HoldemHand(
      [1500, 110, 1500, 1500].map((chips, seat) => ({ seat, chips })),
      0,
      20,
      undefined,
      shortRecorder.handObserver(1, 1, []),
    );
    shortHand.act(3, 'raise', 80);
    shortHand.act(0, 'call');
    shortHand.act(1, 'allin');
    shortHand.act(2, 'call');
    shortHand.act(3, 'call');
    shortHand.act(0, 'fold');
    expect(shortHand.street).toBe('flop');
    expect(shortHand.actor).toBe(2);
    shortHand.act(2, 'check');
    shortHand.act(3, 'check');
    shortHand.act(2, 'check');
    shortHand.act(3, 'check');
    shortHand.act(2, 'check');
    shortHand.act(3, 'check');
    shortRecorder.recordTournamentOver([
      { seat: 0, nickname: 'S0', rank: 4, scoreChange: -6 },
      { seat: 1, nickname: 'S1', rank: 1, scoreChange: 6 },
      { seat: 2, nickname: 'S2', rank: 2, scoreChange: 2 },
      { seat: 3, nickname: 'S3', rank: 3, scoreChange: -2 },
    ], 1000);
    const shortFrames = decodeHoldemFrames(shortRecorder.seal(null)!, 'h0');
    const shortAllin = shortFrames.find(f => f.action === 'allin' && f.actorSeat === 1)!;
    expect(shortAllin.params).toMatchObject({ payment: 100, betAfter: 110, allIn: true });
    expect(shortAllin.nextActors).toEqual([2]);
    const shortFlop = shortFrames.find(f => f.action === 'street' && f.street === 'flop')!;
    expect(shortFlop.nextActors).toEqual([2]);
    expect(shortFlop.params?.autoRunout).toBe(false);

    // 场景 B：空座 [0, 2, 5] 三人锦标赛，机器人夺冠 + 两人并列淘汰
    const botEntrants = [
      { seat: 0, nickname: '真人甲', isBot: false },
      { seat: 2, nickname: 'AI·金宝', isBot: true },
      { seat: 5, nickname: '真人乙', isBot: false },
    ];
    const tieRecorder = new HoldemReplayRecorder({
      roomId: '3005',
      roomKind: 'normal',
      scored: false,
      seats: botEntrants,
      humans: [
        { owner: 'h0', seat: 0 },
        { owner: 'h5', seat: 5 },
      ],
      startedAt: 0,
    });
    // 让座位 2（AI·金宝）拿到一对 A 赢走全部筹码，座位 0 和 5 同手全下并列第 2
    const shuffle = vi.spyOn(rules, 'shuffleDeck').mockReturnValueOnce(
      deck('Kd Ad Qd Kc Ac Qc 4h 2d 3c 7h 5c 9s 6c Td'),
    );
    const t = new HoldemTournament(
      botEntrants.map(({ seat, nickname }) => ({ seat, nickname })),
      0,
      tieRecorder.tournamentObserver(),
    );
    shuffle.mockRestore();
    // 谁拿到 Ad/Ac 取决于随机庄家，查出实际持 AA 的席位标记为机器人以覆盖机器人夺冠口径
    const aaSeat = t.hand.players.find(p => p.cards.every(c => c.r === 10))!.seat;
    let now = 1;
    while (t.hand.actor !== null) {
      const actor = t.hand.actor;
      t.act(actor, t.turnId, 'allin', undefined, now++, actor === aaSeat ? 'bot' : 'human');
    }
    const rawOrder = t.tick(t.deadline)!;
    const scoredOrder = scoreHumans(rawOrder.map(r => (r.seat === aaSeat ? { ...r, isBot: true } : r)));
    tieRecorder.recordTournamentOver(scoredOrder, t.deadline);
    const tieFrames = decodeHoldemFrames(tieRecorder.seal(null)!, 'h0');
    const elimNode = tieFrames.find(f => f.action === 'hand-result')!;
    expect(elimNode.params?.eliminated).toHaveLength(2);
    expect(elimNode.params?.eliminated?.every(e => e.rank === 2)).toBe(true);
    expect(tieFrames[tieFrames.length - 1].tournamentResult).toEqual(scoredOrder);
    expect(scoredOrder.find(r => r.seat === aaSeat)?.isBot).toBe(true);
    expect(scoredOrder.find(r => r.seat === aaSeat)?.rank).toBe(1);
    expect(scoredOrder.filter(r => !r.isBot).every(r => r.humanRank === 1 && r.scoreChange === 0)).toBe(true);
  });

  it('六人完整机器人锦标赛：多手筹码全程守恒、淘汰席位底牌清空且保留名次、整场仅占 1 局额度', () => {
    const seats = [0, 1, 2, 3, 4, 5].map(seat => ({ seat, nickname: `席${seat}`, isBot: seat > 0 }));
    const recorder = new HoldemReplayRecorder({
      roomId: '3006',
      roomKind: 'normal',
      scored: false,
      seats,
      humans: [{ owner: 'h0', seat: 0 }],
      startedAt: 0,
    });
    const t = new HoldemTournament(
      seats.map(({ seat, nickname }) => ({ seat, nickname })),
      0,
      recorder.tournamentObserver(),
    );
    let now = 0;
    let order: TournamentResult | null = null;
    for (let guard = 0; guard < 10_000 && !order; guard++) {
      if (t.hand.result) {
        now = t.deadline;
        order = t.tick(now);
      } else {
        const actor = t.hand.actor!;
        now += 1500;
        const move = chooseHoldemMove(t.snapshot(actor, now));
        t.act(actor, t.turnId, move.action, move.amount, now, actor === 0 ? 'human' : 'bot');
      }
    }
    expect(order).not.toBeNull();
    const final = scoreHumans(order!.map(r => (r.seat > 0 ? { ...r, isBot: true } : r)));
    recorder.recordTournamentOver(final, now);
    const archive = recorder.seal(null)!;
    const frames = decodeHoldemFrames(archive, 'h0');

    const handResults = frames.filter(f => f.action === 'hand-result');
    expect(handResults.length).toBeGreaterThanOrEqual(1);
    for (const hr of handResults) {
      expect(hr.players.reduce((sum, p) => sum + p.chips, 0)).toBe(6 * 1500);
    }
    // 检查后续手中已淘汰席位保持名次且底牌为空
    const deals = frames.filter(f => f.action === 'deal');
    for (const d of deals) {
      for (const p of d.players) {
        if (p.rank !== null) {
          expect(p.cards).toEqual([]);
          expect(p.chips).toBe(0);
        } else {
          expect(p.cards).toHaveLength(2);
        }
      }
    }
    // 步号严格连续且末帧与 holdem:over 一致
    expect(frames.map(f => f.seq)).toEqual(frames.map((_, i) => i));
    expect(frames[frames.length - 1].tournamentResult).toEqual(final);
  });
});
