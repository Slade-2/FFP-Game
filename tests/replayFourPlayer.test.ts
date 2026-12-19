import { describe, expect, it } from 'vitest';
import { BotBrain } from '../server/bot';
import { GameDatabase } from '../server/db';
import { GameEngine, type GameMode, type TableAction } from '../server/game';
import {
  decodeCards,
  encodeCard,
  encodeCards,
  FourPlayerReplayRecorder,
  type FourPlayerReplayFrame,
  type ReplayArchiveInput,
  type ReplaySource,
} from '../server/replay';
import { findSmallestWinningPlay, type Card } from '../server/rules';
import type { TributePlan, TributeState } from '../server/tribute';

function makeRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function playBotGame(options: {
  mode: GameMode;
  seed: number;
  plan?: TributePlan | null;
  withRecorder: boolean;
  forceSelfCall?: boolean;
  returnOriginalGift?: boolean;
  renameSeatAtStep?: { seat: number; step: number; newName: string };
  sources?: Partial<Record<number, ReplaySource>>;
}) {
  const names = ['甲', '乙', '丙', '丁'];
  const players = [0, 1, 2, 3].map(seat => ({ seat, nickname: names[seat] }));
  const bots = players.map(p => new BotBrain(p.seat, options.mode));
  const rawEvents: { event: string; seat?: number; payload: string }[] = [];

  const recorder = options.withRecorder
    ? new FourPlayerReplayRecorder({
      mode: options.mode,
      roomId: '1001',
      roomKind: 'normal',
      scored: false,
      seats: players.map(p => ({ seat: p.seat, nickname: p.nickname, isBot: options.sources?.[p.seat] === 'bot', score: 10 * p.seat })),
      humans: [{ owner: 'human-0', seat: 0 }],
      startedAt: 1_700_000_000_000,
      getNicknames: () => [...names],
    })
    : null;

  let lead = true;
  let stepCount = 0;
  let engine!: GameEngine;

  // 独立记录每一步应有的权威状态快照（仅记录关键动作后状态以便核对）
  const expectedSnapshots: Array<{
    action: string;
    hands: number[][];
    rankings: number[];
    tableActions?: (TableAction | null)[];
  }> = [];

  engine = new GameEngine(players, options.mode, {
    rng: makeRng(options.seed),
    emit(event, payload, seat) {
      recorder?.onEngineEvent(engine, event, payload, seat);
      rawEvents.push({ event, seat, payload: JSON.stringify(payload) });

      if (event === 'game:start') {
        expectedSnapshots.push({
          action: 'deal',
          hands: [0, 1, 2, 3].map(s => encodeCards(engine.getHand(s))),
          rankings: [],
        });
      } else if (event === 'game:tribute') {
        expectedSnapshots.push({
          action: 'tribute',
          hands: [0, 1, 2, 3].map(s => encodeCards(engine.getHand(s))),
          rankings: [],
        });
      } else if (event === 'game:call-result') {
        bots.forEach(b => b.onCallResult(payload.callerSeat as number, payload.r as number, payload.s as number));
      } else if (event === 'game:team-reveal' && seat !== undefined) {
        bots[seat].onTeamReveal({
          callerSeat: payload.callerSeat as number,
          teammateSeat: payload.teammateSeat as number,
          selfCall: payload.selfCall === true,
        });
      } else if (event === 'game:round-reset') {
        lead = true;
        bots.forEach(b => b.onRoundReset());
      } else if (event === 'game:play') {
        bots.forEach(b => b.onPlay(
          payload.seat as number,
          payload.cards as Card[],
          payload.remaining as number,
          engine.getCardCounts(),
          lead,
        ));
        lead = false;
      } else if (event === 'game:over') {
        const totals = players.map(p => ({
          seat: p.seat,
          nickname: names[p.seat],
          score: 10 * p.seat + (payload.scoreChanges as number[])[p.seat],
        }));
        payload.totals = totals;
        payload.finishedAt = 1_700_000_050_000;
        recorder?.recordOver(payload);
      }
    },
  });

  const withSrc = <T,>(seat: number | undefined, fallback: ReplaySource, fn: () => T): T => {
    const src = seat !== undefined ? (options.sources?.[seat] ?? fallback) : fallback;
    return recorder ? recorder.withSource(src, seat, fn) : fn();
  };

  engine.start(options.plan);

  // 处理换牌阶段
  while (engine.phase === 'tribute') {
    const trib = engine.tribute as TributeState;
    if (trib.stage === 'give' || trib.stage === 'done') {
      withSrc(undefined, 'system', () => engine.advanceTribute());
      continue;
    }
    const actor = trib.actors[0];
    if (trib.stage === 'return' && options.returnOriginalGift) {
      // 尽量把刚收到的贡牌原样还回去（排除方块4）
      const gifted = trib.gifts
        .filter(g => g.to === actor && (g.card.r !== 0 || g.card.s !== 0))
        .map(g => g.card);
      const hand = engine.getHand(actor).filter(c => c.r !== 0 || c.s !== 0);
      const chosen: Card[] = [];
      for (const c of gifted) {
        if (chosen.length < trib.returnCount && hand.some(h => h.r === c.r && h.s === c.s)) {
          chosen.push(c);
        }
      }
      for (const c of hand) {
        if (chosen.length < trib.returnCount && !chosen.some(x => x.r === c.r && x.s === c.s)) {
          chosen.push(c);
        }
      }
      withSrc(actor, 'human', () => engine.exchangeCards(actor, 'return', chosen));
    } else if (options.sources?.[actor] === 'timeout') {
      withSrc(actor, 'timeout', () => engine.autoExchange(actor));
    } else {
      withSrc(actor, 'bot', () => engine.autoExchange(actor));
    }
  }

  // 处理叫牌阶段
  if (engine.phase === 'calling') {
    const seat = engine.currentSeat;
    const hand = engine.getHand(seat);
    let targetCard: Card;
    if (options.forceSelfCall) {
      targetCard = hand.find(c => c.r >= 0 && c.r <= 6 && !(c.r === 0 && c.s === 0)) ?? { r: 1, s: 0 };
    } else {
      targetCard = bots[seat].chooseCall(hand);
    }
    // 先插入一次非法叫牌（方块4）验证不增步
    expect(() => withSrc(seat, 'human', () => engine.call(seat, 0, 0))).toThrow();
    withSrc(seat, 'human', () => engine.call(seat, targetCard.r, targetCard.s));
  }

  // 打牌循环
  while (engine.phase !== 'over') {
    stepCount += 1;
    if (options.renameSeatAtStep && stepCount === options.renameSeatAtStep.step) {
      names[options.renameSeatAtStep.seat] = options.renameSeatAtStep.newName;
    }
    const seat = engine.currentSeat;
    const hand = engine.getHand(seat);
    const counts = engine.getCardCounts();
    const table = engine.currentTable?.cards ?? null;

    // 偶尔测试非法出牌/非法不出不会产生多余帧
    if (stepCount === 2) {
      expect(() => withSrc((seat + 1) % 4, 'human', () => engine.pass((seat + 1) % 4))).toThrow();
      if (!table) {
        expect(() => withSrc(seat, 'human', () => engine.pass(seat))).toThrow();
      }
    }

    const play = table
      ? bots[seat].chooseResponse(hand, table, counts)
      : bots[seat].chooseLead(hand, counts);
    if (play) {
      withSrc(seat, 'human', () => engine.play(seat, play));
    } else if (engine.currentTable) {
      withSrc(seat, 'human', () => engine.pass(seat));
    } else {
      const fallback = findSmallestWinningPlay(hand, null, engine.isFirstPlay)!;
      withSrc(seat, 'timeout', () => engine.play(seat, fallback));
    }
  }

  const sealed = recorder ? recorder.seal(null) : null;
  return { engine, rawEvents, sealed, expectedSnapshots, names };
}

