import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { createAppServer } from '../server';
import type { HoldemState } from '../server/holdem';
import * as holdemRules from '../server/holdemRules';
import { findSmallestWinningPlay, type Card } from '../server/rules';
import type { ReplayStatusPayload } from '../server/replay';

function holdemDeck(input: string): Card[] {
  return input.split(' ').map(([r, s]) => ({ r: '456789TJQKA23'.indexOf(r), s: 'dchs'.indexOf(s) }));
}

interface Harness {
  appServer: ReturnType<typeof createAppServer>;
  url: string;
  sockets: ClientSocket[];
}

const harnesses: Harness[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const h of harnesses.splice(0)) {
    for (const s of h.sockets) s.disconnect();
    h.appServer.rooms.close();
    await new Promise<void>(resolve => h.appServer.io.close(() => resolve()));
    h.appServer.database.close();
  }
  for (const d of tempDirs.splice(0)) {
    rmSync(d, { recursive: true, force: true });
  }
});

async function createHarness(options: Parameters<typeof createAppServer>[0] = {}): Promise<Harness> {
  const appServer = createAppServer({
    dbPath: ':memory:',
    callTimeoutMs: 5000,
    playTimeoutMs: 5000,
    quickPassTimeoutMs: 5000,
    botActionDelayMs: 5,
    rematchTimeoutMs: 5000,
    ...options,
  });
  await new Promise<void>(resolve => appServer.httpServer.listen(0, '127.0.0.1', resolve));
  const address = appServer.httpServer.address() as AddressInfo;
  const h: Harness = { appServer, url: `http://127.0.0.1:${address.port}`, sockets: [] };
  harnesses.push(h);
  return h;
}

async function connect(h: Harness, query: Record<string, string> = {}, ip?: string): Promise<ClientSocket> {
  const socket = createClient(h.url, {
    transports: ['websocket'],
    forceNew: true,
    query,
    ...(ip ? { extraHeaders: { 'x-forwarded-for': ip } } : {}),
  });
  h.sockets.push(socket);
  await new Promise<void>(resolve => socket.once('connect', () => resolve()));
  return socket;
}

function emitAck(socket: ClientSocket, event: string, payload: Record<string, unknown> = {}): Promise<Record<string, any>> {
  return new Promise(resolve => socket.emit(event, payload, resolve));
}

async function playDahuaRoomToCompletion(sockets: ClientSocket[]) {
  const hands: Card[][] = [[], [], [], []];
  const statuses: (ReplayStatusPayload | null)[] = [null, null, null, null];
  let overPayload: Record<string, any> | null = null;
  let turnResolve: (() => void) | null = null;

  sockets.forEach((s, i) => {
    s.on('game:deal', ({ cards }: { cards: Card[] }) => { hands[i] = [...cards]; });
    s.on('game:play', (play: { seat: number; cards: Card[] }) => {
      if (play.seat === i) {
        const set = new Set(play.cards.map(c => `${c.r}:${c.s}`));
        hands[i] = hands[i].filter(c => !set.has(`${c.r}:${c.s}`));
      }
    });
    s.on('replay:status', (payload: ReplayStatusPayload) => { statuses[i] = payload; });
  });

  const overPromise = new Promise<Record<string, any>>(resolve => {
    sockets[0].once('game:over', (payload: Record<string, any>) => {
      overPayload = payload;
      resolve(payload);
    });
  });

  const statusPromises = sockets.map((s) => new Promise<ReplayStatusPayload>(resolve => {
    s.once('replay:status', (payload: ReplayStatusPayload) => resolve(payload));
  }));

  type SimpleTurn = { seat: number; table: { cards: Card[] } | null; mustIncludeDiamondFour: boolean };
  const turnBox: { value: SimpleTurn | null } = { value: null };
  sockets[0].on('game:turn', (turn: SimpleTurn) => {
    turnBox.value = turn;
    turnResolve?.();
    turnResolve = null;
  });

  await Promise.all(sockets.map(s => emitAck(s, 'room:ready', { ready: true })));

  while (!overPayload) {
    if (!turnBox.value) {
      await new Promise<void>(resolve => {
        turnResolve = resolve;
        setTimeout(resolve, 20);
      });
      continue;
    }
    const turn = turnBox.value;
    turnBox.value = null;
    const seat = turn.seat;
    const hand = hands[seat];
    const play = findSmallestWinningPlay(hand, turn.table?.cards ?? null, turn.mustIncludeDiamondFour);
    if (play) {
      await emitAck(sockets[seat], 'game:play', { cards: play });
    } else {
      await emitAck(sockets[seat], 'game:pass', {});
    }
  }

  const over = await overPromise;
  const receivedStatuses = await Promise.all(statusPromises);
  return { over, statuses: receivedStatuses };
}

