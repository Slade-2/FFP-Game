import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { createAppServer } from '../server';

interface ServerHarness {
  appServer: ReturnType<typeof createAppServer>;
  url: string;
  sockets: ClientSocket[];
}

const harnesses: ServerHarness[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    for (const socket of harness.sockets) {
      socket.disconnect();
    }
    harness.appServer.rooms.close();
    await new Promise<void>((resolve) => harness.appServer.io.close(() => resolve()));
    harness.appServer.database.close();
  }
});

async function createHarness(options: {
  callTimeoutMs?: number;
  playTimeoutMs?: number;
} = {}): Promise<ServerHarness> {
  const appServer = createAppServer({ dbPath: ':memory:', ...options });
  await new Promise<void>((resolve) => {
    appServer.httpServer.listen(0, '127.0.0.1', resolve);
  });
  const address = appServer.httpServer.address() as AddressInfo;
  const harness: ServerHarness = {
    appServer,
    url: `http://127.0.0.1:${address.port}`,
    sockets: [],
  };
  harnesses.push(harness);
  return harness;
}

async function connect(harness: ServerHarness, ip?: string): Promise<ClientSocket> {
  const socket = createClient(harness.url, {
    transports: ['websocket'],
    forceNew: true,
    ...(ip ? { extraHeaders: { 'x-forwarded-for': ip } } : {}),
  });
  harness.sockets.push(socket);
  await once(socket, 'connect');
  return socket;
}

async function createFourPlayerGame(
  harness: ServerHarness,
  mode: 'dahua' | 'dapengyou',
) {
  const sockets = await Promise.all([0, 1, 2, 3].map(() => connect(harness)));
  const created = await emitAck(sockets[0], 'room:create', {
    nickname: '玩家1',
    mode,
  });
  const joins = [{ socket: sockets[0], playerToken: created.playerToken, seat: created.seat }];
  for (let index = 1; index < sockets.length; index += 1) {
    const joined = await emitAck(sockets[index], 'room:join', {
      roomId: created.roomId,
      nickname: `玩家${index + 1}`,
    });
    joins.push({ socket: sockets[index], playerToken: joined.playerToken, seat: joined.seat });
  }
  return { sockets, joins, roomId: created.roomId as string };
}

describe('M5 超时与重连', () => {
  it('叫牌和出牌超时后由服务端自动托管', async () => {
    const harness = await createHarness({ callTimeoutMs: 50, playTimeoutMs: 50 });
    const { sockets } = await createFourPlayerGame(harness, 'dapengyou');
    const callResult = once(sockets[0], 'game:call-result');
    const autoPlay = once(sockets[0], 'game:play');

    await Promise.all(sockets.map((socket, index) => emitAck(socket, 'room:ready', {
      ready: index === 0,
    })));
    for (let index = 1; index < sockets.length; index += 1) {
      await emitAck(sockets[index], 'room:ready', {});
    }

    await expect(withTimeout(callResult, 500)).resolves.toBeTruthy();
    await expect(withTimeout(autoPlay, 500)).resolves.toBeTruthy();
  });

  it('断线后可使用原 token 回到同一座位并恢复手牌', async () => {
    const harness = await createHarness();
    const { sockets, joins, roomId } = await createFourPlayerGame(harness, 'dahua');
    const target = joins[1];
    const firstDeal = once(target.socket, 'game:deal');

    await Promise.all(sockets.map((socket) => emitAck(socket, 'room:ready', {})));
    await firstDeal;

    target.socket.disconnect();
    const replacement = await connect(harness);
    const restoredDeal = once(replacement, 'game:deal');
    const rejoin = await emitAck(replacement, 'room:join', {
      roomId,
      nickname: '玩家2',
      playerToken: target.playerToken,
    });
    const restored = await withTimeout(restoredDeal, 500);

    expect(rejoin).toMatchObject({
      ok: true,
      seat: target.seat,
      reconnected: true,
    });
    expect((restored.payload as { cards: unknown[] }).cards).toHaveLength(13);
  });
});

function once(socket: ClientSocket, event: string): Promise<{ payload: unknown }> {
  return new Promise((resolve) => {
    socket.once(event, (payload: unknown) => resolve({ payload }));
  });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      setTimeout(() => reject(new Error('等待事件超时')), timeoutMs);
    }),
  ]);
}

function emitAck(
  socket: ClientSocket,
  event: string,
  payload: Record<string, unknown>,
): Promise<Record<string, any>> {
  return new Promise((resolve) => {
    socket.emit(event, payload, resolve);
  });
}