function decodeAllFrames(archive: ReplayArchiveInput): FourPlayerReplayFrame[] {
  const db = new GameDatabase(':memory:');
  db.getOrCreatePlayer('human-0', '甲');
  const res = db.archiveReplay(archive);
  expect(res.ok).toBe(true);
  const detail = db.getReplayDetail('human-0', archive.meta.replayId);
  expect(detail.status).toBe('ok');
  const frames: FourPlayerReplayFrame[] = [];
  if (detail.status === 'ok') {
    for (const chunk of detail.detail.chunks) {
      const c = db.getReplayChunk('human-0', archive.meta.replayId, chunk.part);
      expect(c.status).toBe('ok');
      if (c.status === 'ok') {
        frames.push(...(c.chunk.frames as FourPlayerReplayFrame[]));
      }
    }
  }
  db.close();
  return frames;
}

function assertTributeCardConservation(frame: FourPlayerReplayFrame) {
  expect(frame.tribute).not.toBeNull();
  const t = frame.tribute!;
  const allCards = [
    ...frame.hands.flat(),
    ...t.gifts.filter(g => g.to === null).map(g => g.card),
    ...t.returns.filter(r => r.to === null).map(r => r.card),
  ];
  expect(allCards).toHaveLength(52);
  expect(new Set(allCards).size).toBe(52);
  if (t.stage === 'done') {
    expect(frame.hands.map(h => h.length)).toEqual([13, 13, 13, 13]);
    expect(t.gifts.every(g => g.to !== null)).toBe(true);
    expect(t.returns.every(r => r.to !== null)).toBe(true);
  }
}

