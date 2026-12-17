import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { createAppServer } from '../server';
import type { Transfer } from '../server/tribute';
import { beats, type Card } from '../server/rules';

interface Signal {
  event: string;
  payload: any;
}

// 固定首局发牌，让首家同时持有方块 4 和可用于独打的梅花 4。
async function readyForSolo(clients: ClientSocket[]) {
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.99999);
  try {
    await Promise.all(clients.map(socket => emitAck(socket, 'room:ready', {})));
  } finally {
    random.mockRestore();
  }
}

function expectDuration(deadline: { expiresAt: number; serverNow: number }, ms: number) {
  const duration = deadline.expiresAt - deadline.serverNow;
  expect(duration).toBeGreaterThan(ms - 100);
  expect(duration).toBeLessThanOrEqual(ms);
}

describe('M2 Socket.IO 打花全流程', () => {
  let appServer: ReturnType<typeof createAppServer>;
  let url = '';
  const sockets: ClientSocket[] = [];

  beforeAll(async () => {
    appServer = createAppServer({ dbPath: ':memory:' });
    await new Promise<void>((resolve) => {
      appServer.httpServer.listen(0, '127.0.0.1', resolve);
    });
    const address = appServer.httpServer.address() as AddressInfo;
    url = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    for (const socket of sockets) {
      socket.disconnect();
    }
    appServer.rooms.close();
    await new Promise<void>((resolve) => appServer.io.close(() => resolve()));
    appServer.database.close();
  });

  it('四个客户端可建房、发牌、出牌、pass 并结算', async () => {
    const clients = await Promise.all([0, 1, 2, 3].map(() => connect(url, sockets)));
    const createResult = await emitAck(clients[0], 'room:create', {
      nickname: '玩家1',
      mode: 'dahua',
    });
    expect(createResult.ok).toBe(true);
    const roomId = createResult.roomId as string;

    const seats = [{ socket: clients[0], seat: createResult.seat as number }];
    for (let index = 1; index < clients.length; index += 1) {
      const result = await emitAck(clients[index], 'room:join', {
        roomId,
        nickname: `玩家${index + 1}`,
      });
      expect(result.ok).toBe(true);
      seats.push({ socket: clients[index], seat: result.seat as number });
    }

    const bySeat = new Map(seats.map((item) => [item.seat, item.socket]));
    const hands = new Map<number, Card[]>();
    const turnControls: Array<{ socketSeat: number; payload: any }> = [];
    const deadlines: Array<{ quickPass: boolean; expiresAt: number; serverNow: number }> = [];
    const deals = new Map<number, Promise<Signal>>();
    for (const item of seats) {
      deals.set(item.seat, onceSignal(item.socket, 'game:deal'));
      item.socket.on('game:deadline', deadline => deadlines.push(deadline));
      item.socket.on('game:turn-control', (payload) => {
        turnControls.push({ socketSeat: item.seat, payload });
      });
      item.socket.on('game:deal', (payload) => {
        hands.set(item.seat, payload.cards);
      });
    }

    const signals: Signal[] = [];
    const waiters: Array<(signal: Signal) => void> = [];
    clients[0].on('game:turn', (payload) => pushSignal({ event: 'game:turn', payload }));
    clients[0].on('game:over', (payload) => pushSignal({ event: 'game:over', payload }));

    function pushSignal(signal: Signal): void {
      const waiter = waiters.shift();
      if (waiter) {
        waiter(signal);
      } else {
        signals.push(signal);
      }
    }

    function nextSignal(): Promise<Signal> {
      const signal = signals.shift();
      if (signal) {
        return Promise.resolve(signal);
      }
      return new Promise((resolve) => waiters.push(resolve));
    }

    await Promise.all(seats.map(({ socket }) => emitAck(socket, 'room:ready', {})));
    const dealt = await Promise.all(deals.values());
    expect(dealt.every((signal) => signal.payload.cards.length === 13)).toBe(true);

    let signal = await nextSignal();
    let safety = 1000;
    while (signal.event !== 'game:over' && safety-- > 0) {
      expect(signal.event).toBe('game:turn');
      const seat = signal.payload.seat as number;
      const socket = bySeat.get(seat) as ClientSocket;
      const hand = hands.get(seat) as Card[];

      if (signal.payload.table) {
        const next = hand.find((card) => beats(signal.payload.table.cards, [card]));
        if (next) {
          const result = await emitAck(socket, 'game:play', { cards: [next] });
          expect(result).toEqual({ ok: true });
          removeCards(hand, [next]);
        } else {
          const result = await emitAck(socket, 'game:pass', {});
          expect(result).toEqual({ ok: true });
        }
      } else {
        const card = signal.payload.mustIncludeDiamondFour
          ? hand.find((item) => item.r === 0 && item.s === 0)
          : hand[0];
        expect(card).toBeDefined();
        const result = await emitAck(socket, 'game:play', { cards: [card] });
        expect(result).toEqual({ ok: true });
        removeCards(hand, [card as Card]);
      }
      signal = await nextSignal();
    }

    expect(safety).toBeGreaterThan(0);
    expect(signal.payload.rankings).toHaveLength(4);
    expect(new Set(signal.payload.rankings).size).toBe(4);
    expect((signal.payload.scoreChanges as number[]).reduce((sum, value) => sum + value, 0))
      .toBe(0);
    expect(signal.payload.remainingHands).toEqual([0, 1, 2, 3].map(seat => hands.get(seat)));
    expect(deadlines.some(d => d.quickPass)).toBe(true);
    expect(deadlines.some(d => !d.quickPass)).toBe(true);
    for (const deadline of deadlines) expectDuration(deadline, deadline.quickPass ? 5_000 : 30_000);
    expect(turnControls.length).toBeGreaterThan(0);
    expect(turnControls.every((item) => (
      item.socketSeat === item.payload.seat
      && typeof item.payload.canRespond === 'boolean'
    ))).toBe(true);

    // 结算公布后才看得到剩牌。补位不能继承原玩家的战绩、投票和准备状态。
    const watcher = await connect(url, sockets);
    const replay = onceSignal(watcher, 'game:over');
    const watch = { roomId, nickname: '下一局玩家', spectator: true };
    expect(await emitAck(watcher, 'room:join', watch)).toMatchObject({ ok: true, spectator: true });
    expect((await replay).payload.remainingHands).toEqual(signal.payload.remainingHands);
    expect((await emitAck(watcher, 'game:rematch', {})).ok).toBe(false);
    await emitAck(clients[0], 'game:rematch', { vote: true });
    const vacancy = onceSignal(watcher, 'room:state');
    await emitAck(clients[2], 'room:leave', {});
    expect((await vacancy).payload.players).toHaveLength(3);
    const reset = onceSignal(watcher, 'room:state');
    const seated = await emitAck(watcher, 'room:sit', {});
    expect(seated).toMatchObject({ ok: true, seat: 2, reconnected: false });
    expect(appServer.database.listMatches(seated.playerToken)).toEqual([]);
    const state = (await reset).payload;
    expect(state).toMatchObject({ phase: 'waiting', spectatorCount: 0 });
    expect(state.players.every((p: { ready: boolean }) => !p.ready)).toBe(true);
    expect(state.players[2]).toMatchObject({ nickname: watch.nickname, score: 0 });
    const newDeal = onceSignal(watcher, 'game:deal');
    await Promise.all([clients[0], clients[1], watcher, clients[3]].map(s => emitAck(s, 'room:ready', {})));
    expect((await newDeal).payload.cards).toHaveLength(13);
  }, 15000);

  it('打朋友队友身份只出现在相关玩家的私有报文中', async () => {
    const clients = await Promise.all([0, 1, 2, 3].map(() => connect(url, sockets)));
    const createResult = await emitAck(clients[0], 'room:create', {
      nickname: '叫牌人',
      mode: 'dapengyou',
    });
    const roomId = createResult.roomId as string;
    const seats = [{ socket: clients[0], seat: createResult.seat as number }];

    for (let index = 1; index < clients.length; index += 1) {
      const result = await emitAck(clients[index], 'room:join', {
        roomId,
        nickname: `玩家${index + 1}`,
      });
      seats.push({ socket: clients[index], seat: result.seat as number });
    }

    const packets = new Map<number, Array<{ event: string; args: unknown[] }>>();
    const hands = new Map<number, Card[]>();
    const dealPromises = new Map<number, Promise<Signal>>();
    const callRequests = seats.map((item) => (
      onceSignal(item.socket, 'game:call-request').then(() => item.seat)
    ));
    const callResults = new Map<number, Promise<Signal>>();
    const overResults = new Map<number, Promise<Signal>>();

    for (const item of seats) {
      packets.set(item.seat, []);
      callResults.set(item.seat, onceSignal(item.socket, 'game:call-result'));
      overResults.set(item.seat, onceSignal(item.socket, 'game:over'));
      dealPromises.set(item.seat, onceSignal(item.socket, 'game:deal'));
      item.socket.onAny((event: string, ...args: unknown[]) => {
        packets.get(item.seat)?.push({ event, args });
      });
      item.socket.on('game:deal', (payload) => {
        hands.set(item.seat, payload.cards);
      });
    }

    await readyForSolo(clients);
    await Promise.all(dealPromises.values());
    const callerSeat = await Promise.any(callRequests);
    const callerSocket = seats.find((item) => item.seat === callerSeat)?.socket as ClientSocket;
    const bySeat = new Map(seats.map((item) => [item.seat, item.socket]));
    const ownCard = (hands.get(callerSeat) as Card[]).find((card) => card.r === 0 && card.s === 1) as Card;
    expect(ownCard).toBeDefined();

    const signals: Signal[] = [];
    const signalWaiters: Array<(signal: Signal) => void> = [];
    clients[0].on('game:turn', (payload) => pushSignal({ event: 'game:turn', payload }));
    clients[0].on('game:over', (payload) => pushSignal({ event: 'game:over', payload }));

    function pushSignal(signal: Signal): void {
      const waiter = signalWaiters.shift();
      if (waiter) {
        waiter(signal);
      } else {
        signals.push(signal);
      }
    }

    function nextSignal(): Promise<Signal> {
      const signal = signals.shift();
      if (signal) {
        return Promise.resolve(signal);
      }
      return new Promise((resolve) => signalWaiters.push(resolve));
    }

    const result = await emitAck(callerSocket, 'game:call', { r: ownCard.r, s: ownCard.s });
    expect(result).toEqual({ ok: true });
    const published = await Promise.all(callResults.values());
    expect(published.every((signal) => (
      JSON.stringify(signal.payload) === JSON.stringify(published[0].payload)
    ))).toBe(true);

    let turnSignal = await nextSignal();
    let safety = 1000;
    while (turnSignal.event !== 'game:over' && safety-- > 0) {
      const seat = turnSignal.payload.seat as number;
      const hand = hands.get(seat) as Card[];
      const table = turnSignal.payload.table as { cards: Card[] } | null;
      if (table) {
        const next = hand.find((card) => beats(table.cards, [card]));
        if (next) {
          await emitAck(bySeat.get(seat) as ClientSocket, 'game:play', { cards: [next] });
          removeCards(hand, [next]);
        } else {
          await emitAck(bySeat.get(seat) as ClientSocket, 'game:pass', {});
        }
      } else {
        const lead = turnSignal.payload.mustIncludeDiamondFour
          ? hand.find((card) => card.r === 0 && card.s === 0)
          : hand[0];
        await emitAck(bySeat.get(seat) as ClientSocket, 'game:play', { cards: [lead] });
        removeCards(hand, [lead as Card]);
      }
      turnSignal = await nextSignal();
    }
    expect(safety).toBeGreaterThan(0);

    const overPackets = await Promise.all(overResults.values());
    expect(overPackets.every((signal) => (
      Array.isArray(signal.payload.scoreChanges)
      && Array.isArray(signal.payload.totals)
    ))).toBe(true);
    const revealEvents = [...packets.entries()].flatMap(([seat, items]) => (
      items
        .filter((item) => item.event === 'game:team-reveal')
        .map((item) => ({ seat, payload: item.args[0] }))
    ));
    expect(revealEvents).toHaveLength(1);
    expect(revealEvents[0]?.seat).toBe(callerSeat);
    expect(revealEvents[0]?.payload).toMatchObject({
      callerSeat,
      teammateSeat: callerSeat,
      selfCall: true,
    });

    const publicPackets = [...packets.values()]
      .flatMap((items) => items)
      .filter((item) => item.event !== 'game:team-reveal');
    expect(JSON.stringify(publicPackets)).not.toMatch(/teammate|isTeammate|solo/i);
  }, 15000);

  it('贡牌重赛四端同步，重连恢复换牌与原倒计时，收齐后才叫牌', async () => {
    const seats = [0, 1, 2, 3];
    const clients = await Promise.all(seats.map(() => connect(url, sockets)));
    const host = await emitAck(clients[0], 'room:create', { mode: 'tribute', nickname: '甲' });
    const tokens = [host.playerToken];
    const roomId = host.roomId;
    for (const seat of seats.slice(1)) {
      const join = await emitAck(clients[seat], 'room:join', { roomId, nickname: String(seat) });
      tokens.push(join.playerToken);
    }
    const all = (event: string) => Promise.all(clients.map(socket => onceSignal(socket, event)));
    const deals = all('game:deal');
    const results = all('game:over');
    const callClock = Promise.race(clients.map(socket => onceSignal(socket, 'game:deadline')));
    await readyForSolo(clients);
    const hands: Card[][] = (await deals).map(d => d.payload.cards);
    const caller = hands.findIndex(hand => hand.some(c => !c.r && !c.s));
    expectDuration((await callClock).payload, 30_000);
    expect(await emitAck(clients[caller], 'game:call', { r: 0, s: 0 })).toEqual({ ok: false, error: '不能叫方块4' });
    expect(await emitAck(clients[caller], 'game:call', { r: 0, s: 1 })).toEqual({ ok: true });
    for (const card of hands[caller].slice(0, -5)) {
      expect(await emitAck(clients[caller], 'game:play', { cards: [card] })).toEqual({ ok: true });
      for (const step of [1, 2, 3]) {
        expect(await emitAck(clients[(caller + step) % 4], 'game:pass', {})).toEqual({ ok: true });
      }
    }
    const lastCards = hands[caller].slice(-5);
    expect(await emitAck(clients[caller], 'game:play', { cards: lastCards })).toEqual({ ok: true });
    hands[caller] = [];
    for (const { payload } of await results) {
      expect(payload.remainingHands).toEqual(hands);
      expect(payload.lastPlay).toEqual({ seat: caller, type: 'FOUR_WITH_ONE', cards: lastCards });
      expect(payload.nextTribute.winners).toEqual([caller]);
    }
    expect(appServer.database.listMatches(tokens[(caller + 1) % 4])[0]).toMatchObject({
      mode: 'tribute', rank: null, scoreChange: -4,
    });
    const viewer = await connect(url, sockets);
    const watch = { roomId, nickname: '观众', spectator: true };
    await emitAck(viewer, 'room:join', watch);
    const publicEvents: unknown[] = [];
    viewer.onAny((event, data) => publicEvents.push([event, data]));
    const publicGive = onceSignal(viewer, 'game:tribute');
    const give = all('game:tribute');
    const initialHands = all('game:hand');
    const deadline = onceSignal(clients[caller], 'game:deadline');
    await Promise.all(clients.map(socket => emitAck(socket, 'game:rematch', { vote: true })));
    const states = (await give).map(d => d.payload);
    expect(states.every(state => JSON.stringify(state) === JSON.stringify(states[0]))).toBe(true);
    expect(states[0].stage).toBe('give');
    expect(states[0].gifts).toHaveLength(6);
    expect((await publicGive).payload).toMatchObject({ stage: 'give', gifts: [], returns: [] });
    const privateHands = (await initialHands).map(d => d.payload.cards);
    expect(privateHands.flat()).toHaveLength(52);
    expect(privateHands[caller]).toHaveLength(19);
    expect(await emitAck(clients[caller], 'game:call', { r: 0, s: 1 })).toMatchObject({ ok: false });
    const original = (await deadline).payload;
    expectDuration(original, 30_000);
    clients[caller].disconnect();
    clients[caller] = await connect(url, sockets);
    const replay = onceSignal(clients[caller], 'game:tribute');
    const clock = onceSignal(clients[caller], 'game:deadline');
    const hand = onceSignal(clients[caller], 'game:deal');
    expect(await emitAck(clients[caller], 'room:join', { roomId, playerToken: tokens[caller] }))
      .toMatchObject({ reconnected: true });
    expect((await hand).payload.cards).toEqual(privateHands[caller]);
    expect((await clock).payload.expiresAt).toBe(original.expiresAt);
    expect((await replay).payload).toMatchObject({ stage: 'return', actors: [caller], gifts: states[0].gifts });
    const lateViewer = await connect(url, sockets);
    lateViewer.onAny((event, data) => publicEvents.push([event, data]));
    const publicReplay = onceSignal(lateViewer, 'game:tribute');
    await emitAck(lateViewer, 'room:join', watch);
    expect((await publicReplay).payload).toMatchObject({ stage: 'return', actors: [caller], gifts: [], returns: [] });
    const cards = states[0].gifts.map((item: Transfer) => item.card);
    const action = { stage: 'return', cards };
    expect((await emitAck(viewer, 'game:exchange', action)).ok).toBe(false);
    expect(await emitAck(clients[(caller + 1) % 4], 'game:exchange', action)).toMatchObject({ ok: false });
    const call = Promise.race(clients.map((socket, seat) => onceSignal(socket, 'game:call-request').then(() => seat)));
    let next = all('game:tribute');
    const order = states[0].pickOrder;
    const pickClock = onceSignal(clients[order[0]], 'game:deadline');
    expect(await emitAck(clients[caller], 'game:exchange', action)).toEqual({ ok: true });
    expectDuration((await pickClock).payload, 30_000);
    for (const [i, seat] of [...order, ...order].entries()) {
      const snapshots = await next;
      expect(snapshots.every(s => s.payload.stage === 'pick' && s.payload.actors[0] === seat)).toBe(true);
      next = all('game:tribute');
      expect(await emitAck(clients[seat], 'game:exchange', { stage: 'pick', cards: [cards[i]] }))
        .toEqual({ ok: true });
    }
    const seen = JSON.stringify(publicEvents);
    expect(seen).not.toMatch(/game:(deal|hand|deadline|team-reveal|turn-control)|"card":/);
    for (const token of tokens) expect(seen).not.toContain(token);
    for (const { payload } of await next) {
      expect(payload.stage).toBe('done');
      expect(payload.returns.every((item: Transfer) => item.to !== null)).toBe(true);
    }
    expect(await call).toBe(privateHands.findIndex(hand => hand.some((c: Card) => !c.r && !c.s)));
  }, 15000);

  it('对局记录 API 按玩家返回名次和得分明细', async () => {
    const token = 'history-api-token';
    appServer.database.getOrCreatePlayer(token, '记录玩家');
    appServer.database.recordMatch({
      roomId: '8899',
      mode: 'dahua',
      rankings: [0, 1, 2, 3],
      scoreChanges: [4, 2, -2, -4],
      players: [
        { seat: 0, token, nickname: '记录玩家' },
        { seat: 1, token: 'history-other-1', nickname: '甲' },
        { seat: 2, token: 'history-other-2', nickname: '乙' },
        { seat: 3, token: 'history-other-3', nickname: '丙' },
      ],
    });

    const response = await fetch(`${url}/api/matches?token=${encodeURIComponent(token)}`);
    const payload = await response.json();
    expect(payload.ok).toBe(true);
    expect(payload.matches).toHaveLength(1);
    expect(payload.matches[0]).toMatchObject({
      roomId: '8899',
      mode: 'dahua',
      rank: 1,
      scoreChange: 4,
    });
    expect(payload.matches[0].players).toHaveLength(4);
  });

  it('四人结算态同账号双端观战与入座不保留双角色，重复入座不误清牌局与重赛状态', async () => {
    const clients = await Promise.all([0, 1, 2, 3].map(() => connect(url, sockets)));
    const host = await emitAck(clients[0], 'room:create', { mode: 'tribute', nickname: '甲' });
    const roomId = host.roomId as string;
    for (let seat = 1; seat < 4; seat++) {
      await emitAck(clients[seat], 'room:join', { roomId, nickname: '玩家' + seat });
    }
    const deals = Promise.all(clients.map(socket => onceSignal(socket, 'game:deal')));
    const overs = Promise.all(clients.map(socket => onceSignal(socket, 'game:over')));
    await readyForSolo(clients);
    const hands: Card[][] = (await deals).map(d => d.payload.cards);
    const caller = hands.findIndex(hand => hand.some(c => !c.r && !c.s));
    await emitAck(clients[caller], 'game:call', { r: 0, s: 1 });
    for (const card of hands[caller].slice(0, -5)) {
      await emitAck(clients[caller], 'game:play', { cards: [card] });
      for (const step of [1, 2, 3]) await emitAck(clients[(caller + step) % 4], 'game:pass', {});
    }
    await emitAck(clients[caller], 'game:play', { cards: hands[caller].slice(-5) });
    await overs;

    // 结算态：同一账号先后用两页观战，第二页应踢掉第一页；让出 1 个座位后入座，旧观战页不能再次补位或清空牌局
    const acc = await connect(url, sockets);
    const { playerToken } = await emitAck(acc, 'room:create', { nickname: '替补' });
    await emitAck(acc, 'room:leave', {});
    const tab1 = await connect(url, sockets);
    const tab2 = await connect(url, sockets);
    expect((await emitAck(tab1, 'room:join', { roomId, nickname: '替补', spectator: true, playerToken })).ok).toBe(true);
    const replaced = onceSignal(tab1, 'room:replaced');
    expect((await emitAck(tab2, 'room:join', { roomId, nickname: '替补', spectator: true, playerToken })).ok).toBe(true);
    await replaced;
    // 玩家 3 离桌留空，tab2 合法补位成功，tab1 已失效不能破坏新座位或状态
    expect((await emitAck(clients[3], 'room:leave', {})).ok).toBe(true);
    expect((await emitAck(tab2, 'room:sit', { playerToken })).ok).toBe(true);
    expect((await emitAck(tab1, 'room:sit', { playerToken })).ok).toBe(false);
    // 同一账号已入座后尝试再以观战加入也会被拒绝
    const tab3 = await connect(url, sockets);
    expect((await emitAck(tab3, 'room:join', { roomId, nickname: '替补', spectator: true, playerToken })).ok).toBe(false);
  }, 15000);
});

async function connect(baseUrl: string, sockets: ClientSocket[]): Promise<ClientSocket> {
  const socket = createClient(baseUrl, {
    transports: ['websocket'],
    forceNew: true,
  });
  sockets.push(socket);
  await onceSignal(socket, 'connect');
  return socket;
}

function emitAck(
  socket: ClientSocket,
  event: string,
  payload: Record<string, unknown>,
): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`${event} ack 超时`)), 2000);
    socket.emit(event, payload, (response: Record<string, any>) => {
      clearTimeout(timeout);
      resolve(response);
    });
  });
}

function onceSignal(socket: ClientSocket, event: string): Promise<Signal> {
  return new Promise((resolve) => {
    socket.once(event, (payload: unknown) => resolve({ event, payload }));
  });
}

function removeCards(hand: Card[], cards: Card[]): void {
  for (const card of cards) {
    const index = hand.findIndex((item) => item.r === card.r && item.s === card.s);
    hand.splice(index, 1);
  }
}
