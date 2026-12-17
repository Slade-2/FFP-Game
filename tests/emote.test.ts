import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { io, type Socket } from 'socket.io-client';
import { createAppServer } from '../server';
import type { HoldemState } from '../server/holdem';
import { EMOTE_COOLDOWN_MS, EMOTE_KINDS, type EmoteEvent } from '../server/room';

let server: ReturnType<typeof createAppServer>;
let url: string;
const clients: Socket[] = [];

beforeEach(async () => {
  server = createAppServer({ dbPath: ':memory:' });
  await new Promise<void>(resolve => server.httpServer.listen(0, '127.0.0.1', resolve));
  url = 'http://127.0.0.1:' + (server.httpServer.address() as AddressInfo).port;
});

afterEach(async () => {
  server.rooms.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const socket of clients.splice(0)) socket.disconnect();
  await new Promise<void>(resolve => server.io.close(() => resolve()));
  server.database.close();
});

function once<T>(socket: Socket, event: string): Promise<T> {
  return new Promise(resolve => socket.once(event, resolve));
}

async function connect(entry = 'normal', ip?: string) {
  const socket = io(url, {
    transports: ['websocket'],
    forceNew: true,
    query: { entry },
    ...(ip ? { extraHeaders: { 'x-forwarded-for': ip } } : {}),
  });
  clients.push(socket);
  await once(socket, 'connect');
  return socket;
}

async function send(socket: Socket, event: string, data: object = {}) {
  return socket.emitWithAck(event, data);
}

async function createRoom(n: number, mode = 'holdem', entry = 'normal') {
  const seats = await Promise.all(Array.from({ length: n }, () => connect(entry)));
  const session = await send(seats[0], 'room:create', { mode, nickname: '玩家0' });
  const tokens = [session.playerToken as string];
  for (let i = 1; i < n; i++) {
    const joined = await send(seats[i], 'room:join', { roomId: session.roomId, nickname: '玩家' + i });
    tokens.push(joined.playerToken as string);
  }
  return { seats, tokens, roomId: session.roomId as string };
}

function holdemState(socket: Socket) {
  return once<HoldemState>(socket, 'holdem:state');
}

async function startHoldem(seats: Socket[]) {
  const updates = seats.map(holdemState);
  expect(await send(seats[0], 'holdem:start')).toEqual({ ok: true });
  return Promise.all(updates);
}

async function startMode(seats: Socket[], mode: string) {
  if (mode === 'holdem') {
    await startHoldem(seats);
  } else {
    const missing = 4 - seats.length;
    for (let i = 0; i < missing; i++) await send(seats[0], 'room:add-bot');
    await Promise.all(seats.map(s => send(s, 'room:ready')));
  }
}

