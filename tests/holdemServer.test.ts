import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { io, type Socket } from 'socket.io-client';
import { createAppServer } from '../server';
import { RoomChat, type ChatMessage } from '../server/chat';
import type { HoldemState, TournamentResult } from '../server/holdem';
import * as rules from '../server/holdemRules';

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

async function room(n: number, mode = 'holdem', entry = 'normal') {
  const seats = await Promise.all(Array.from({ length: n }, () => connect(entry)));
  const session = await send(seats[0], 'room:create', { mode, nickname: '玩家0' });
  const tokens = [session.playerToken];
  for (let i = 1; i < n; i++) {
    const joined = await send(seats[i], 'room:join', { roomId: session.roomId, nickname: '玩家' + i });
    tokens.push(joined.playerToken);
  }
  return { seats, tokens, roomId: session.roomId };
}

function deck(input: string) {
  return input.split(' ').map(([r, s]) => ({ r: '456789TJQKA23'.indexOf(r), s: 'dchs'.indexOf(s) }));
}

function state(socket: Socket) {
  return once<HoldemState>(socket, 'holdem:state');
}

async function start(seats: Socket[]) {
  const updates = seats.map(state);
  expect(await send(seats[0], 'holdem:start')).toEqual({ ok: true });
  return Promise.all(updates);
}