describe('阶段 4：回放 HTTP 接口、鉴权、隔离与结算状态推送', () => {
  it('四人正式局：四人各自可读并精确关联 matchId；观战、同名外人、补位者、旧参数和无凭证全拒绝；无敏感信息泄漏', async () => {
    const h = await createHarness();
    const players = await Promise.all([0, 1, 2, 3].map(() => connect(h)));
    const watcher = await connect(h);
    const sameNameOutsider = await connect(h);

    const created = await emitAck(players[0], 'room:create', { nickname: '玩家1', mode: 'dahua' });
    const roomId = created.roomId as string;
    const tokens: string[] = [created.playerToken];
    for (let i = 1; i < 4; i++) {
      const j = await emitAck(players[i], 'room:join', { roomId, nickname: `玩家${i + 1}` });
      tokens.push(j.playerToken);
    }

    // 观战者拥有有效身份，同名外人拥有相同昵称「玩家1」
    const watcherAcc = await emitAck(watcher, 'room:create', { nickname: '观众甲', mode: 'dahua' });
    await emitAck(watcher, 'room:leave', {});
    const watcherToken = watcherAcc.playerToken as string;
    await emitAck(watcher, 'room:join', { roomId, nickname: '观众甲', playerToken: watcherToken, spectator: true });

    const outsiderAcc = await emitAck(sameNameOutsider, 'room:create', { nickname: '玩家1', mode: 'dahua' });
    await emitAck(sameNameOutsider, 'room:leave', {});
    const outsiderToken = outsiderAcc.playerToken as string;

    let watcherGotReplayStatus = false;
    watcher.on('replay:status', () => { watcherGotReplayStatus = true; });
    const packets: unknown[] = [];
    watcher.onAny((event, data) => packets.push({ event, data }));

    const { over, statuses } = await playDahuaRoomToCompletion(players);

    // 公共 game:over 不得包含 replayId
    expect(over.replayId).toBeUndefined();
    expect(watcherGotReplayStatus).toBe(false);

    // 四名参赛真人全部收到一致的 replay:status
    const replayId = statuses[0].replayId!;
    expect(replayId).toMatch(/^rp_/);
    for (const st of statuses) {
      expect(st).toEqual({ mode: 'dahua', finishedAt: over.finishedAt, replayId });
    }

    // 校验四名真人各自的列表、matchId 关联、详情 mySeat 和分块
    const get = (p: string, bearer?: string) => fetch(h.url + p, {
      headers: bearer ? { Authorization: 'Bearer ' + bearer } : {},
    });

    for (let seat = 0; seat < 4; seat++) {
      const listRes = await get('/api/replays', tokens[seat]);
      expect(listRes.status).toBe(200);
      expect(listRes.headers.get('cache-control')).toBe('private, no-store');
      const listJson = await listRes.json();
      expect(listJson.ok).toBe(true);
      expect(listJson.items).toHaveLength(1);
      const matchRes = await (await get('/api/matches', tokens[seat])).json();
      expect(matchRes.matches).toHaveLength(1);
      expect(listJson.items[0].matchId).toBe(matchRes.matches[0].id);
      expect(listJson.items[0].replayId).toBe(replayId);
      expect(listJson.items[0].seat).toBe(seat);

      const detailRes = await get(`/api/replays/${replayId}`, tokens[seat]);
      expect(detailRes.status).toBe(200);
      expect(detailRes.headers.get('cache-control')).toBe('private, no-store');
      const detailJson = await detailRes.json();
      expect(detailJson.mySeat).toBe(seat);
      expect(detailJson.totalFrames).toBeGreaterThan(10);

      const chunkRes = await get(`/api/replays/${replayId}/chunks/0`, tokens[seat]);
      expect(chunkRes.status).toBe(200);
      expect(chunkRes.headers.get('cache-control')).toBe('private, no-store');
      const chunkJson = await chunkRes.json();
      expect(chunkJson.frames[0].action).toBe('deal');
      expect(chunkJson.frames[0].hands[seat]).toHaveLength(13);
    }

    // 非法凭证、缺失凭证和旧查询参数 ?token=... 一律 401
    for (const bad of [
      await get('/api/replays'),
      await get(`/api/replays?token=${tokens[0]}`),
      await get(`/api/replays/${replayId}?token=${tokens[0]}`),
      await get(`/api/replays/${replayId}/chunks/0?token=${tokens[0]}`),
      await get('/api/replays', 'invalid-token'),
    ]) {
      expect(bad.status).toBe(401);
      expect(bad.headers.get('cache-control')).toBe('private, no-store');
    }

    // 观众、同名外人、越界块号、非法 replayId 统一 404「无回放」
    for (const denied of [
      await get(`/api/replays/${replayId}`, watcherToken),
      await get(`/api/replays/${replayId}/chunks/0`, watcherToken),
      await get(`/api/replays/${replayId}`, outsiderToken),
      await get(`/api/replays/${replayId}/chunks/0`, outsiderToken),
      await get('/api/replays/nonexistent_id_1234', tokens[0]),
      await get(`/api/replays/${replayId}/chunks/999`, tokens[0]),
      await get(`/api/replays/${replayId}/chunks/-1`, tokens[0]),
      await get(`/api/replays/${replayId}/chunks/abc`, tokens[0]),
    ]) {
      expect(denied.status).toBe(404);
      expect(denied.headers.get('cache-control')).toBe('private, no-store');
      expect(await denied.json()).toEqual({ ok: false, error: '无回放' });
    }

    // 赛后玩家离开 + 观众入座补位（room:sit）后，补位者仍不能读旧局回放
    await emitAck(players[3], 'room:leave', {});
    const sat = await emitAck(watcher, 'room:sit', { playerToken: watcherToken });
    expect(sat.ok).toBe(true);
    expect((await get(`/api/replays/${replayId}`, watcherToken)).status).toBe(404);

    // 身份迁移：旧凭证 401，公开 ID 401，新设备凭证可读原回放
    const board = await (await get('/api/leaderboard?profiles=1')).json();
    const publicId = board.players[0].publicId as string;
    expect((await get(`/api/replays/${replayId}`, publicId)).status).toBe(401);

    const { code } = await emitAck(players[0], 'identity:issue', { playerToken: tokens[0] });
    const newDevice = await connect(h);
    const nextToken = 't_' + 'b'.repeat(64);
    expect((await emitAck(newDevice, 'identity:bind', { code, next: nextToken })).ok).toBe(true);
    expect((await get('/api/replays', tokens[0])).status).toBe(401);
    expect((await get(`/api/replays/${replayId}`, tokens[0])).status).toBe(401);
    expect((await get(`/api/replays/${replayId}`, nextToken)).status).toBe(200);
    const transferredChunk = await (await get(`/api/replays/${replayId}/chunks/0`, nextToken)).json();
    expect(transferredChunk.ok).toBe(true);

    // 公开战绩结构未变，且响应和报文均不含凭证/迁移码/连接标识/公开ID
    const detailBody = await (await get(`/api/replays/${replayId}`, nextToken)).text();
    const listBody = await (await get('/api/replays', nextToken)).text();
    const combined = JSON.stringify({ detailBody, listBody, transferredChunk, packets });
    for (const secret of [...tokens, watcherToken, outsiderToken, nextToken, code, publicId, ...players.map(p => p.id!)]) {
      expect(combined).not.toContain(secret);
    }
  });

  it('同房重赛生成新回放 ID，结算期重连按权限补发 replay:status', async () => {
    const h = await createHarness();
    const players = await Promise.all([0, 1, 2, 3].map(() => connect(h)));
    const created = await emitAck(players[0], 'room:create', { nickname: '甲', mode: 'dahua' });
    const roomId = created.roomId as string;
    const tokens = [created.playerToken as string];
    for (let i = 1; i < 4; i++) {
      const j = await emitAck(players[i], 'room:join', { roomId, nickname: `玩${i}` });
      tokens.push(j.playerToken);
    }

    const first = await playDahuaRoomToCompletion(players);
    const firstId = first.statuses[0].replayId!;

    // 结算页重连应补发 replay:status
    const reconnected = await connect(h);
    const resentPromise = new Promise<ReplayStatusPayload>(resolve => {
      reconnected.once('replay:status', resolve);
    });
    const rejoin = await emitAck(reconnected, 'room:join', { roomId, playerToken: tokens[0] });
    expect(rejoin.reconnected).toBe(true);
    expect(await resentPromise).toEqual({ mode: 'dahua', finishedAt: first.over.finishedAt, replayId: firstId });
    players[0] = reconnected;

    // 4 人投票再来一局，并打完第二局
    const secondOverPromise = new Promise<Record<string, any>>(resolve => {
      players[0].once('game:over', resolve);
    });
    const secondStatusPromise = new Promise<ReplayStatusPayload>(resolve => {
      players[0].once('replay:status', resolve);
    });
    const hands: Card[][] = [[], [], [], []];
    players.forEach((s, i) => {
      s.removeAllListeners('game:deal');
      s.removeAllListeners('game:play');
      s.removeAllListeners('game:turn');
      s.on('game:deal', ({ cards }: { cards: Card[] }) => { hands[i] = [...cards]; });
      s.on('game:play', (play: { seat: number; cards: Card[] }) => {
        if (play.seat === i) {
          const set = new Set(play.cards.map(c => `${c.r}:${c.s}`));
          hands[i] = hands[i].filter(c => !set.has(`${c.r}:${c.s}`));
        }
      });
    });
    let over2 = false;
    players[0].once('game:over', () => { over2 = true; });
    players[0].on('game:turn', (turn: { seat: number; table: { cards: Card[] } | null; mustIncludeDiamondFour: boolean }) => {
      if (over2) return;
      const play = findSmallestWinningPlay(hands[turn.seat], turn.table?.cards ?? null, turn.mustIncludeDiamondFour);
      if (play) void emitAck(players[turn.seat], 'game:play', { cards: play });
      else void emitAck(players[turn.seat], 'game:pass', {});
    });

    for (const s of players) await emitAck(s, 'game:rematch', { vote: true });
    await secondOverPromise;
    const secondStatus = await secondStatusPromise;
    expect(secondStatus.replayId).toMatch(/^rp_/);
    expect(secondStatus.replayId).not.toBe(firstId);

    const list = await (await fetch(h.url + '/api/replays', {
      headers: { Authorization: 'Bearer ' + tokens[0] },
    })).json();
    expect(list.items.map((x: { replayId: string }) => x.replayId)).toEqual([secondStatus.replayId, firstId]);
  });

  it('德州锦标赛：淘汰者在整场结束前不可读，结束后三名真人均可读取完整多手回放', async () => {
    const h = await createHarness();
    const [p0, p1, p2] = await Promise.all([connect(h), connect(h), connect(h)]);
    const created = await emitAck(p0, 'room:create', { nickname: '德0', mode: 'holdem' });
    const roomId = created.roomId as string;
    const j1 = await emitAck(p1, 'room:join', { roomId, nickname: '德1' });
    const j2 = await emitAck(p2, 'room:join', { roomId, nickname: '德2' });
    const tokens = [created.playerToken as string, j1.playerToken as string, j2.playerToken as string];
    const socks = [p0, p1, p2];

    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    // 确定性牌组：任意两家全下均无平局，保证第 1 手产生 1 名淘汰者、第 2-3 手迅速决出冠军
    vi.spyOn(holdemRules, 'shuffleDeck')
      .mockReturnValueOnce(holdemDeck('2c As Kc 7d Ah Kd Td 9h 5s 4d Jc 8c Qc 3h'))
      .mockReturnValueOnce(holdemDeck('As 2c Ah 7d Td 9h 5s 4d Jc 8c Qc 3h'))
      .mockImplementation(() => holdemDeck('2c As 7d Ah Td 9h 5s 4d Jc 8c Qc 3h'));

    const nextState = (sock: ClientSocket) => new Promise<HoldemState>(resolve => sock.once('holdem:state', resolve));
    const latest: (HoldemState | null)[] = [null, null, null];
    socks.forEach((s, i) => {
      s.on('holdem:state', (st: HoldemState) => { latest[i] = st; });
    });

    let finished = false;
    const overPromise = new Promise<{ result: unknown[]; finishedAt: number }>(resolve => {
      p0.once('holdem:over', (result: unknown[], finishedAt: number) => {
        finished = true;
        resolve({ result, finishedAt });
      });
    });
    const statusPromises = socks.map(s => new Promise<ReplayStatusPayload>(resolve => s.once('replay:status', resolve)));

    const firstStatePromise = Promise.all(socks.map(nextState));
    expect((await emitAck(p0, 'holdem:start', {})).ok).toBe(true);
    await firstStatePromise;

    let checkedMidGameEliminated = false;
    let safety = 0;
    while (!finished && safety++ < 40) {
      const state = latest[0];
      if (!state) break;
      const eliminated = state.players.find(p => p.rank !== null && p.rank > 1);
      if (eliminated && !checkedMidGameEliminated) {
        checkedMidGameEliminated = true;
        // 淘汰者在整场未结束前不可看到本场回放
        const midList = await (await fetch(h.url + '/api/replays', {
          headers: { Authorization: 'Bearer ' + tokens[eliminated.seat] },
        })).json();
        expect(midList.items).toEqual([]);
      }
      if (state.result) {
        const survivors = state.players.filter(p => p.chips > 0).length;
        if (survivors <= 1) {
          vi.advanceTimersByTime(state.deadline - state.serverNow);
          await overPromise;
          break;
        }
        const handNext = Promise.all(socks.map(nextState));
        vi.advanceTimersByTime(state.deadline - state.serverNow);
        await handNext;
        continue;
      }
      const actor = state.actor;
      if (actor === null) break;
      const actorState = latest[actor];
      if (!actorState || !actorState.options) break;
      // 第 1 手首家弃牌、另两家全下 -> 第 1 手精确淘汰 1 人；之后全部全下速决
      const action = state.handNumber === 1 && state.players.every(p => !p.folded && !p.allIn)
        ? 'fold'
        : actorState.options.canAllIn ? 'allin' : actorState.options.call > 0 ? 'call' : 'check';
      const updated = Promise.all(socks.map(nextState));
      const res = await emitAck(socks[actor], 'holdem:action', { turnId: actorState.turnId, action });
      expect(res).toEqual({ ok: true });
      await updated;
    }

    const over = await overPromise;
    const statuses = await Promise.all(statusPromises);
    vi.useRealTimers();
    expect(checkedMidGameEliminated).toBe(true);
    const replayId = statuses[0].replayId!;
    expect(replayId).toMatch(/^rp_/);
    for (const st of statuses) {
      expect(st).toEqual({ mode: 'holdem', finishedAt: over.finishedAt, replayId });
    }
    for (let i = 0; i < 3; i++) {
      const detail = await (await fetch(h.url + `/api/replays/${replayId}`, {
        headers: { Authorization: 'Bearer ' + tokens[i] },
      })).json();
      expect(detail.ok).toBe(true);
      expect(detail.mySeat).toBe(i);
      expect(detail.meta.scored).toBe(true);
    }
  });

  it('测试房机器人练习局不计分但支持回放；归档预算不足时与积分隔离；限流返回 429', async () => {
    // 1) 测试房 + 机器人局
    const h = await createHarness({ replayRateLimit: { windowMs: 60_000, maxRequests: 4, maxConcurrent: 4 } });
    const s = await connect(h, { entry: 'test' });
    const created = await emitAck(s, 'room:create', { nickname: '练习生', mode: 'dahua', withBots: true });
    const token = created.playerToken as string;

    const hand: Card[] = [];
    let finished = false;
    s.on('game:deal', ({ cards }: { cards: Card[] }) => { hand.splice(0, hand.length, ...cards); });
    s.on('game:play', (p: { seat: number; cards: Card[] }) => {
      if (p.seat === 0) {
        const set = new Set(p.cards.map(c => `${c.r}:${c.s}`));
        const kept = hand.filter(c => !set.has(`${c.r}:${c.s}`));
        hand.splice(0, hand.length, ...kept);
      }
    });
    const overPromise = new Promise<Record<string, any>>(resolve => s.once('game:over', (p) => { finished = true; resolve(p); }));
    const statusPromise = new Promise<ReplayStatusPayload>(resolve => s.once('replay:status', resolve));
    s.on('game:turn', (turn: { seat: number; table: { cards: Card[] } | null; mustIncludeDiamondFour: boolean }) => {
      if (finished || turn.seat !== 0) return;
      const play = findSmallestWinningPlay(hand, turn.table?.cards ?? null, turn.mustIncludeDiamondFour);
      if (play) void emitAck(s, 'game:play', { cards: play });
      else void emitAck(s, 'game:pass', {});
    });

    await emitAck(s, 'room:ready', { ready: true });
    await overPromise;
    const status = await statusPromise;
    expect(status.replayId).toMatch(/^rp_/);

    // 战绩为空（不计分），但回放列表含此练习测试局
    const matches = await (await fetch(h.url + '/api/matches', { headers: { Authorization: 'Bearer ' + token } })).json();
    expect(matches.matches).toEqual([]);
    const list1 = await fetch(h.url + '/api/replays', { headers: { Authorization: 'Bearer ' + token } });
    expect(list1.status).toBe(200);
    const listJson = await list1.json();
    expect(listJson.items).toHaveLength(1);
    expect(listJson.items[0]).toMatchObject({
      replayId: status.replayId,
      matchId: null,
      roomKind: 'test',
      scored: false,
    });

    // 触发 429 限流（maxRequests = 4，已用 1 次，再发 3 次 200，第 5 次 429）
    for (let i = 0; i < 3; i++) {
      expect((await fetch(h.url + '/api/replays', { headers: { Authorization: 'Bearer ' + token } })).status).toBe(200);
    }
    const throttled = await fetch(h.url + '/api/replays', { headers: { Authorization: 'Bearer ' + token } });
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get('cache-control')).toBe('private, no-store');

    // 2) 归档失败（预算 100 字节）时，正式局积分与战绩不受影响，replay:status 下发 replayId: null
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const h2 = await createHarness({ replayBudgetBytes: 100 });
      const ps = await Promise.all([0, 1, 2, 3].map(() => connect(h2)));
      const c2 = await emitAck(ps[0], 'room:create', { nickname: '甲', mode: 'dahua' });
      const ts = [c2.playerToken as string];
      for (let i = 1; i < 4; i++) {
        const j = await emitAck(ps[i], 'room:join', { roomId: c2.roomId, nickname: `人${i}` });
        ts.push(j.playerToken);
      }
      const { statuses: failStatuses } = await playDahuaRoomToCompletion(ps);
      expect(failStatuses.every(st => st.replayId === null)).toBe(true);
      const scoredMatches = await (await fetch(h2.url + '/api/matches', {
        headers: { Authorization: 'Bearer ' + ts[0] },
      })).json();
      expect(scoredMatches.matches).toHaveLength(1);
      const emptyReplays = await (await fetch(h2.url + '/api/replays', {
        headers: { Authorization: 'Bearer ' + ts[0] },
      })).json();
      expect(emptyReplays.items).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it('全员断线托管完赛仍完整归档，服务重启后回放依然可读', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ffp-replay-s4-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'persist.db');

    const h1 = await createHarness({
      dbPath,
      callTimeoutMs: 15,
      playTimeoutMs: 15,
      quickPassTimeoutMs: 15,
    });
    const ps = await Promise.all([0, 1, 2, 3].map(() => connect(h1)));
    const created = await emitAck(ps[0], 'room:create', { nickname: '离线0', mode: 'dapengyou' });
    const tokens = [created.playerToken as string];
    for (let i = 1; i < 4; i++) {
      const j = await emitAck(ps[i], 'room:join', { roomId: created.roomId, nickname: `离线${i}` });
      tokens.push(j.playerToken);
    }

    const dealPromise = new Promise<void>(resolve => ps[0].once('game:deal', () => resolve()));
    await Promise.all(ps.map(s => emitAck(s, 'room:ready', { ready: true })));
    await dealPromise;

    // 全部 4 名玩家断线，由服务端自动托管打完
    for (const s of ps) s.disconnect();

    // 轮询数据库等待自动托管完赛并归档
    let replayId = '';
    for (let wait = 0; wait < 200; wait++) {
      const list = h1.appServer.database.listReplays(tokens[0]);
      if (list.length > 0) {
        replayId = list[0].replayId;
        break;
      }
      await new Promise(r => setTimeout(r, 50));
    }
    expect(replayId).toMatch(/^rp_/);

    // 关闭第一个服务实例并重启新实例，验证回放不依赖房间且持久可读
    h1.appServer.rooms.close();
    await new Promise<void>(resolve => h1.appServer.io.close(() => resolve()));
    h1.appServer.database.close();
    harnesses.pop();

    const h2 = await createHarness({ dbPath });
    const detail = await (await fetch(h2.url + `/api/replays/${replayId}`, {
      headers: { Authorization: 'Bearer ' + tokens[0] },
    })).json();
    expect(detail.ok).toBe(true);
    expect(detail.meta.mode).toBe('dapengyou');
    expect(detail.meta.scored).toBe(true);

    // 逐片读取全部 frames，校验 seq 连续、首帧 deal、终帧 over、存在 timeout 托管记录
    const allFrames: Array<{ seq: number; action: string; source: string }> = [];
    for (let part = 0; part < detail.chunks.length; part++) {
      const chunk = await (await fetch(h2.url + `/api/replays/${replayId}/chunks/${part}`, {
        headers: { Authorization: 'Bearer ' + tokens[0] },
      })).json();
      expect(chunk.ok).toBe(true);
      allFrames.push(...chunk.frames);
    }
    expect(allFrames).toHaveLength(detail.totalFrames);
    expect(allFrames.map(f => f.seq)).toEqual(allFrames.map((_, i) => i));
    expect(allFrames[0].action).toBe('deal');
    expect(allFrames[allFrames.length - 1].action).toBe('over');
    expect(allFrames.some(f => f.source === 'timeout')).toBe(true);

    // 其余断线参战者重启后同样可读
    for (let i = 1; i < 4; i++) {
      const otherDetail = await (await fetch(h2.url + `/api/replays/${replayId}`, {
        headers: { Authorization: 'Bearer ' + tokens[i] },
      })).json();
      expect(otherDetail.ok).toBe(true);
      expect(otherDetail.mySeat).toBe(i);
    }

    // 直接验证数据库无外键违例
    const raw = new Database(dbPath, { readonly: true });
    expect(raw.pragma('foreign_key_check')).toEqual([]);
    raw.close();
  }, 15_000);
});