describe('会话与私有状态隔离', () => {
  it('积分榜不发凭证，拒绝重复入座和无效操作，退出后可重新开房', async () => {
    const harness = await createHarness({});
    const socket = await connect(harness);
    expect((await emitAck(socket, 'room:create', { mode: 'invalid' })).ok).toBe(false);
    const session = await emitAck(socket, 'room:create', { nickname: '测试' });
    const board = await (await fetch(harness.url + '/api/leaderboard')).json();
    expect(board.players).toEqual([{ nickname: '测试', score: 0 }]);
    expect((await emitAck(socket, 'room:create', {})).ok).toBe(false);
    expect((await emitAck(socket, 'room:join', { roomId: session.roomId })).ok).toBe(false);
    expect((await emitAck(socket, 'room:ready', { ready: 'false' })).ok).toBe(false);
    expect((await emitAck(socket, 'game:play', { cards: [null] })).ok).toBe(false);
    expect((await emitAck(socket, 'room:leave', {})).ok).toBe(true);
    expect((await emitAck(socket, 'room:join', { roomId: session.roomId })).ok).toBe(false);
    expect((await emitAck(socket, 'room:create', {})).ok).toBe(true);
  });

  it('新连接接管座位后，旧连接失效，私有应牌和倒计时只重放给行动者', async () => {
    const harness = await createHarness({});
    const { sockets, joins, roomId } = await createFourPlayerGame(harness, 'dahua');
    const first = once(sockets[0], 'game:turn');
    await Promise.all(sockets.map(socket => emitAck(socket, 'room:ready', {})));
    const actor = ((await first).payload as { seat: number }).seat;
    for (const index of [(actor + 1) % 4, actor]) {
      const replacement = await connect(harness);
      const controls: string[] = [];
      replacement.on('game:deadline', () => controls.push('deadline'));
      replacement.on('game:turn-control', () => controls.push('control'));
      const replaced = once(sockets[index], 'room:replaced');
      const result = await emitAck(replacement, 'room:join', { roomId, playerToken: joins[index].playerToken });
      expect(result.reconnected).toBe(true);
      await withTimeout(replaced, 500);
      expect(controls).toEqual(actor === index ? ['control', 'deadline'] : []);
      expect((await emitAck(sockets[index], 'room:leave', {})).ok).toBe(false);
    }
  });
});