describe('德州扑克 Socket.IO', () => {
  it('拒绝机器人、单人开赛、非房主、超过六人、中途加入和旧玩法指令', async () => {
    const host = await connect();
    const test = await connect('test');
    for (const socket of [host, test]) {
      expect((await send(socket, 'room:create', { mode: 'holdem', withBots: true })).ok).toBe(false);
    }
    const { roomId } = await send(host, 'room:create', { mode: 'holdem' });
    for (const event of ['room:add-bot', 'room:ready', 'holdem:start']) {
      expect((await send(host, event)).ok).toBe(false);
    }
    const seats = [host];
    for (let seat = 1; seat <= 5; seat++) {
      const client = await connect();
      seats.push(client);
      expect(await send(client, 'room:join', { roomId })).toMatchObject({ ok: true, seat });
    }
    const other = await connect();
    expect((await send(other, 'room:join', { roomId })).ok).toBe(false);
    expect((await send(seats[1], 'holdem:start')).ok).toBe(false);
    const states = await start(seats);
    expect(states[0].players).toHaveLength(6);
    for (const event of ['holdem:start', 'room:ready', 'game:pass', 'game:rematch']) {
      expect((await send(host, event)).ok).toBe(false);
    }
    expect((await send(seats[5], 'room:leave')).ok).toBe(true);
    expect(await send(other, 'room:join', { roomId })).toMatchObject({ ok: false, error: '对局已开始，无法加入' });
  });

  it('报文只发本人底牌，非法和过时动作不改变状态，接管恢复翻牌及当前下注', async () => {
    const { seats, tokens, roomId } = await room(3);
    const packets: unknown[] = [];
    seats[0].onAny((event, data) => packets.push([event, data]));
    const initial = await start(seats);
    for (const [i, snapshot] of initial.entries()) {
      expect(snapshot.players.map(p => p.cards.length)).toEqual([0, 1, 2].map(s => s === i ? 2 : 0));
      expect(snapshot.deadline - snapshot.serverNow).toBeGreaterThan(29_900);
    }
    const serialized = JSON.stringify(packets);
    for (const token of tokens) expect(serialized).not.toContain(token);
    for (const i of [1, 2]) {
      for (const card of initial[i].players[i].cards) expect(serialized).not.toContain(JSON.stringify(card));
    }
    const first = initial[0];
    const actor = seats[first.actor!];
    const payload = { turnId: first.turnId, action: 'raise', amount: 40 };
    expect((await send(seats[(first.actor! + 1) % 3], 'holdem:action', payload)).ok).toBe(false);
    for (const invalid of [
      {}, { ...payload, turnId: 'old' }, { ...payload, amount: 39 }, { ...payload, amount: 1501 },
      { ...payload, amount: '40' }, { ...payload, action: 'allin' }, { turnId: first.turnId, action: 'check' },
    ]) expect((await send(actor, 'holdem:action', invalid)).ok).toBe(false);
    expect(packets.filter(p => (p as string[])[0] === 'holdem:state')).toHaveLength(1);
    let current = first;
    for (const action of ['call', 'call', 'check', 'raise']) {
      const next = state(seats[0]);
      const data = { turnId: current.turnId, action, amount: action === 'raise' ? 80 : undefined };
      expect((await send(seats[current.actor!], 'holdem:action', data)).ok).toBe(true);
      current = await next;
    }
    expect(current.board).toHaveLength(3);
    expect(current.pots).toEqual([140]);
    const replacement = await connect();
    const replay = state(replacement);
    const replaced = once(seats[0], 'room:replaced');
    expect(await send(replacement, 'room:join', { roomId, playerToken: tokens[0] })).toMatchObject({ reconnected: true, seat: 0 });
    await replaced;
    const restored = await replay;
    expect(restored).toEqual({ ...current, serverNow: restored.serverNow });
    expect((await send(seats[0], 'holdem:action', { turnId: current.turnId, action: 'fold' })).ok).toBe(false);
  });

  it('房主与行动者断开仍按 30 秒托管，重连不重置计时，下一手照常扣盲', async () => {
    const { seats, tokens, roomId } = await room(3);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const initial = await start(seats);
    const first = initial[0].actor!;
    const observer = seats.find((_, i) => i !== first && i !== 0)!;
    const offline = once(observer, 'room:state');
    seats[first].disconnect();
    await offline;
    if (first !== 0) seats[0].disconnect();
    const next = state(observer);
    vi.advanceTimersByTime(30_000);
    const folded = await next;
    expect(folded.players[first]).toMatchObject({ folded: true, action: 'fold' });
    vi.advanceTimersByTime(2000);
    const back = await connect();
    const replay = state(back);
    expect(await send(back, 'room:join', { roomId, playerToken: tokens[first] })).toMatchObject({ reconnected: true });
    const restored = await replay;
    expect(restored.deadline - restored.serverNow).toBe(28_000);
    expect(restored.players[first].cards).toEqual(initial[first].players[first].cards);
    expect(restored.players.filter(p => p.cards.length)).toHaveLength(1);
    const end = state(back);
    vi.advanceTimersByTime(28_000);
    expect((await end).result?.showdown).toBe(false);
    const nextHand = state(back);
    vi.advanceTimersByTime(7000);
    expect(await nextHand).toMatchObject({ handNumber: 2, button: initial[0].smallSeat, pots: [30] });
  });

  it('三人并列结算只入账一次，战绩区分人数及名次，赛后换人重开重置筹码', async () => {
    const { roomId, seats, tokens } = await room(3);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.spyOn(rules, 'shuffleDeck').mockReturnValueOnce(deck('Ad Kd Qd Ac Kc Qc 4h 2d 3c 7h 5c 9s 6c Td'));
    let [current] = await start(seats);
    for (let i = 0; i < 3; i++) {
      const update = state(seats[0]);
      const action = { turnId: current.turnId, action: 'allin' };
      expect((await send(seats[current.actor!], 'holdem:action', action)).ok).toBe(true);
      current = await update;
    }
    expect(current.players.every(p => p.cards.length === 2)).toBe(true);
    const over = once<TournamentResult>(seats[0], 'holdem:over');
    vi.advanceTimersByTime(7000);
    const final = await over;
    expect(final.map(p => p.rank)).toEqual([1, 2, 2]);
    expect(final.map(p => p.scoreChange)).toEqual([4, -2, -2]);
    expect(server.database.leaderboard().map(p => p.score)).toEqual([4, -2, -2]);
    const loser = tokens[final[2].seat];
    const history = await (await fetch(url + '/api/matches', { headers: { Authorization: 'Bearer ' + loser } })).json();
    expect(history.matches).toMatchObject([{ mode: 'holdem', playerCount: 3, rank: 2, scoreChange: -2, players: final }]);
    expect(JSON.stringify(history)).not.toContain(loser);
    expect((await send(seats[1], 'room:leave')).ok).toBe(true);
    const newcomer = await connect();
    expect(await send(newcomer, 'room:join', { roomId })).toMatchObject({ ok: true, seat: 1 });
    const [again] = await start([seats[0], newcomer, seats[2]]);
    expect(again.handNumber).toBe(1);
    expect(again.players.map(p => p.chips + p.bet)).toEqual([1500, 1500, 1500]);
    expect(server.database.listMatches(loser)).toHaveLength(1);
  });

  it('淘汰后离开再重连，保留名次和观战权，不能行动、补位或看到其他底牌', async () => {
    const { roomId, seats, tokens } = await room(3);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.spyOn(rules, 'shuffleDeck').mockReturnValueOnce(deck('Kd Ad Qd Kc Ac Qc 4h 2d 3c 7h 5c 9s 6c Td'));
    let [current] = await start(seats);
    const out = current.smallSeat;
    for (const action of ['fold', 'allin', 'call']) {
      const next = state(seats[out]);
      expect((await send(seats[current.actor!], 'holdem:action', { turnId: current.turnId, action })).ok).toBe(true);
      current = await next;
    }
    expect(current.players[out].rank).toBe(3);
    expect((await send(seats[out], 'room:leave')).ok).toBe(true);
    vi.advanceTimersByTime(7000);
    const back = await connect();
    expect((await send(back, 'room:join', { roomId })).ok).toBe(false);
    const replay = state(back);
    expect(await send(back, 'room:join', { roomId, playerToken: tokens[out] })).toMatchObject({ reconnected: true, seat: out });
    const restored = await replay;
    expect(restored).toMatchObject({ handNumber: 2, actor: current.bigSeat, options: null });
    expect(restored.players[out]).toMatchObject({ chips: 0, rank: 3 });
    expect(restored.players.every(p => p.cards.length === 0)).toBe(true);
    expect((await send(back, 'holdem:action', { turnId: restored.turnId, action: 'fold' })).ok).toBe(false);
    expect((await send(back, 'chat:send', { text: '好牌！' })).ok).toBe(true);
  });

  it('所有参赛者均离线仍能一直托管至结束，原有战绩保留，积分只累计一次', async () => {
    const { seats, tokens } = await room(2);
    server.database.recordMatch({
      roomId: '1000', mode: 'dahua', rankings: [0, 1, 2, 3], scoreChanges: [4, 2, -2, -4],
      players: [...tokens, 'other2', 'other3'].map((token, seat) => ({ seat, nickname: '玩家' + seat, token })),
    });
    const old = server.database.listMatches(tokens[0])[0];
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.spyOn(rules, 'shuffleDeck').mockImplementation(() => deck('Kd Ad Kc Ac 4h 2d 3c 7h 5c 9s 6c Td'));
    await start(seats);
    for (const socket of seats) expect((await send(socket, 'room:leave')).ok).toBe(true);
    vi.advanceTimersByTime(2 * 60 * 60_000);
    const [latest, previous, ...others] = server.database.listMatches(tokens[0]);
    expect(latest).toMatchObject({ mode: 'holdem', playerCount: 2 });
    expect(Math.abs(latest.scoreChange)).toBe(2);
    expect(previous).toEqual(old);
    expect(others).toEqual([]);
    expect(server.database.listMatches(tokens[1])[0].scoreChange).toBe(-latest.scoreChange);
    expect(server.database.leaderboard().find(p => p.nickname === '玩家0')?.score).toBe(4 + latest.scoreChange);
  });

  it.each(['normal', 'test'])('%s 等待中转交房主，空座不计入新赛，只有正式房入账', async entry => {
    const { roomId, seats, tokens } = await room(4, 'holdem', entry);
    const transfer = once(seats[1], 'room:state');
    expect((await send(seats[0], 'room:leave')).ok).toBe(true);
    expect(await transfer).toMatchObject({ hostSeat: 1 });
    const offline = once(seats[1], 'room:state');
    seats[2].disconnect();
    await offline;
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.spyOn(rules, 'shuffleDeck').mockReturnValueOnce(deck('Kd Ad Kc Ac 4h 2d 3c 7h 5c 9s 6c Td'));
    let [current] = await start([seats[1], seats[3]]);
    expect(current.players.map(p => p.seat)).toEqual([1, 3]);
    const back = await connect(entry);
    expect((await send(back, 'room:join', { roomId, playerToken: tokens[2] })).ok).toBe(false);
    for (const action of ['allin', 'call']) {
      const next = state(seats[1]);
      expect((await send(seats[current.actor!], 'holdem:action', { turnId: current.turnId, action })).ok).toBe(true);
      current = await next;
    }
    const over = once<TournamentResult>(seats[1], 'holdem:over');
    vi.advanceTimersByTime(7000);
    const results = await over;
    expect(results.map(p => p.scoreChange)).toEqual([2, -2]);
    for (const row of results) {
      const records = server.database.listMatches(tokens[row.seat]);
      if (entry === 'test') expect(records).toEqual([]);
      else expect(records).toMatchObject([{ playerCount: 2, rank: row.rank, scoreChange: row.scoreChange }]);
    }
    expect(server.database.leaderboard().map(p => p.score))
      .toEqual(entry === 'test' ? [0, 0, 0, 0] : [2, 0, 0, -2]);
    const replay = once(back, 'holdem:over');
    expect((await send(back, 'room:join', { roomId, playerToken: tokens[1] })).ok).toBe(true);
    expect(await replay).toEqual(results);
  });
});