describe('阶段 2：四人桌三种玩法采集与完整还原', () => {
  it('有无录制两次对照：打花发牌、动作顺序、原报文与结算完全一致，并还原换领与收官', () => {
    const withoutRec = playBotGame({ mode: 'dahua', seed: 101, withRecorder: false });
    const withRec = playBotGame({ mode: 'dahua', seed: 101, withRecorder: true });

    expect(withRec.rawEvents).toEqual(withoutRec.rawEvents);
    expect(withRec.engine.result).toEqual(withoutRec.engine.result);
    expect(withRec.sealed).not.toBeNull();

    const frames = decodeAllFrames(withRec.sealed!);
    expect(frames[0].action).toBe('deal');
    expect(frames[0].phase).toBe('playing');
    expect(frames[0].isLead).toBe(true);
    expect(frames[0].mustIncludeDiamondFour).toBe(true);
    expect(frames[0].hands.map(h => h.length)).toEqual([13, 13, 13, 13]);
    expect(new Set(frames[0].hands.flat()).size).toBe(52);
    // 方块4 持有人即为首手领出人
    expect(frames[0].hands[frames[0].nextActors[0]]).toContain(0);

    // 覆盖不出与换领
    expect(frames.some(f => f.action === 'pass')).toBe(true);
    expect(frames.some(f => f.action === 'pass' && f.params?.roundReset === true)).toBe(true);
    // 收官倒数第二步为最后一手，末步为结算
    const finalPlayFrame = frames[frames.length - 2];
    const overFrame = frames[frames.length - 1];
    expect(finalPlayFrame.action).toBe('play');
    expect(finalPlayFrame.params?.isFinalPlay).toBe(true);
    expect(finalPlayFrame.nextActors).toEqual([]);
    expect(finalPlayFrame.finalPlay?.cards).toEqual(encodeCards(withRec.engine.result!.lastPlay.cards));

    expect(overFrame.action).toBe('over');
    expect(overFrame.phase).toBe('over');
    expect(overFrame.result).toMatchObject({
      rankings: withRec.engine.result!.rankings,
      rankedCount: 4,
      scoreChanges: withRec.engine.result!.scoreChanges,
      remainingHands: withRec.engine.result!.remainingHands.map(encodeCards),
      lastPlay: {
        seat: withRec.engine.result!.lastPlay.seat,
        cards: encodeCards(withRec.engine.result!.lastPlay.cards),
        type: withRec.engine.result!.lastPlay.type,
      },
    });
    // 步号严格连续
    expect(frames.map(f => f.seq)).toEqual(frames.map((_, i) => i));
    // 校验每次出牌后该座手牌张数严格递减
    for (let i = 1; i < frames.length - 1; i++) {
      const prev = frames[i - 1];
      const curr = frames[i];
      if (curr.action === 'play' && curr.actorSeat !== null) {
        const played = curr.params?.cards ?? [];
        expect(curr.hands[curr.actorSeat].length).toBe(prev.hands[curr.actorSeat].length - played.length);
        for (const c of played) {
          expect(prev.hands[curr.actorSeat]).toContain(c);
          expect(curr.hands[curr.actorSeat]).not.toContain(c);
        }
      }
      expect(curr.cardCounts).toEqual(curr.hands.map(h => h.length));
    }
  });

  it('打朋友覆盖正常叫牌亮出、同队提前结束、独打胜负与重连改名', () => {
    // 寻找出现：正常叫牌亮出、同队提前结束（rankedCount === 2）以及独打胜/负的固定种子
    let foundEarlyFinish = false;
    let foundCallReveal = false;
    for (let seed = 1; seed <= 40; seed++) {
      const run = playBotGame({
        mode: 'dapengyou',
        seed,
        withRecorder: true,
        renameSeatAtStep: { seat: 1, step: 3, newName: '重连改名乙' },
        sources: { 0: 'human', 1: 'timeout', 2: 'bot', 3: 'bot' },
      });
      const frames = decodeAllFrames(run.sealed!);
      const callFrame = frames.find(f => f.action === 'call');
      expect(callFrame).toBeDefined();
      expect(callFrame!.call).not.toBeNull();
      expect(callFrame!.call!.revealed).toBe(false);
      // 退一步即决策前
      expect(frames[callFrame!.seq - 1].phase).toBe('calling');
      expect(frames[callFrame!.seq - 1].nextActors).toEqual([callFrame!.actorSeat]);
      // 改名生效后帧携带 names 覆盖且终局 totals 采用结算昵称
      expect(frames.some(f => f.names?.[1] === '重连改名乙')).toBe(true);
      expect(frames[frames.length - 1].result?.totals.find(t => t.seat === 1)?.nickname).toBe('重连改名乙');
      // 来源标注保留
      expect(frames.some(f => f.source === 'bot')).toBe(true);
      expect(frames.some(f => f.source === 'timeout')).toBe(true);

      const revealNode = run.sealed!.catalog.nodes.find(n => n.kind === 'call-reveal');
      if (revealNode) {
        foundCallReveal = true;
        const rf = frames[revealNode.seq];
        expect(rf.params?.callRevealed).toBe(true);
        expect(rf.call?.revealed).toBe(true);
        expect(frames[revealNode.seq - 1].call?.revealed).toBe(false);
        expect(rf.params?.cards).toContain(rf.call!.card);
      }
      if (run.engine.result!.rankedCount === 2 && !callFrame!.call!.selfCall) {
        foundEarlyFinish = true;
        const over = frames[frames.length - 1];
        expect(over.result!.rankedCount).toBe(2);
        expect(over.result!.rankings).toHaveLength(4);
        expect(over.rankings).toHaveLength(2);
      }
      if (foundEarlyFinish && foundCallReveal) break;
    }
    expect(foundEarlyFinish).toBe(true);
    expect(foundCallReveal).toBe(true);

    // 独打胜与独打负
    let foundSoloWin = false;
    let foundSoloLoss = false;
    for (let seed = 1; seed <= 60; seed++) {
      const run = playBotGame({ mode: 'dapengyou', seed, withRecorder: true, forceSelfCall: true });
      const frames = decodeAllFrames(run.sealed!);
      const callFrame = frames.find(f => f.action === 'call')!;
      if (!callFrame.call!.selfCall) continue;
      const caller = callFrame.call!.callerSeat;
      const over = frames[frames.length - 1];
      expect(over.result!.rankedCount).toBe(1);
      expect(over.rankings).toHaveLength(1);
      if (over.result!.scoreChanges[caller] === 12) foundSoloWin = true;
      if (over.result!.scoreChanges[caller] === -12) foundSoloLoss = true;
      if (foundSoloWin && foundSoloLoss) break;
    }
    expect(foundSoloWin).toBe(true);
    expect(foundSoloLoss).toBe(true);
  });

  it('贡牌覆盖免贡、单贡、双贡（含原牌返还）、独打胜三家贡、独打负六张贡，全程 52 张守恒且无重复', () => {
    const cases: Array<{ name: string; plan: TributePlan | null; returnOriginalGift?: boolean }> = [
      { name: '首局/免贡', plan: null },
      { name: '单贡', plan: { winners: [0, 2], losers: [1, 3], giveCount: 1, returnCount: 1 } },
      { name: '双贡+原牌返还', plan: { winners: [0, 1], losers: [2, 3], giveCount: 2, returnCount: 2 }, returnOriginalGift: true },
      { name: '独打胜', plan: { winners: [0], losers: [1, 2, 3], giveCount: 2, returnCount: 6 } },
      { name: '独打负六张贡', plan: { winners: [1, 2, 3], losers: [0], giveCount: 6, returnCount: 2 } },
    ];

    for (const tc of cases) {
      const run = playBotGame({
        mode: 'tribute',
        seed: 2026,
        plan: tc.plan,
        withRecorder: true,
        returnOriginalGift: tc.returnOriginalGift,
        sources: { 0: 'human', 1: 'timeout', 2: 'bot', 3: 'human' },
      });
      const frames = decodeAllFrames(run.sealed!);

      // 首帧始终是原始未动过的 4x13 手牌
      expect(frames[0].action).toBe('deal');
      expect(frames[0].hands.map(h => h.length)).toEqual([13, 13, 13, 13]);
      expect(new Set(frames[0].hands.flat()).size).toBe(52);

      if (!tc.plan) {
        expect(frames[0].phase).toBe('calling');
        expect(frames.some(f => f.phase === 'tribute')).toBe(false);
        expect(run.sealed!.catalog.nodes.some(n => n.kind === 'tribute')).toBe(false);
        continue;
      }

      const tributeFrames = frames.filter(f => f.phase === 'tribute' && f.action !== 'deal');
      expect(frames[0].phase).toBe('tribute');
      expect(frames[0].tribute).toBeNull();
      expect(tributeFrames.length).toBeGreaterThan(2);
      for (const tf of tributeFrames) {
        assertTributeCardConservation(tf);
      }

      // 换牌结束后必须保留最终换牌清单供「换牌记录」查看
      const doneTribute = tributeFrames[tributeFrames.length - 1].tribute!;
      expect(doneTribute.stage).toBe('done');
      const callReq = frames[tributeFrames[tributeFrames.length - 1].seq + 1];
      expect(callReq.action).toBe('call-request');
      expect(callReq.phase).toBe('calling');
      expect(callReq.tribute).toEqual(doneTribute);
      expect(frames[frames.length - 1].tribute).toEqual(doneTribute);

      if (tc.plan.winners.length === 3) {
        // 独打负 6 张贡：有 6 次 take，3 次 return（每次 2 张）
        expect(tributeFrames.filter(f => f.action === 'tribute-take')).toHaveLength(6);
        const returns = tributeFrames.filter(f => f.action === 'tribute-return');
        expect(returns).toHaveLength(3);
        expect(returns.every(f => f.params?.cards?.length === 2)).toBe(true);
      }
      if (tc.plan.winners.length === 1) {
        // 独打胜：1 次 return（一次确认 6 张算一步），6 次 pick
        const returns = tributeFrames.filter(f => f.action === 'tribute-return');
        expect(returns).toHaveLength(1);
        expect(returns[0].params?.cards).toHaveLength(6);
        expect(tributeFrames.filter(f => f.action === 'tribute-pick')).toHaveLength(6);
      }
      if (tc.returnOriginalGift) {
        // 原牌返还：至少有一张还贡牌同时出现在该赢家收到的贡牌中
        const returnedOriginal = doneTribute.returns.some(ret =>
          doneTribute.gifts.some(gift => gift.to === ret.from && gift.card === ret.card),
        );
        expect(returnedOriginal).toBe(true);
      }
      // 牌面编码和实际牌一致
      expect(decodeCards(frames[0].hands[0])).toHaveLength(13);
      expect(encodeCard({ r: 0, s: 0 })).toBe(0);
    }
  });

  it('多人同时还贡按服务器接受顺序记录，且每一步手牌与引擎权威状态逐帧一致', () => {
    const players = [0, 1, 2, 3].map(seat => ({ seat, nickname: `玩家${seat + 1}` }));
    const plan: TributePlan = { winners: [0, 1], losers: [2, 3], giveCount: 2, returnCount: 2 };
    const recorder = new FourPlayerReplayRecorder({
      mode: 'tribute',
      roomId: '2026',
      roomKind: 'normal',
      scored: false,
      seats: players.map(p => ({ seat: p.seat, nickname: p.nickname, isBot: false, score: 0 })),
      humans: players.map(p => ({ owner: `tok-${p.seat}`, seat: p.seat })),
      startedAt: 1_700_000_000_000,
    });
    const authHandsAfterTribute: number[][][] = [];
    let engine!: GameEngine;
    engine = new GameEngine(players, 'tribute', {
      rng: makeRng(77),
      emit(event, payload, seat) {
        recorder.onEngineEvent(engine, event, payload, seat);
        if (event === 'game:start' || event === 'game:tribute') {
          authHandsAfterTribute.push([0, 1, 2, 3].map(s => encodeCards(engine.getHand(s))));
        }
        if (event === 'game:over') {
          payload.totals = players.map(p => ({ seat: p.seat, nickname: p.nickname, score: 0 }));
          payload.finishedAt = 1_700_000_010_000;
          recorder.recordOver(payload);
        }
      },
    });
    engine.start(plan);
    recorder.withSource('system', undefined, () => engine.advanceTribute());
    expect(engine.tribute?.stage).toBe('return');
    expect(engine.tribute?.actors).toEqual([0, 1]);

    // 让 1 号席先确认还贡，0 号席后确认还贡
    const pick2 = (seat: number) => engine.getHand(seat).filter(c => c.r !== 0 || c.s !== 0).slice(0, 2);
    const s1Cards = pick2(1);
    recorder.withSource('human', 1, () => engine.exchangeCards(1, 'return', s1Cards));
    expect(engine.tribute?.actors).toEqual([0]);
    const s0Cards = pick2(0);
    recorder.withSource('timeout', 0, () => engine.exchangeCards(0, 'return', s0Cards));

    while (engine.phase === 'tribute') {
      const t = engine.tribute!;
      if (t.stage === 'done') {
        recorder.withSource('system', undefined, () => engine.advanceTribute());
      } else {
        const actor = t.actors[0];
        recorder.withSource('bot', actor, () => engine.autoExchange(actor));
      }
    }
    const caller = engine.currentSeat;
    recorder.withSource('human', caller, () => engine.call(caller, 1, 0));
    while (engine.phase !== 'over') {
      const seat = engine.currentSeat;
      const play = findSmallestWinningPlay(engine.getHand(seat), engine.currentTable?.cards ?? null, engine.isFirstPlay);
      if (play) recorder.withSource('human', seat, () => engine.play(seat, play));
      else recorder.withSource('human', seat, () => engine.pass(seat));
    }

    const sealed = recorder.seal(null)!;
    const db = new GameDatabase(':memory:');
    for (const p of players) db.getOrCreatePlayer(`tok-${p.seat}`, p.nickname);
    expect(db.archiveReplay(sealed).ok).toBe(true);
    const detail = db.getReplayDetail('tok-0', sealed.meta.replayId);
    expect(detail.status).toBe('ok');
    const frames: FourPlayerReplayFrame[] = [];
    if (detail.status === 'ok') {
      for (const c of detail.detail.chunks) {
        const ch = db.getReplayChunk('tok-0', sealed.meta.replayId, c.part);
        if (ch.status === 'ok') frames.push(...(ch.chunk.frames as FourPlayerReplayFrame[]));
      }
    }
    db.close();

    // 校验从 deal 到 tribute done 每一帧手牌与权威记录完全一致
    for (let i = 0; i < authHandsAfterTribute.length; i++) {
      expect(frames[i].hands).toEqual(authHandsAfterTribute[i]);
    }
    const returns = frames.filter(f => f.action === 'tribute-return');
    expect(returns.map(f => f.actorSeat)).toEqual([1, 0]);
    expect(returns.map(f => f.source)).toEqual(['human', 'timeout']);
    expect(returns[0].nextActors).toEqual([0]);
    expect(returns[0].params?.cards).toEqual(encodeCards(s1Cards));
    expect(returns[1].params?.cards).toEqual(encodeCards(s0Cards));
  });
});