describe('设备接管与公开战绩接口', () => {
  it('并发接管仅一次成功，同时撤销原设备的大厅和房间会话，失败设备仍保留自身身份', async () => {
    const h = await createHarness();
    const [old, lobby, a, b] = await Promise.all(Array.from({ length: 4 }, () => connect(h)));
    const { playerToken } = await emitAck(old, 'room:create', { nickname: '原身份' });
    await emitAck(lobby, 'identity:check', { playerToken });
    const previous = await Promise.all([a, b].map(async (socket, i) => {
      const account = await emitAck(socket, 'room:create', { nickname: '本地' + i });
      await emitAck(socket, 'room:leave', {});
      return account.playerToken;
    }));
    const notices = Promise.all([old, lobby].map(socket => once(socket, 'identity:revoked')));
    const { code } = await emitAck(old, 'identity:issue', { playerToken });
    const next = ['t_' + '1'.repeat(64), 't_' + '2'.repeat(64)];
    const replies = await Promise.all([a, b].map((s, i) => emitAck(s, 'identity:bind', { code, next: next[i] })));
    await withTimeout(notices, 1000);
    expect(replies.filter(r => r.ok)).toHaveLength(1);
    const winner = replies.findIndex(r => r.ok);
    const loser = 1 - winner;
    expect(replies[loser].error).toContain('已使用');
    expect(h.appServer.database.authenticate(playerToken)).toBeUndefined();
    expect(h.appServer.database.authenticate(next[winner])?.nickname).toBe('原身份');
    expect(h.appServer.database.authenticate(next[loser])).toBeUndefined();
    expect(h.appServer.database.authenticate(previous[loser])?.nickname).toBe('本地' + loser);
  });

  it('连续错误限流跨重连生效，且不会消耗有效的迁移码', async () => {
    const h = await createHarness();
    const [old, receiver] = await Promise.all([connect(h), connect(h, '10.0.0.1')]);
    const { playerToken } = await emitAck(old, 'room:create', { nickname: '原身份' });
    const { code } = await emitAck(old, 'identity:issue', { playerToken });
    const next = 't_' + '9'.repeat(64);
    expect((await emitAck(receiver, 'identity:bind', { code, next: playerToken })).ok).toBe(false);
    for (let i = 0; i < 9; i++) {
      expect((await emitAck(receiver, 'identity:bind', { code: '123', next })).error).toContain('格式错误');
    }
    expect((await emitAck(receiver, 'identity:bind', { code, next })).error).toContain('尝试次数过多');
    // 同来源断开重连仍受 60 秒限流约束，不能通过新连接绕过
    receiver.disconnect();
    const sameIp = await connect(h, '10.0.0.1');
    expect((await emitAck(sameIp, 'identity:bind', { code, next })).error).toContain('尝试次数过多');
    expect(h.appServer.database.authenticate(playerToken)?.nickname).toBe('原身份');
    // 其他设备仍可使用未被消耗的有效迁移码完成接管
    expect((await emitAck(await connect(h, '10.0.0.2'), 'identity:bind', { code, next })).ok).toBe(true);
  });

  it('仅调用 identity:issue 而未先校验的大厅连接，在身份被接管时仍收到实时撤销通知', async () => {
    const h = await createHarness();
    const creator = await connect(h);
    const { playerToken } = await emitAck(creator, 'room:create', { nickname: '仅发码' });
    await emitAck(creator, 'room:leave', {});
    creator.disconnect();
    const issuer = await connect(h, '10.0.0.8');
    const issued = await emitAck(issuer, 'identity:issue', { playerToken });
    expect(issued).toMatchObject({ ok: true, code: expect.any(String), expiresAt: expect.any(Number) });
    expect(JSON.stringify(issued)).not.toContain(playerToken);
    const revoked = once(issuer, 'identity:revoked');
    const receiver = await connect(h, '10.0.0.9');
    expect((await emitAck(receiver, 'identity:bind', { code: issued.code, next: 't_' + 'd'.repeat(64) })).ok).toBe(true);
    await withTimeout(revoked, 500);
  });

  it('旧连接立即丧失座位，新设备找回原手牌且私有凭证不出现在公共报文、战绩或排行', async () => {
    const h = await createHarness();
    const { sockets, joins, roomId } = await createFourPlayerGame(h, 'dahua');
    const [original, peer] = sockets;
    const old = joins[0].playerToken;
    const incoming = await connect(h);
    const other = await emitAck(incoming, 'room:create', { nickname: '另一个身份' });
    const deal = once(original, 'game:deal');
    const packets: unknown[] = [];
    peer.onAny((event, data) => packets.push({ event, data }));
    await Promise.all(sockets.map(s => emitAck(s, 'room:ready', {})));
    const { code } = await emitAck(original, 'identity:issue', { playerToken: old });
    const next = 't_' + 'c'.repeat(64);
    expect((await emitAck(incoming, 'identity:bind', { code, next })).ok).toBe(false);
    await emitAck(incoming, 'room:leave', {});
    expect((await emitAck(incoming, 'identity:bind', { code: '123', next })).ok).toBe(false);
    expect((await emitAck(incoming, 'identity:check', { playerToken: other.playerToken })).nickname).toBe('另一个身份');
    const revoked = once(original, 'identity:revoked');
    expect(await emitAck(incoming, 'identity:bind', { code, next })).toEqual({ ok: true, nickname: '玩家1' });
    await withTimeout(revoked, 500);
    for (const [event, payload] of [
      ['game:pass', {}], ['room:join', { roomId, playerToken: old }], ['room:create', { playerToken: old }],
      ['identity:issue', { playerToken: old }], ['identity:bind', { code, next: 't_' + 'a'.repeat(64) }],
      ['chat:send', { text: '旧设备' }],
    ] as const) expect((await emitAck(original, event, payload)).ok).toBe(false);
    const replay = once(incoming, 'game:deal');
    expect(await emitAck(incoming, 'room:join', { playerToken: next, roomId }))
      .toMatchObject({ ok: true, playerToken: next, seat: 0, reconnected: true });
    expect(await withTimeout(replay, 500)).toEqual(await deal);
    h.appServer.database.recordMatch({
      roomId: '1111', mode: 'dahua', rankings: [0, 1, 2, 3], scoreChanges: [4, 2, -2, -4],
      players: joins.map(({ playerToken }, seat) => ({ seat, nickname: '玩家' + (seat + 1), token: playerToken })),
    });
    const get = async (path: string, key?: string) => (await fetch(h.url + path,
      { headers: key ? { Authorization: 'Bearer ' + key } : {} })).json();
    const board = await get('/api/leaderboard?profiles=1');
    const id = board.players[0].publicId;
    const otherStats = await get('/api/stats/' + id);
    expect(otherStats).toEqual(await get('/api/stats', next));
    expect(otherStats.stats).toMatchObject({ score: 4, games: 1, firsts: 1, winRate: 1 });
    expect(Object.keys(otherStats.stats.recent[0]).sort()).toEqual(['createdAt', 'mode', 'rank', 'scoreChange']);
    expect((await get('/api/stats/' + old)).ok).toBe(false);
    expect((await get('/api/stats', old)).ok).toBe(false);
    expect((await get('/api/matches?token=' + old)).matches).toEqual([]);
    expect((await get('/api/matches', id)).matches).toEqual([]);
    expect((await emitAck(original, 'room:create', { playerToken: id })).ok).toBe(false);
    const history = await get('/api/matches', next);
    expect(history.matches).toHaveLength(1);
    const publicData = JSON.stringify({ board, otherStats, history, packets });
    for (const secret of [code, next, other.playerToken, ...joins.map(j => j.playerToken)]) {
      expect(publicData).not.toContain(secret);
    }
  });
});