describe('全屏表情 Socket.IO 服务端校验', () => {
  it.each(['dahua', 'dapengyou', 'tribute', 'holdem'])('%s 四种玩法权限、观战标识、同桌广播与参数防伪校验一致', async mode => {
    const { seats, roomId } = await createRoom(2, mode);
    const [host, peer] = seats;
    const viewer = await connect('normal', '10.1.0.1');
    const outsider = await connect('normal', '10.1.0.2');
    const leaks: EmoteEvent[] = [];
    outsider.on('emote:show', item => leaks.push(item));

    await send(viewer, 'room:join', { roomId, spectator: true, nickname: '茶客观众' });

    // 等待中不可发送表情
    expect(await send(host, 'emote:send', { roomId, kind: 'tea' })).toEqual({ ok: false, error: '只能在对局中发送表情' });
    expect(await send(viewer, 'emote:send', { roomId, kind: 'tea' })).toEqual({ ok: false, error: '只能在对局中发送表情' });

    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    await startMode(seats, mode);

    // 非法参数与房间外发送均被拒绝
    for (const invalid of [{ kind: 'fire' }, { kind: 'water' }, { kind: '' }, { kind: 123 }, { roomId: '' }, { roomId: '999999' }]) {
      expect((await send(host, 'emote:send', { roomId, kind: 'tea', ...invalid })).ok).toBe(false);
    }
    expect((await send(outsider, 'emote:send', { roomId, kind: 'tea' })).ok).toBe(false);

    // 观战者发送时忽略客户端伪造的 from / spectator / nickname
    const watchBroadcast = Promise.all([host, peer, viewer].map(s => once<EmoteEvent>(s, 'emote:show')));
    const watchReply = await send(viewer, 'emote:send', {
      roomId, kind: 'admire', from: 0, spectator: false, nickname: '冒充房主',
    });
    expect(watchReply).toEqual({ ok: true, cooldownMs: EMOTE_COOLDOWN_MS });
    for (const ev of await watchBroadcast) {
      expect(ev).toEqual({ kind: 'admire', from: -1, nickname: '茶客观众', spectator: true });
    }

    // 在座玩家发送时带准确座位号且 spectator 为 false
    const seatBroadcast = Promise.all([host, peer, viewer].map(s => once<EmoteEvent>(s, 'emote:show')));
    const seatReply = await send(host, 'emote:send', {
      roomId, kind: 'fortune', from: 3, spectator: true, nickname: '伪装观众',
    });
    expect(seatReply).toEqual({ ok: true, cooldownMs: EMOTE_COOLDOWN_MS });
    for (const ev of await seatBroadcast) {
      expect(ev).toEqual({ kind: 'fortune', from: 0, nickname: '玩家0', spectator: false });
    }

    // 确认 6 种表情类型均可发送（推进冷却后依次覆盖剩余种类）
    for (const kind of EMOTE_KINDS) {
      vi.advanceTimersByTime(EMOTE_COOLDOWN_MS);
      const recv = once<EmoteEvent>(viewer, 'emote:show');
      const r = await send(peer, 'emote:send', { roomId, kind });
      expect(r).toEqual({ ok: true, cooldownMs: EMOTE_COOLDOWN_MS });
      expect(await recv).toEqual({ kind, from: 1, nickname: '玩家1', spectator: false });
    }

    // 房间外从未泄露
    expect(leaks).toEqual([]);
  });

  it('冷却限制、顶号重连防绕过、观战并发上限与真人隔离，且与扔道具和出牌计时互不干扰', async () => {
    const { seats, tokens, roomId } = await createRoom(2, 'holdem');
    const spectators = await Promise.all(Array.from({ length: 3 }, (_, i) => connect('normal', `10.2.0.${i + 1}`)));
    for (let i = 0; i < spectators.length; i++) {
      expect((await send(spectators[i], 'room:join', { roomId, nickname: `观战${i}`, spectator: true })).ok).toBe(true);
    }

    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const [before] = await startHoldem(seats);

    // 在座玩家发送表情后立即连发被冷却拦截，但不影响同一秒内扔道具
    expect((await send(seats[0], 'emote:send', { roomId, kind: 'tea' })).ok).toBe(true);
    expect((await send(seats[0], 'emote:send', { roomId, kind: 'cheer' })).error).toContain('秒再发表情');
    expect((await send(seats[0], 'interaction:throw', { roomId, target: 1, kind: 'tomato' })).ok).toBe(true);

    // 反向验证：玩家 1 先扔道具，依然可以立刻发表情（两者冷却独立）
    expect((await send(seats[1], 'interaction:throw', { roomId, target: 0, kind: 'egg' })).ok).toBe(true);
    expect((await send(seats[1], 'emote:send', { roomId, kind: 'hurry' })).ok).toBe(true);

    // 同账号新连接顶号重连不能重置表情冷却，旧连接也被拒绝
    const replacement = await connect('normal', '10.2.0.99');
    const replay = holdemState(replacement);
    await send(replacement, 'room:join', { roomId, playerToken: tokens[0] });
    expect((await replay).turnId).toBe(before.turnId);
    expect((await send(replacement, 'emote:send', { roomId, kind: 'chill' })).error).toContain('秒再发表情');
    expect((await send(seats[0], 'emote:send', { roomId, kind: 'chill' })).ok).toBe(false);

    // 观战并发上限为 2：第 3 名不同 IP 观战者被拦截，但在座玩家不受观战上限阻塞
    expect((await send(spectators[0], 'emote:send', { roomId, kind: 'tea' })).ok).toBe(true);
    expect((await send(spectators[1], 'emote:send', { roomId, kind: 'admire' })).ok).toBe(true);
    expect((await send(spectators[2], 'emote:send', { roomId, kind: 'cheer' })).error).toContain('观战表情太多');

    // 推进冷却时间后观战与真人均恢复可发
    vi.advanceTimersByTime(EMOTE_COOLDOWN_MS);
    expect((await send(spectators[2], 'emote:send', { roomId, kind: 'cheer' })).ok).toBe(true);
    expect((await send(replacement, 'emote:send', { roomId, kind: 'chill' })).ok).toBe(true);

    // 确认期间德州行动编号、行动位和倒计时截止时间完全未受影响
    const check = holdemState(replacement);
    await send(replacement, 'room:join', { roomId, playerToken: tokens[0] });
    expect(await check).toMatchObject({ turnId: before.turnId, deadline: before.deadline, actor: before.actor });
  });

  it('匿名观战多连接或断线重连不能绕过表情冷却，且观战满额时不阻塞在座玩家', async () => {
    const { seats, roomId } = await createRoom(2, 'holdem');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    await startHoldem(seats);

    const ip = '10.3.3.3';
    const g1 = await connect('normal', ip);
    const g2 = await connect('normal', ip);
    expect((await send(g1, 'room:join', { roomId, nickname: '游客A', spectator: true })).ok).toBe(true);
    expect((await send(g2, 'room:join', { roomId, nickname: '游客B', spectator: true })).ok).toBe(true);

    expect((await send(g1, 'emote:send', { roomId, kind: 'tea' })).ok).toBe(true);
    // 同来源第二连接不能连发
    expect((await send(g2, 'emote:send', { roomId, kind: 'fortune' })).error).toContain('秒再发表情');

    // 断开重连不能重置冷却
    g1.disconnect();
    const g3 = await connect('normal', ip);
    expect((await send(g3, 'room:join', { roomId, nickname: '游客C', spectator: true })).ok).toBe(true);
    expect((await send(g3, 'emote:send', { roomId, kind: 'cheer' })).error).toContain('秒再发表情');

    // 再来两个不同 IP 观战者验证 2/2 满额拦截，同时确认在座玩家仍可发送
    const otherSpec = await connect('normal', '10.3.3.4');
    const thirdSpec = await connect('normal', '10.3.3.5');
    expect((await send(otherSpec, 'room:join', { roomId, nickname: '游客D', spectator: true })).ok).toBe(true);
    expect((await send(thirdSpec, 'room:join', { roomId, nickname: '游客E', spectator: true })).ok).toBe(true);
    expect((await send(otherSpec, 'emote:send', { roomId, kind: 'admire' })).ok).toBe(true);
    expect((await send(thirdSpec, 'emote:send', { roomId, kind: 'cheer' })).error).toContain('观战表情太多');
    expect((await send(seats[0], 'emote:send', { roomId, kind: 'hurry' })).ok).toBe(true);
  });

  it('离开房间后不可发、结算阶段不可发，观战者入座后下一局以真人身份发送表情', async () => {
    const { seats, roomId } = await createRoom(1, 'holdem');
    const [host] = seats;
    const viewer = await connect('normal', '10.4.0.1');
    const joinWatch = await send(viewer, 'room:join', { roomId, nickname: '上桌观战', spectator: true });
    expect(joinWatch.ok).toBe(true);

    // 观战者先坐下成为 1 号位
    const sat = await send(viewer, 'room:sit', { nickname: '上桌观战' });
    expect(sat).toMatchObject({ ok: true, seat: 1 });

    // 开局后以在座玩家身份发送表情，spectator 必须为 false 且 from === 1
    await startHoldem([host, viewer]);
    const recv = once<EmoteEvent>(host, 'emote:show');
    expect((await send(viewer, 'emote:send', { roomId, kind: 'fortune' })).ok).toBe(true);
    expect(await recv).toEqual({ kind: 'fortune', from: 1, nickname: '上桌观战', spectator: false });

    // 房间进入结束状态（对手全下输光或离桌前模拟退房）
    const leaver = await connect('normal', '10.4.0.2');
    await send(leaver, 'room:join', { roomId, nickname: '退场观众', spectator: true });
    await send(leaver, 'room:leave');
    expect((await send(leaver, 'emote:send', { roomId, kind: 'tea' })).ok).toBe(false);

    // 4 人局结束后 phase === 'over' 时拒绝发送表情
    const four = await createRoom(1, 'dahua');
    await startMode(four.seats, 'dahua');
    const roomObj = (server.rooms as unknown as { rooms: Map<string, { game: { phase: string } | null }> }).rooms.get(four.roomId)!;
    roomObj.game!.phase = 'over';
    expect(await send(four.seats[0], 'emote:send', { roomId: four.roomId, kind: 'tea' })).toEqual({
      ok: false, error: '只能在对局中发送表情',
    });
  });

  it('进贡换牌阶段同样允许在座玩家与观战者发送全屏表情', async () => {
    const { seats, roomId } = await createRoom(1, 'tribute');
    const [host] = seats;
    const viewer = await connect('normal', '10.5.0.1');
    await send(viewer, 'room:join', { roomId, nickname: '贡牌围观', spectator: true });
    await startMode(seats, 'tribute');

    // 模拟已进入换牌阶段（tribute）
    const roomObj = (server.rooms as unknown as { rooms: Map<string, { game: { phase: string } | null }> }).rooms.get(roomId)!;
    roomObj.game!.phase = 'tribute';

    const pRecv = once<EmoteEvent>(viewer, 'emote:show');
    expect((await send(host, 'emote:send', { roomId, kind: 'tea' })).ok).toBe(true);
    expect(await pRecv).toEqual({ kind: 'tea', from: 0, nickname: '玩家0', spectator: false });

    const sRecv = once<EmoteEvent>(host, 'emote:show');
    expect((await send(viewer, 'emote:send', { roomId, kind: 'chill' })).ok).toBe(true);
    expect(await sRecv).toEqual({ kind: 'chill', from: -1, nickname: '贡牌围观', spectator: true });
  });
});