describe('房间聊天', () => {
  it.each(['dahua', 'dapengyou', 'tribute', 'holdem'])('%s 仅本房真人收发，服务端署名，入房重放', async mode => {
    const { roomId, seats } = await room(2, mode);
    const outsider = await connect();
    const leaks: ChatMessage[] = [];
    outsider.on('chat:message', msg => leaks.push(msg));
    expect((await send(outsider, 'chat:send', { roomId, text: '外来消息' })).ok).toBe(false);
    expect((await send(outsider, 'room:create')).ok).toBe(true);
    expect((await send(outsider, 'chat:send', { roomId, text: '跨房消息' })).ok).toBe(false);

    const text = '<img src=x onerror=alert(1)> & 👋';
    const received = once<ChatMessage>(seats[1], 'chat:message');
    expect((await send(seats[0], 'chat:send', { text, nickname: '冒名', seat: 1 })).ok).toBe(true);
    const message = await received;
    expect(message).toEqual({ id: 1, seat: 0, nickname: '玩家0', text, time: expect.any(Number) });
    const joiner = await connect();
    const history = once(joiner, 'chat:history');
    expect((await send(joiner, 'room:join', { roomId })).ok).toBe(true);
    expect(await history).toEqual([message]);
    expect(leaks).toEqual([]);
    expect((await send(joiner, 'room:leave')).ok).toBe(true);
    expect((await send(joiner, 'chat:send', { text: '离开' })).ok).toBe(false);
  });

  it('拒绝空白、非文本、超长与超频消息，接管连接不重置限流，超限消息不回放', async () => {
    const { roomId, seats, tokens } = await room(2);
    const received: string[] = [];
    seats[1].on('chat:message', msg => received.push(msg.text));
    for (const text of ['', '  ', null, {}, '字'.repeat(81), '😂'.repeat(81)]) {
      expect((await send(seats[0], 'chat:send', { text })).ok).toBe(false);
    }
    const allowed = ['😂'.repeat(80), '快点儿', '好牌', '👍'];
    for (const text of allowed) expect((await send(seats[0], 'chat:send', { text })).ok).toBe(true);
    expect((await send(seats[0], 'chat:send', { text: '刷屏' })).ok).toBe(false);
    const back = await connect();
    const history = once<ChatMessage[]>(back, 'chat:history');
    const replaced = once(seats[0], 'room:replaced');
    await send(back, 'room:join', { roomId, playerToken: tokens[0] });
    await replaced;
    const leaks: ChatMessage[] = [];
    seats[0].on('chat:message', msg => leaks.push(msg));
    expect((await history).map(m => m.text)).toEqual(allowed);
    expect((await send(back, 'chat:send', { text: '再刷' })).ok).toBe(false);
    expect((await send(seats[0], 'chat:send', { text: '旧页' })).ok).toBe(false);
    expect((await send(seats[1], 'chat:send', { text: '换我了' })).ok).toBe(true);
    expect(received).toEqual([...allowed, '换我了']);
    expect(leaks).toEqual([]);
  });

  it('房间关闭后，即使复用同一房号也无法读回旧消息', async () => {
    const socket = await connect();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const first = await send(socket, 'room:create', { mode: 'holdem' });
    expect((await send(socket, 'chat:send', { text: '旧房间' })).ok).toBe(true);
    expect((await send(socket, 'room:leave')).ok).toBe(true);
    const history = once(socket, 'chat:history');
    const second = await send(socket, 'room:create', { mode: 'dahua' });
    expect(second.roomId).toBe(first.roomId);
    expect(await history).toEqual([]);
  });

  it('历史仅保留本房最近 60 条，5 秒滑动窗口到期恢复发送', () => {
    const chat = new RoomChat();
    const sender = { seat: 1, token: 'a', nickname: '甲' };
    for (let i = 0; i < 64; i++) chat.send(sender, String(i), Math.floor(i / 4) * 5000);
    expect(chat.messages).toHaveLength(60);
    expect(chat.messages[0].id).toBe(5);
    expect(chat.messages[59].id).toBe(64);
    expect(JSON.stringify(chat.messages)).not.toContain('token');
    expect(new RoomChat().messages).toEqual([]);
  });

  it('比赛期间收发不改变轮次与行动截止时间，离开后不再收到消息', async () => {
    const { roomId, tokens, seats } = await room(2);
    const [initial] = await start(seats);
    const leaks: ChatMessage[] = [];
    seats[0].on('chat:message', msg => leaks.push(msg));
    await send(seats[0], 'room:leave');
    const text = '等你回来';
    expect((await send(seats[1], 'chat:send', { roomId, text })).ok).toBe(true);
    const back = await connect();
    const history = once<ChatMessage[]>(back, 'chat:history');
    const replay = state(back);
    await send(back, 'room:join', { roomId, playerToken: tokens[0] });
    expect((await history).map(m => m.text)).toEqual([text]);
    expect(await replay).toMatchObject({ deadline: initial.deadline, turnId: initial.turnId });
    expect(leaks).toEqual([]);
  });
});

describe('德州房主调整机器人', () => {
  it('仅房主可增减，最多六席，不可踢真人，房主离开后交给在线真人', async () => {
    const { seats, roomId } = await room(2);
    const [host, peer] = seats;
    expect((await send(peer, 'holdem:add-bot')).ok).toBe(false);
    for (let bot = 0; bot < 4; bot++) {
      const update = once<{ players: { isBot: boolean; nickname: string }[] }>(host, 'room:state');
      expect((await send(host, 'holdem:add-bot')).ok).toBe(true);
      const bots = (await update).players.filter(p => p.isBot);
      expect(bots).toHaveLength(bot + 1);
      expect(bots.every(p => p.nickname.startsWith('AI·'))).toBe(true);
    }
    expect((await send(host, 'holdem:add-bot')).ok).toBe(false);
    expect((await send(peer, 'holdem:remove-bot', { seat: 2 })).ok).toBe(false);
    for (const seat of [0, 1, -1, 6, '2', null, undefined]) {
      expect((await send(host, 'holdem:remove-bot', { seat })).ok).toBe(false);
    }
    expect((await send(host, 'holdem:remove-bot', { seat: 2 })).ok).toBe(true);
    await send(peer, 'room:leave');
    const later = await connect();
    await send(later, 'room:join', { roomId });
    const transfer = once(later, 'room:state');
    await send(host, 'room:leave');
    expect(await transfer).toMatchObject({ hostSeat: 1 });
    await start([later]);
    expect((await send(later, 'holdem:remove-bot', { seat: 3 })).ok).toBe(false);
    expect((await send(later, 'holdem:add-bot')).ok).toBe(false);
  });

  it.each([1, 2])('%i 名真人与机器人实战，原始名次可见，积分榜和历史只记录正式真人对手', async n => {
    const { seats, tokens } = await room(n);
    await send(seats[0], 'holdem:add-bot');
    const chat: unknown[] = [];
    seats[0].on('chat:message', message => chat.push(message));
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.spyOn(rules, 'shuffleDeck').mockReturnValueOnce(deck(
      (n === 2 ? 'Ad Kd Qd Ac Kc Qc' : 'Ad Kd Ac Kc') + ' 4h 2d 3c 7h 5c 9s 6c Td',
    ));
    let [current] = await start(seats);
    let acted = false;
    for (let i = 0; i < 6 && !current.result; i++) {
      const update = state(seats[0]);
      expect(current.players.find(p => p.seat === n)!.cards).toEqual([]);
      if (current.actor === n) {
        vi.advanceTimersByTime(2001);
        acted = true;
      } else {
        expect((await send(seats[current.actor!], 'holdem:action', { turnId: current.turnId, action: 'allin' })).ok).toBe(true);
      }
      current = await update;
    }
    expect(acted).toBe(true);
    expect(current.result?.showdown).toBe(true);
    const over = once<TournamentResult>(seats[0], 'holdem:over');
    vi.advanceTimersByTime(7000);
    const results = await over;
    expect(results.find(p => p.seat === n)).toMatchObject({ isBot: true, scoreChange: 0 });
    expect(results.reduce((sum, p) => sum + p.scoreChange, 0)).toBe(0);
    expect(server.database.leaderboard()).toHaveLength(n);
    expect(chat).toEqual([]);
    for (const row of results.filter(p => !p.isBot)) {
      const matches = server.database.listMatches(tokens[row.seat]);
      if (n === 1) expect(matches).toEqual([]);
      else {
        expect(matches).toMatchObject([{ playerCount: 2, rank: row.humanRank, scoreChange: row.scoreChange }]);
        expect(matches[0].players.some(p => p.seat === n)).toBe(false);
        const stored = server.database.authenticate(tokens[row.seat])!;
        expect(stored.score).toBe(row.scoreChange);
        expect(server.database.stats(stored).firsts).toBe(row.rank === 1 ? 1 : 0);
      }
    }
  });
});

describe('观战与互动隔离', () => {
  it.each(['dahua', 'dapengyou', 'tribute'])('%s 满座与中途观战均无手牌、暗队友、私有控制或身份凭证', async mode => {
    const { seats, tokens, roomId } = await room(4, mode);
    const watch = { roomId, nickname: '观众', spectator: true };
    const viewer = await connect();
    const packets: unknown[] = [];
    viewer.onAny((event, data) => packets.push([event, data]));
    const update = once<{ players: object[]; spectatorCount: number }>(viewer, 'room:state');
    const join = await send(viewer, 'room:join', watch);
    expect(join).toMatchObject({ ok: true, spectator: true });
    expect(join.seat).toBeLessThan(0);
    expect(join).not.toHaveProperty('playerToken');
    expect((await update).players).toHaveLength(4);
    expect((await update).spectatorCount).toBe(1);
    expect((await send(viewer, 'room:sit')).ok).toBe(false);
    expect((await send(viewer, 'room:ready')).ok).toBe(false);
    expect((await send(viewer, 'room:add-bot')).ok).toBe(false);
    const deals = seats.map(s => once<{ cards: { r: number; s: number }[] }>(s, 'game:deal'));
    const first = once(viewer, 'game:turn');
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.99999);
    await Promise.all(seats.map(s => send(s, 'room:ready')));
    random.mockRestore();
    const hands = await Promise.all(deals);
    const caller = hands.findIndex(h => h.cards.some(c => !c.r && !c.s));
    if (mode !== 'dahua') {
      expect((await send(viewer, 'game:call', { r: 0, s: 1 })).ok).toBe(false);
      expect((await send(seats[caller], 'game:call', { r: 0, s: 1 })).ok).toBe(true);
    }
    expect(await first).toMatchObject({ seat: caller });
    const play = { cards: [{ r: 0, s: 0 }] };
    expect((await send(viewer, 'game:play', play)).ok).toBe(false);
    expect((await send(viewer, 'game:pass')).ok).toBe(false);
    expect((await send(viewer, 'game:rematch')).ok).toBe(false);
    const played = once(viewer, 'game:play');
    expect((await send(seats[caller], 'game:play', play)).ok).toBe(true);
    expect(await played).toMatchObject(play);
    const late = await connect();
    late.onAny((event, data) => packets.push([event, data]));
    const turn = once(late, 'game:turn');
    expect((await send(late, 'room:join', watch)).ok).toBe(true);
    expect(await turn).toMatchObject({ table: play, seat: (caller + 1) % 4 });
    const text = JSON.stringify(packets);
    expect(text).not.toMatch(/game:(hand|deal|team-reveal|deadline|turn-control|call-request)|teammateSeat|yourSeat/);
    for (const { cards } of hands) {
      for (const c of cards) {
        if (c.r || c.s > 1 || (mode === 'dahua' && c.s)) expect(text).not.toContain(JSON.stringify(c));
      }
    }
    for (const token of tokens) expect(text).not.toContain(token);
    expect(server.database.leaderboard()).toHaveLength(4);
    expect((await send(viewer, 'room:sit')).ok).toBe(false);
    expect((await send(viewer, 'room:leave')).ok).toBe(true);
    expect((await send(viewer, 'chat:send', { roomId, text: '消息' })).ok).toBe(false);
  });

  it('德州观战者看实时筹码与公共牌，仅摊牌后能看未弃牌的底牌，赛后可以转为参赛者', async () => {
    const { seats, tokens, roomId } = await room(3);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.spyOn(rules, 'shuffleDeck').mockReturnValueOnce(deck('Ad Kd Qd Ac Kc Qc 4h 2d 3c 7h 5c 9s 6c Td'));
    let [current] = await start(seats);
    const viewer = await connect();
    const packets: unknown[] = [];
    viewer.onAny((event, data) => packets.push([event, data]));
    const opening = state(viewer);
    expect((await send(viewer, 'room:join', { roomId, spectator: true, nickname: '小鱼' })).ok).toBe(true);
    const snapshot = await opening;
    expect(snapshot).toMatchObject({ actor: current.actor, turnId: '', options: null, deadline: current.deadline });
    expect(snapshot.players.map(p => p.cards)).toEqual([[], [], []]);
    expect(snapshot.players.map(p => p.bet)).toEqual(current.players.map(p => p.bet));
    for (const event of ['holdem:action', 'holdem:add-bot', 'holdem:start', 'room:sit']) {
      expect((await send(viewer, event, { action: 'fold', turnId: current.turnId })).ok).toBe(false);
    }
    const chat = once(seats[0], 'chat:message');
    await send(viewer, 'chat:send', { roomId, text: '加油', seat: 0, nickname: '冒名' });
    expect(await chat).toMatchObject({ seat: -1, nickname: '小鱼', spectator: true, text: '加油' });
    for (const token of tokens) expect(JSON.stringify(packets)).not.toContain(token);
    for (let i = 0; i < 3; i++) {
      const update = state(seats[0]);
      const broadcast = state(viewer);
      const data = { turnId: current.turnId, action: 'allin' };
      expect((await send(seats[current.actor!], 'holdem:action', data)).ok).toBe(true);
      current = await update;
      const publicState = await broadcast;
      expect(publicState.players.map(p => p.cards.length)).toEqual(i < 2 ? [0, 0, 0] : [2, 2, 2]);
      expect(publicState.board).toEqual(current.board);
      expect(publicState.options).toBeNull();
    }
    const result = once<TournamentResult>(viewer, 'holdem:over');
    vi.advanceTimersByTime(7000);
    expect(await result).toHaveLength(3);
    expect(server.database.leaderboard()).toHaveLength(3);
    expect(await send(viewer, 'room:sit')).toMatchObject({ ok: true, seat: 3 });
    const again = await start([...seats, viewer]);
    expect(again[3].players.map(p => p.cards.length)).toEqual([0, 0, 0, 2]);
  });

  it('弃牌底牌在摊牌后仍隐藏，跟注、翻牌和重进过程不泄密', async () => {
    const { seats, roomId } = await room(3);
    let [current] = await start(seats);
    const folded = current.actor!;
    const viewer = await connect();
    const watch = { roomId, spectator: true };
    await send(viewer, 'room:join', watch);
    for (const action of ['fold', 'call', 'check', 'allin', 'call']) {
      const update = state(seats[0]);
      const broadcast = state(viewer);
      expect((await send(seats[current.actor!], 'holdem:action', { action, turnId: current.turnId })).ok).toBe(true);
      current = await update;
      const publicState = await broadcast;
      expect(publicState.board).toEqual(current.board);
      expect(publicState.players[folded].cards).toEqual([]);
      if (!publicState.result) expect(publicState.players.every(p => !p.cards.length)).toBe(true);
      if (action === 'check') {
        expect(publicState.board).toHaveLength(3);
        await send(viewer, 'room:leave');
        const replay = state(viewer);
        await send(viewer, 'room:join', watch);
        expect(await replay).toMatchObject({ turnId: '', options: null, board: current.board });
        expect((await replay).players.every(p => !p.cards.length)).toBe(true);
      }
    }
  });

  it('观战互动上限与真人隔离、切换连接与冷却恢复均不改变德州行动编号和截止时间', async () => {
    const { seats, tokens, roomId } = await room(2);
    const spectators = await Promise.all(Array.from({ length: 4 }, (_, i) => connect('normal', `10.0.1.${i + 1}`)));
    const watch = { roomId, nickname: '围观', spectator: true };
    for (const spectator of spectators) await send(spectator, 'room:join', watch);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const [before] = await start(seats);
    const data = { roomId, target: 1, kind: 'tomato' };
    expect((await send(seats[0], 'interaction:throw', data)).ok).toBe(true);
    const replacement = await connect();
    const replay = state(replacement);
    await send(replacement, 'room:join', { roomId, playerToken: tokens[0] });
    expect((await replay).turnId).toBe(before.turnId);
    expect((await send(replacement, 'interaction:throw', data)).error).toContain('秒再互动');
    for (const watcher of spectators.slice(0, 3)) {
      expect((await send(watcher, 'interaction:throw', data)).ok).toBe(true);
    }
    expect((await send(spectators[3], 'interaction:throw', data)).error).toContain('互动太多');
    // 观战席满额时仍不阻塞在座真人发起互动
    expect((await send(seats[1], 'interaction:throw', { roomId, target: 0, kind: 'egg' })).ok).toBe(true);
    vi.advanceTimersByTime(4000);
    expect((await send(spectators[3], 'interaction:throw', data)).ok).toBe(true);
    expect((await send(replacement, 'interaction:throw', data)).ok).toBe(true);
    const after = state(replacement);
    await send(replacement, 'room:join', { roomId, playerToken: tokens[0] });
    expect(await after).toMatchObject({ turnId: before.turnId, deadline: before.deadline, actor: before.actor });
  });

  it('匿名观战重连或多连接不能绕过互动冷却与聊天限流，且不挤占真人额度', async () => {
    const { seats, roomId } = await room(2);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    await start(seats);
    const ip = '10.0.9.9';
    const g1 = await connect('normal', ip);
    const g2 = await connect('normal', ip);
    expect((await send(g1, 'room:join', { roomId, nickname: '游客A', spectator: true })).ok).toBe(true);
    expect((await send(g2, 'room:join', { roomId, nickname: '游客B', spectator: true })).ok).toBe(true);
    const data = { roomId, target: 1, kind: 'water' };
    expect((await send(g1, 'interaction:throw', data)).ok).toBe(true);
    // 同来源第二连接不能再扔
    expect((await send(g2, 'interaction:throw', data)).error).toContain('秒再互动');
    // 断开重连也不能重置互动冷却
    g1.disconnect();
    const g3 = await connect('normal', ip);
    expect((await send(g3, 'room:join', { roomId, nickname: '游客C', spectator: true })).ok).toBe(true);
    expect((await send(g3, 'interaction:throw', data)).error).toContain('秒再互动');
    // 聊天限流同样跨重连生效
    for (let i = 0; i < 4; i++) {
      expect((await send(g3, 'chat:send', { roomId, text: '刷屏' + i })).ok).toBe(true);
    }
    g3.disconnect();
    const g4 = await connect('normal', ip);
    expect((await send(g4, 'room:join', { roomId, nickname: '游客D', spectator: true })).ok).toBe(true);
    expect((await send(g4, 'chat:send', { roomId, text: '第五条' })).error).toContain('发送太快');
    // 真人互动不受匿名多连接影响
    expect((await send(seats[0], 'interaction:throw', data)).ok).toBe(true);
  });

  it('同账号多标签页观战自动顶替旧观战页，入座后自动退出观战且不再保留双角色', async () => {
    const { seats, roomId } = await room(1);
    const creator = await connect();
    const { playerToken } = await send(creator, 'room:create', { nickname: '双端号' });
    await send(creator, 'room:leave');
    const tab1 = await connect();
    const tab2 = await connect();
    expect((await send(tab1, 'room:join', { roomId, nickname: '双端号', spectator: true, playerToken })).ok).toBe(true);
    const replaced1 = once(tab1, 'room:replaced');
    const stateAfterSecondWatch = once<{ spectatorCount: number }>(seats[0], 'room:state');
    expect((await send(tab2, 'room:join', { roomId, nickname: '双端号', spectator: true, playerToken })).ok).toBe(true);
    await replaced1;
    expect((await stateAfterSecondWatch).spectatorCount).toBe(1);
    expect((await send(tab1, 'chat:send', { roomId, text: '旧观战' })).ok).toBe(false);
    // 另一标签页直接以同一账号入座时，现有观战标签页自动被踢出观战席
    const tab3 = await connect();
    const replaced2 = once(tab2, 'room:replaced');
    const stateAfterJoin = once<{ spectatorCount: number; players: { seat: number }[] }>(seats[0], 'room:state');
    expect((await send(tab3, 'room:join', { roomId, nickname: '双端号', playerToken })).ok).toBe(true);
    await replaced2;
    const latest = await stateAfterJoin;
    expect(latest.spectatorCount).toBe(0);
    expect(latest.players).toHaveLength(2);
    expect((await send(tab2, 'chat:send', { roomId, text: '残余观战' })).ok).toBe(false);
    expect((await send(tab2, 'room:sit', { playerToken })).ok).toBe(false);
  });

  it('有身份的观众断线后不留座位，迁移后只有新设备能以原身份入座', async () => {
    const { seats, roomId } = await room(1);
    const viewer = await connect();
    const { playerToken } = await send(viewer, 'room:create', { nickname: '来看牌' });
    await send(viewer, 'room:leave');
    const watch = { roomId, nickname: '来看牌', spectator: true, playerToken };
    const joined = once(seats[0], 'room:state');
    expect((await send(viewer, 'room:join', watch)).ok).toBe(true);
    expect(await joined).toMatchObject({ spectatorCount: 1 });
    const left = once(seats[0], 'room:state');
    viewer.disconnect();
    expect(await left).toMatchObject({ spectatorCount: 0 });
    const old = await connect();
    const next = await connect();
    expect((await send(old, 'room:join', watch)).ok).toBe(true);
    const { code } = await send(old, 'identity:issue', { playerToken });
    const credential = 't_' + 'a'.repeat(64);
    const revoked = once(old, 'identity:revoked');
    expect((await send(next, 'identity:bind', { code, next: credential })).ok).toBe(true);
    await revoked;
    expect((await send(old, 'room:sit', { playerToken })).ok).toBe(false);
    expect((await send(old, 'room:join', watch)).ok).toBe(false);
    expect((await send(next, 'room:join', { ...watch, playerToken: credential })).ok).toBe(true);
    expect((await send(next, 'room:sit', { playerToken })).ok).toBe(false);
    expect(await send(next, 'room:sit', { playerToken: credential })).toMatchObject({ ok: true, seat: 1, playerToken: credential });
    expect(server.database.leaderboard()).toHaveLength(2);
  });

  it.each(['dahua', 'dapengyou', 'tribute', 'holdem'])('%s 互动只发同桌，允许观战者、机器人目标，校验限速和身份', async mode => {
    const { seats, roomId } = await room(2, mode);
    const [host, peer] = seats;
    const viewer = await connect();
    const outsider = await connect();
    const leaks: unknown[] = [];
    outsider.on('interaction:show', item => leaks.push(item));
    await send(viewer, 'room:join', { roomId, spectator: true, nickname: '观众' });
    const data = { roomId, target: 2, kind: 'water', from: 1, spectator: false, nickname: '冒名' };
    expect((await send(viewer, 'interaction:throw', data)).ok).toBe(false);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    if (mode === 'holdem') {
      await send(host, 'holdem:add-bot');
      await start(seats);
    } else {
      await send(host, 'room:add-bot');
      await send(host, 'room:add-bot');
      await Promise.all(seats.map(s => send(s, 'room:ready')));
    }
    for (const invalid of [{ target: '2' }, { target: -1 }, { target: 5 }, { kind: 'fire' }, { roomId: '' }]) {
      expect((await send(viewer, 'interaction:throw', { ...data, ...invalid })).ok).toBe(false);
    }
    expect((await send(host, 'interaction:throw', { ...data, target: 0 })).ok).toBe(false);
    expect((await send(outsider, 'interaction:throw', data)).ok).toBe(false);
    const all = Promise.all([host, peer, viewer].map(s => once(s, 'interaction:show')));
    expect((await send(viewer, 'interaction:throw', data)).ok).toBe(true);
    for (const item of await all) {
      expect(item).toEqual({ kind: 'water', target: 2, targetName: expect.any(String), from: -1, spectator: true, nickname: '观众' });
    }
    const reply = once(viewer, 'interaction:show');
    expect((await send(host, 'interaction:throw', { ...data, kind: 'egg', target: 1 })).ok).toBe(true);
    expect(await reply).toMatchObject({ from: 0, nickname: '玩家0', target: 1, spectator: false, kind: 'egg' });
    expect((await send(viewer, 'interaction:throw', data)).ok).toBe(false);
    vi.advanceTimersByTime(4000);
    expect((await send(viewer, 'interaction:throw', { ...data, kind: 'tomato' })).ok).toBe(true);
    expect(leaks).toEqual([]);
  });
});
