import { randomUUID } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import { BotBrain } from './bot';
import { RoomChat } from './chat';
import type { GameDatabase } from './db';
import { GameEngine, type RoomMode, type GamePlayer } from './game';
import { HoldemTournament, type TournamentResult } from './holdem';
import type { HoldemAction } from './holdemHand';
import { SEAT_COUNT } from './holdemRules';
import { findSmallestWinningPlay, type Card } from './rules';
import type { TributeAction, TributePlan, TributeState } from './tribute';

export type RoomKind = 'normal' | 'test';

interface RoomMember {
  seat: number;
  nickname: string;
  token: string;
  socketId: string;
  ready: boolean;
  connected: boolean;
  disconnectedAt?: number;
  score: number;
  isBot: boolean;
  holdemResult?: TournamentResult;
}

interface CreateRoomResult {
  roomId: string;
  playerToken: string;
  seat: number;
}

interface JoinRoomResult {
  roomId: string;
  playerToken: string;
  seat: number;
  reconnected: boolean;
}

interface RoomOptions {
  callTimeoutMs: number;
  playTimeoutMs: number;
  quickPassTimeoutMs: number;
  botActionDelayMs?: number;
  rematchTimeoutMs: number;
}

function randomCall(): Card {
  // 4 到 10 共 28 张，跳过编号 0 的方块 4。
  const id = 1 + Math.floor(Math.random() * 27);
  return { r: Math.floor(id / 4), s: id % 4 };
}

export class Room {
  readonly id: string;
  readonly mode: RoomMode;
  readonly kind: RoomKind;

  private readonly io: Server;
  private readonly database: GameDatabase;
  private readonly options: RoomOptions;
  private readonly members = new Map<number, RoomMember>();
  private readonly chat = new RoomChat();
  private readonly botBrains = new Map<number, BotBrain>();
  private game: GameEngine | null = null;
  private holdem: HoldemTournament | null = null;
  private actionTimer: NodeJS.Timeout | null = null;
  private actionDeadline: Record<string, unknown> | null = null;
  private tableActive = false;
  private lastTurn: Record<string, unknown> | null = null;
  private lastTurnControl: Record<string, unknown> | null = null;
  private lastCallResult: Record<string, unknown> | null = null;
  private lastTeamReveal: {
    targetSeat: number;
    payload: Record<string, unknown>;
  } | null = null;
  private lastGameOver: Record<string, unknown> | null = null;
  private readonly botTimers = new Map<number, NodeJS.Timeout>();
  private readonly tributeTimers = new Map<number, {
    timer: NodeJS.Timeout;
    stage: TributeState['stage'];
    expiresAt: number;
  }>();
  private readonly rematchVotes = new Set<number>();
  private rematchTimer: NodeJS.Timeout | null = null;
  private rematchExpiresAt: number | null = null;

  constructor(
    io: Server,
    database: GameDatabase,
    id: string,
    mode: RoomMode,
    kind: RoomKind,
    options: RoomOptions,
  ) {
    this.io = io;
    this.database = database;
    this.id = id;
    this.mode = mode;
    this.kind = kind;
    this.options = options;
  }

  addMember(socket: Socket, nickname: string, playerToken?: string): JoinRoomResult {
    if (typeof nickname !== 'string') throw new Error('昵称无效');
    nickname = nickname.trim().slice(0, 12);
    if (playerToken !== undefined && (typeof playerToken !== 'string'
      || !/^[a-zA-Z0-9_-]{1,128}$/.test(playerToken))) {
      throw new Error('玩家凭证无效');
    }
    const reconnecting = playerToken
      ? [...this.members.values()].find((member) => member.token === playerToken)
      : undefined;

    if (reconnecting) {
      if (reconnecting.socketId && reconnecting.socketId !== socket.id) {
        const old = this.io.sockets.sockets.get(reconnecting.socketId);
        if (old) {
          old.leave(this.id);
          delete old.data.roomId;
          old.emit('room:replaced');
        }
      }
      reconnecting.disconnectedAt = undefined;
      if (!this.holdem) reconnecting.nickname = nickname || reconnecting.nickname;
      reconnecting.socketId = socket.id;
      reconnecting.connected = true;
      reconnecting.score = this.database.getOrCreatePlayer(
        reconnecting.token,
        reconnecting.nickname,
      ).score;
      return {
        roomId: this.id,
        playerToken: reconnecting.token,
        seat: reconnecting.seat,
        reconnected: true,
      };
    }

    if (this.game || this.holdem) {
      throw new Error('对局已开始，无法加入');
    }
    const capacity = this.mode === 'holdem' ? SEAT_COUNT : 4;
    if (this.members.size >= capacity) {
      throw new Error('房间已满');
    }

    const usedSeats = new Set(this.members.keys());
    const seat = Array.from({ length: capacity }, (_, i) => i).find(candidate => !usedSeats.has(candidate));
    if (seat === undefined) {
      throw new Error('没有可用座位');
    }

    const token = playerToken ?? randomUUID();
    const stored = this.database.getOrCreatePlayer(
      token,
      nickname || `玩家${seat + 1}`,
    );

    this.members.set(seat, {
      seat,
      nickname: stored.nickname,
      token,
      socketId: socket.id,
      ready: false,
      connected: true,
      score: stored.score,
      isBot: false,
    });

    return {
      roomId: this.id,
      playerToken: this.members.get(seat)?.token as string,
      seat,
      reconnected: false,
    };
  }

  addBot(nickname: string): number {
    if (this.mode === 'holdem') throw new Error('德州扑克仅限真人');
    if (this.game) {
      throw new Error('对局已开始，无法加入机器人');
    }
    if (this.members.size >= 4) {
      throw new Error('房间已满');
    }

    const usedSeats = new Set(this.members.keys());
    const seat = [0, 1, 2, 3].find((candidate) => !usedSeats.has(candidate));
    if (seat === undefined) {
      throw new Error('没有可用座位');
    }

    this.members.set(seat, {
      seat,
      nickname: nickname.trim().slice(0, 12) || `机器人${seat}`,
      token: `bot:${this.id}:${seat}`,
      socketId: '',
      ready: true,
      connected: true,
      score: 0,
      isBot: true,
    });
    this.broadcastState();
    this.maybeStartGame();
    return seat;
  }

  joinSocket(socket: Socket, seat: number): void {
    socket.join(this.id);
    socket.data.roomId = this.id;
    const member = this.memberAt(seat);
    member.socketId = socket.id;
    member.connected = true;
    this.broadcastState();
    socket.emit('chat:history', this.chat.messages);
    if (this.holdem) socket.emit('holdem:state', this.holdem.snapshot(seat, Date.now()));
    if (member.holdemResult) socket.emit('holdem:over', member.holdemResult);
    if (this.game) {
      socket.emit('game:deal', { cards: this.game.getHand(seat) });
      const tribute = this.game.tribute;
      if (tribute) {
        socket.emit('game:tribute', tribute);
        this.sendTributeDeadline(seat);
      }
      if (this.lastCallResult) {
        socket.emit('game:call-result', { ...this.lastCallResult, replay: true });
      }
      if (this.game.phase === 'calling' && this.game.currentSeat === seat) {
        socket.emit('game:call-request', {});
      }
      if (this.game.phase === 'playing' && this.lastTurn) {
        socket.emit('game:turn', { ...this.lastTurn, rankings: this.game.getRankings() });
        if (this.lastTurnControl?.seat === seat) {
          socket.emit('game:turn-control', { ...this.lastTurnControl, replay: true });
        }
      }
      if (this.actionDeadline?.seat === seat) {
        socket.emit('game:deadline', { ...this.actionDeadline, serverNow: Date.now() });
      }
      if (this.game.phase === 'over' && this.lastGameOver) {
        socket.emit('game:over', this.lastGameOver);
        socket.emit('game:rematch-state', this.rematchState());
      }
    }
    if (this.lastTeamReveal?.targetSeat === seat) {
      socket.emit('game:team-reveal', { ...this.lastTeamReveal.payload, replay: true });
    }
  }

  sendChat(seat: number, text: unknown) {
    const sender = this.memberAt(seat);
    if (!sender.connected || sender.isBot) throw new Error('无法发送消息');
    this.io.to(this.id).emit('chat:message', this.chat.send(sender, text, Date.now()));
  }

  setReady(seat: number, ready?: boolean): void {
    if (this.mode === 'holdem') throw new Error('德州扑克由房主开始比赛');
    const member = this.memberAt(seat);
    if (this.game) throw new Error('对局已开始');
    if (ready !== undefined && typeof ready !== 'boolean') throw new Error('准备状态无效');
    member.ready = ready ?? !member.ready;
    this.broadcastState();
    this.maybeStartGame();
  }

  play(seat: number, cards: Card[]): void {
    this.requireGame().play(seat, cards);
  }

  call(seat: number, rank: number, suit: number): void {
    this.requireGame().call(seat, rank, suit);
  }

  exchangeCards(seat: number, stage: TributeAction, cards: Card[]): void {
    this.requireGame().exchangeCards(seat, stage, cards);
  }

  pass(seat: number): void {
    this.requireGame().pass(seat);
  }

  setRematchVote(seat: number, vote?: boolean): Record<string, unknown> {
    const game = this.requireGame();
    if (game.phase !== 'over') {
      throw new Error('本局尚未结束');
    }
    if (this.members.size < 4) {
      throw new Error('房间人数不足，无法再来一局');
    }

    if (vote !== undefined && typeof vote !== 'boolean') throw new Error('投票状态无效');
    const shouldVote = vote ?? !this.rematchVotes.has(seat);
    if (shouldVote) {
      this.rematchVotes.add(seat);
    } else {
      this.rematchVotes.delete(seat);
    }

    if (this.rematchVotes.size === 0) {
      this.clearRematchTimer();
    } else if (!this.rematchTimer) {
      this.scheduleRematchTimeout();
    }

    const state = this.rematchState();
    this.io.to(this.id).emit('game:rematch-state', state);

    if (this.rematchVotes.size === this.members.size) {
      this.startRematch();
    }
    return state;
  }

  leave(seat: number): void {
    const member = this.memberAt(seat);
    const gamePhase = this.game?.phase;
    if (this.holdem || (gamePhase && gamePhase !== 'over')) {
      member.connected = false;
      member.socketId = '';
      member.disconnectedAt = Date.now();
      this.broadcastState();
      return;
    }

    if (gamePhase === 'over') {
      this.cancelRematch(`${member.nickname} 离开了房间，再来一局取消`);
    }
    this.members.delete(seat);
    this.broadcastState();
  }

  markDisconnected(socketId: string): void {
    const member = [...this.members.values()].find((item) => item.socketId === socketId);
    if (!member) {
      return;
    }
    member.connected = false;
    member.disconnectedAt = Date.now();
    member.socketId = '';
    if (this.game?.phase === 'over' && !member.isBot) {
      this.cancelRematch(`${member.nickname} 离开了房间，再来一局取消`);
    }
    this.broadcastState();
  }

  // 对局中保留座位和托管。等待和结算阶段给掉线玩家留出重连时间。
  releaseIdleSeats(cutoff: number): boolean {
    if (this.holdem || (this.game && this.game.phase !== 'over')) return false;
    let changed = false;
    let hasHuman = false;
    for (const member of this.members.values()) {
      if (member.isBot) continue;
      if (member.disconnectedAt !== undefined && member.disconnectedAt <= cutoff) {
        this.members.delete(member.seat);
        changed = true;
      } else {
        hasHuman = true;
      }
    }
    if (changed && hasHuman) this.broadcastState();
    return !hasHuman;
  }

  ownsSeat(socketId: string, token?: string): boolean {
    return [...this.members.values()].some(member => member.socketId === socketId && member.token === token);
  }

  getMemberSeat(socketId: string): number | undefined {
    return [...this.members.values()].find((item) => item.socketId === socketId)?.seat;
  }

  close(): void {
    for (const { timer } of this.tributeTimers.values()) clearTimeout(timer);
    this.tributeTimers.clear();
    this.clearActionTimer();
    this.clearBotTimers();
    this.clearRematchTimer();
    this.botBrains.clear();
  }

  private get hostSeat(): number {
    if (this.mode !== 'holdem') return 0;
    // 等待阶段由最早入座的在线玩家主持。赛中离线不会改变名单或打断计时。
    return [...this.members.values()].find(p => this.holdem || p.connected)?.seat ?? 0;
  }

  startHoldem(seat: number) {
    if (this.mode !== 'holdem' || this.holdem) throw new Error('当前不能开赛');
    if (seat !== this.hostSeat) throw new Error('仅房主可以开始比赛');
    const online = [...this.members.values()].filter(p => p.connected);
    if (online.length < 2) throw new Error('至少需要两名在线玩家');
    for (const member of this.members.values()) {
      if (!member.connected) this.members.delete(member.seat);
      delete member.holdemResult;
    }
    const entrants = online.map(({ seat, nickname }) => ({ seat, nickname })).sort((a, b) => a.seat - b.seat);
    this.holdem = new HoldemTournament(entrants, Date.now());
    this.broadcastState();
    this.updateHoldem();
  }

  actHoldem(seat: number, turnId: string, action: HoldemAction, amount?: number) {
    if (!this.holdem) throw new Error('比赛尚未开始');
    this.holdem.act(seat, turnId, action, amount, Date.now());
    this.updateHoldem();
  }

  private updateHoldem() {
    const game = this.holdem!;
    this.clearActionTimer();
    const now = Date.now();
    for (const member of this.members.values()) {
      if (member.connected) this.io.to(member.socketId).emit('holdem:state', game.snapshot(member.seat, now));
    }
    this.actionTimer = setTimeout(() => {
      if (this.holdem !== game) return;
      const result = game.tick(Date.now());
      if (result) this.finishHoldem(result);
      else this.updateHoldem();
    }, Math.max(0, game.deadline - Date.now()));
  }

  private finishHoldem(result: TournamentResult) {
    this.clearActionTimer();
    if (this.kind !== 'test') {
      const scoreChanges = Array<number>(Math.max(...result.map(p => p.seat)) + 1).fill(0);
      for (const row of result) scoreChanges[row.seat] = row.scoreChange;
      const totals = this.database.recordMatch({
        roomId: this.id, mode: 'holdem', rankings: result.map(p => p.seat), scoreChanges,
        players: result.map(({ seat, nickname, rank }) => ({
          seat, nickname, rank, token: this.memberAt(seat).token,
        })),
      });
      for (const [i, row] of result.entries()) this.memberAt(row.seat).score = totals[i].score;
    }
    this.holdem = null;
    for (const member of this.members.values()) member.holdemResult = result;
    this.io.to(this.id).emit('holdem:over', result);
    this.broadcastState();
  }

  private startGame(plan?: TributePlan | null): void {
    if (this.game || this.mode === 'holdem') {
      return;
    }

    const players: GamePlayer[] = [...this.members.values()]
      .sort((a, b) => a.seat - b.seat)
      .map((member) => ({ seat: member.seat, nickname: member.nickname }));

    this.lastTurn = null;
    this.lastTurnControl = null;
    this.lastCallResult = null;
    this.lastTeamReveal = null;
    this.lastGameOver = null;
    this.tableActive = false;
    this.botBrains.clear();
    for (const member of this.members.values()) {
      if (member.isBot) {
        this.botBrains.set(member.seat, new BotBrain(member.seat, this.mode));
      }
    }
    this.game = new GameEngine(players, this.mode, {
      emit: (event, payload, seat) => {
        this.handleGameEvent(event, payload, seat);
      },
    });
    this.game.start(plan);
    this.broadcastState();
  }

  private maybeStartGame(): void {
    if (this.members.size === 4 && [...this.members.values()].every((item) => item.ready)) {
      this.startGame();
    }
  }

  private handleGameEvent(
    event: string,
    payload: Record<string, unknown>,
    seat?: number,
  ): void {
    if (event === 'game:over') {
      this.clearActionTimer();
      this.lastTurnControl = null;
      this.clearBotTimers();
      this.applyScores(payload.scoreChanges as number[], payload);
      this.lastGameOver = payload;
      this.botBrains.clear();
      this.broadcastState();
      this.scheduleBotRematchVotes();
    } else if (event === 'game:tribute') {
      this.io.to(this.id).emit(event, payload);
      this.scheduleTribute(this.requireGame().tribute!);
      return;
    } else if (event === 'game:call-request' && seat !== undefined) {
      if (this.memberAt(seat).isBot) {
        this.scheduleBotCall(seat);
      } else {
        this.scheduleCallTimeout(seat);
      }
    } else if (event === 'game:turn') {
      this.clearActionTimer();
      this.lastTurnControl = null;
      this.lastTurn = payload;
      const turnSeat = payload.seat as number;
      this.io.to(this.id).emit(event, payload);
      if (this.memberAt(turnSeat).isBot) {
        this.scheduleBotPlay(turnSeat);
      } else {
        const canRespond = this.requireGame().canRespond(turnSeat);
        this.lastTurnControl = { seat: turnSeat, canRespond };
        const target = this.memberAt(turnSeat);
        if (target.connected) this.io.to(target.socketId).emit('game:turn-control', this.lastTurnControl);
        this.schedulePlayTimeout(turnSeat, canRespond);
      }
      return;
    } else if (event === 'game:call-result') {
      this.clearActionTimer();
      this.lastCallResult = { ...payload, replay: false };
      this.io.to(this.id).emit(event, this.lastCallResult);
      for (const brain of this.botBrains.values()) {
        brain.onCallResult(payload.callerSeat as number, payload.r as number, payload.s as number);
      }
      return;
    } else if (event === 'game:team-reveal' && seat !== undefined) {
      this.lastTeamReveal = { targetSeat: seat, payload };
      const target = this.memberAt(seat);
      if (!target.isBot) {
        this.io.to(target.socketId).emit(event, payload);
      }
      this.botBrains.get(seat)?.onTeamReveal({
        callerSeat: payload.callerSeat as number,
        teammateSeat: payload.teammateSeat as number,
        selfCall: payload.selfCall === true,
      });
      return;
    } else if (event === 'game:play') {
      this.io.to(this.id).emit(event, payload);
      // 重连仅重放已经公开打出的叫牌，不能提前发送持有者。
      const called = this.lastCallResult;
      if (called && (payload.cards as Card[]).some(card => card.r === called.r && card.s === called.s)) {
        called.playedSeat = payload.seat;
      }
      const wasLead = !this.tableActive;
      this.tableActive = true;
      const cardCounts = this.requireGame().getCardCounts();
      for (const brain of this.botBrains.values()) {
        brain.onPlay(
          payload.seat as number,
          payload.cards as Card[],
          payload.remaining as number,
          cardCounts,
          wasLead,
        );
      }
      return;
    } else if (event === 'game:round-reset') {
      this.tableActive = false;
      this.io.to(this.id).emit(event, payload);
      for (const brain of this.botBrains.values()) {
        brain.onRoundReset();
      }
      return;
    }

    if (seat === undefined) {
      this.io.to(this.id).emit(event, payload);
      return;
    }
    const target = this.memberAt(seat);
    if (target.isBot) {
      return;
    }
    this.io.to(target.socketId).emit(event, payload);
  }

  private scheduleTribute({ actors, stage }: TributeState): void {
    // 多人可同时还贡。某人先交牌不能重置其他人的计时。
    for (const [seat, action] of this.tributeTimers) {
      if (action.stage !== stage || !actors.includes(seat)) {
        clearTimeout(action.timer);
        this.tributeTimers.delete(seat);
      }
    }
    if (stage === 'give' || stage === 'done') {
      this.clearActionTimer();
      const game = this.requireGame();
      this.actionTimer = setTimeout(() => {
        if (game !== this.game || game.phase !== 'tribute') return;
        game.advanceTribute();
        if (stage === 'done') this.broadcastState();
      }, stage === 'give' ? 2200 : 3600);
      return;
    }
    for (const seat of actors) {
      if (!this.tributeTimers.has(seat)) {
        const bot = this.memberAt(seat).isBot;
        const delay = bot ? this.botDelay() : this.options.playTimeoutMs;
        if (!bot && delay <= 0) continue;
        const timer = setTimeout(() => this.game?.autoExchange(seat), delay);
        this.tributeTimers.set(seat, { timer, stage, expiresAt: Date.now() + delay });
      }
      this.sendTributeDeadline(seat);
    }
  }

  private sendTributeDeadline(seat: number): void {
    const action = this.tributeTimers.get(seat);
    const member = this.memberAt(seat);
    if (action && member.connected && !member.isBot) {
      this.io.to(member.socketId).emit('game:deadline', {
        seat, kind: 'tribute', expiresAt: action.expiresAt, serverNow: Date.now(),
      });
    }
  }

  private scheduleCallTimeout(seat: number): void {
    this.clearActionTimer();
    if (this.options.callTimeoutMs <= 0) {
      return;
    }
    const expiresAt = Date.now() + this.options.callTimeoutMs;
    this.actionDeadline = { seat, kind: 'call', expiresAt };
    this.io.to(this.memberAt(seat).socketId).emit('game:deadline', {
      ...this.actionDeadline, serverNow: Date.now(),
    });
    this.actionTimer = setTimeout(() => {
      if (!this.game || this.game.phase !== 'calling' || this.game.currentSeat !== seat) {
        return;
      }
      const call = randomCall();
      this.game.call(seat, call.r, call.s);
    }, this.options.callTimeoutMs);
  }

  private scheduleBotCall(seat: number): void {
    this.clearBotTimer(seat);
    this.botTimers.set(seat, setTimeout(() => {
      this.botTimers.delete(seat);
      if (!this.game || this.game.phase !== 'calling' || this.game.currentSeat !== seat) {
        return;
      }
      const brain = this.botBrains.get(seat);
      const call = brain ? brain.chooseCall(this.game.getHand(seat)) : randomCall();
      this.game.call(seat, call.r, call.s);
    }, this.botDelay()));
  }

  private scheduleBotPlay(seat: number): void {
    this.clearBotTimer(seat);
    this.botTimers.set(seat, setTimeout(() => {
      this.botTimers.delete(seat);
      if (!this.game || this.game.phase !== 'playing' || this.game.currentSeat !== seat) {
        return;
      }

      const game = this.game;
      const hand = game.getHand(seat);
      const cardCounts = game.getCardCounts();
      const table = game.currentTable?.cards ?? null;
      const brain = this.botBrains.get(seat);
      const cards = brain
        ? (table
          ? brain.chooseResponse(hand, table, cardCounts)
          : brain.chooseLead(hand, cardCounts))
        : findSmallestWinningPlay(hand, table, game.isFirstPlay && table === null);
      if (cards) {
        game.play(seat, cards);
      } else if (game.currentTable) {
        game.pass(seat);
      }
    }, this.botDelay()));
  }

  private schedulePlayTimeout(seat: number, canRespond: boolean): void {
    this.clearActionTimer();
    const timeoutMs = canRespond
      ? this.options.playTimeoutMs
      : this.options.quickPassTimeoutMs;
    if (timeoutMs <= 0) {
      return;
    }
    const expiresAt = Date.now() + timeoutMs;
    this.actionDeadline = {
      seat,
      kind: 'play',
      expiresAt,
      quickPass: !canRespond,
    };
    this.io.to(this.memberAt(seat).socketId).emit('game:deadline', {
      ...this.actionDeadline, serverNow: Date.now(),
    });
    this.actionTimer = setTimeout(() => {
      if (!this.game || this.game.phase !== 'playing' || this.game.currentSeat !== seat) {
        return;
      }
      this.autoPlay(seat);
    }, timeoutMs);
  }

  private autoPlay(seat: number): void {
    if (!this.game) {
      return;
    }
    const hand = this.game.getHand(seat);
    if (hand.length === 0) {
      return;
    }

    if (!this.game.currentTable) {
      const card = this.game.isFirstPlay
        ? hand.find((item) => item.r === 0 && item.s === 0)
        : hand[0];
      if (card) {
        this.game.play(seat, [card]);
      }
      return;
    }

    this.game.pass(seat);
  }

  private scheduleBotRematchVotes(): void {
    for (const member of this.members.values()) {
      if (!member.isBot) {
        continue;
      }
      const delay = this.options.botActionDelayMs ?? 500;
      this.botTimers.set(member.seat, setTimeout(() => {
        this.botTimers.delete(member.seat);
        if (this.game?.phase !== 'over' || !this.members.has(member.seat)) {
          return;
        }
        // 真人已全部离开时房间人数不足 4 人：投票会触发人数异常，且全票通过会无人确认直接重开。
        if (this.members.size < 4) {
          return;
        }
        this.setRematchVote(member.seat, true);
      }, delay));
    }
  }

  private scheduleRematchTimeout(): void {
    this.clearRematchTimer();
    this.rematchExpiresAt = Date.now() + this.options.rematchTimeoutMs;
    this.rematchTimer = setTimeout(() => {
      this.cancelRematch('投票超时，再来一局已取消');
    }, this.options.rematchTimeoutMs);
  }

  private clearRematchTimer(): void {
    if (this.rematchTimer) {
      clearTimeout(this.rematchTimer);
      this.rematchTimer = null;
    }
    this.rematchExpiresAt = null;
  }

  private cancelRematch(message: string): void {
    this.clearRematchTimer();
    this.rematchVotes.clear();
    this.io.to(this.id).emit('game:rematch-state', this.rematchState());
    this.io.to(this.id).emit('game:rematch-cancelled', { message });
  }

  private startRematch(): void {
    this.clearActionTimer();
    this.clearBotTimers();
    this.clearRematchTimer();
    this.rematchVotes.clear();
    const plan = this.requireGame().result?.nextTribute;
    this.game = null;
    this.startGame(plan);
  }

  private rematchState(): Record<string, unknown> {
    return {
      votes: [...this.rematchVotes].sort((a, b) => a - b),
      count: this.rematchVotes.size,
      total: this.members.size,
      expiresAt: this.rematchExpiresAt,
      serverNow: Date.now(),
    };
  }

  private clearActionTimer(): void {
    if (this.actionTimer) {
      clearTimeout(this.actionTimer);
      this.actionTimer = null;
    }
    this.actionDeadline = null;
  }

  private botDelay(): number {
    return this.options.botActionDelayMs
      ?? 1000 + Math.floor(Math.random() * 1000);
  }

  private clearBotTimer(seat: number): void {
    const timer = this.botTimers.get(seat);
    if (timer) {
      clearTimeout(timer);
      this.botTimers.delete(seat);
    }
  }

  private clearBotTimers(): void {
    for (const timer of this.botTimers.values()) {
      clearTimeout(timer);
    }
    this.botTimers.clear();
  }

  private applyScores(changes: number[], payload: Record<string, unknown>): void {
    const players = [...this.members.values()].sort((a, b) => a.seat - b.seat);
    if (this.kind === 'test' || players.some((member) => member.isBot)) {
      payload.totals = players.map((member) => ({
        seat: member.seat,
        nickname: member.nickname,
        score: member.score,
      }));
      return;
    }

    const totals = this.database.recordMatch({
      roomId: this.id,
      mode: this.mode,
      rankings: (payload.rankings as number[]).slice(0, payload.rankedCount as number),
      scoreChanges: changes,
      players: players.map((member) => ({
        seat: member.seat,
        token: member.token,
        nickname: member.nickname,
        score: member.score,
      })),
    });
    for (const member of players) {
      member.score = totals.find((item) => item.token === member.token)?.score ?? member.score;
    }
    payload.totals = players.map((member) => ({
      seat: member.seat,
      nickname: member.nickname,
      score: member.score,
    }));
  }

  private broadcastState(): void {
    this.io.to(this.id).emit('room:state', this.publicState());
  }

  private publicState(): Record<string, unknown> {
    return {
      roomId: this.id,
      mode: this.mode,
      kind: this.kind,
      testing: this.kind === 'test',
      hostSeat: this.hostSeat,
      phase: this.holdem ? 'playing' : this.game?.phase ?? 'waiting',
      players: [...this.members.values()]
        .sort((a, b) => a.seat - b.seat)
        .map((member) => ({
          seat: member.seat,
          nickname: member.nickname,
          ready: member.ready,
          connected: member.connected,
          score: member.score,
          isBot: member.isBot,
        })),
    };
  }

  private memberAt(seat: number): RoomMember {
    const member = this.members.get(seat);
    if (!member) {
      throw new Error('座位不存在');
    }
    return member;
  }

  private requireGame(): GameEngine {
    if (!this.game) {
      throw new Error('对局尚未开始');
    }
    return this.game;
  }
}

export class RoomManager {
  private readonly io: Server;
  private readonly database: GameDatabase;
  private readonly options: RoomOptions;
  private readonly rooms = new Map<string, Room>();
  private readonly cleanup: NodeJS.Timeout;

  constructor(io: Server, database: GameDatabase, options: RoomOptions) {
    this.io = io;
    this.database = database;
    this.options = options;
    this.cleanup = setInterval(() => {
      for (const room of this.rooms.values()) this.releaseIdleRoom(room);
    }, 60_000).unref();
  }

  private releaseIdleRoom(room: Room): void {
    if (room.releaseIdleSeats(Date.now() - 120_000)) {
      room.close();
      this.rooms.delete(room.id);
    }
  }

  createRoom(
    socket: Socket,
    nickname: string,
    mode: RoomMode,
    playerToken?: string,
    roomOptions: { kind: RoomKind; withBots: boolean } = {
      kind: 'normal',
      withBots: false,
    },
  ): CreateRoomResult {
    if (socket.data.roomId) throw new Error('请先退出当前房间');
    if (mode !== 'dahua' && mode !== 'dapengyou' && mode !== 'tribute' && mode !== 'holdem') throw new Error('玩法无效');
    if (mode === 'holdem' && roomOptions.withBots) throw new Error('德州扑克仅限真人');
    const roomId = this.generateRoomId();
    const room = new Room(
      this.io,
      this.database,
      roomId,
      mode,
      roomOptions.kind,
      this.options,
    );
    const result = room.addMember(socket, nickname, playerToken);
    if (roomOptions.kind === 'test' && roomOptions.withBots) {
      for (let index = 1; index <= 3; index += 1) {
        room.addBot(`机器人${index}`);
      }
    }
    this.rooms.set(roomId, room);
    room.joinSocket(socket, result.seat);
    return result;
  }

  joinRoom(
    socket: Socket,
    roomId: string,
    nickname: string,
    playerToken?: string,
    entry: RoomKind = 'normal',
  ): JoinRoomResult {
    if (socket.data.roomId && socket.data.roomId !== roomId) throw new Error('请先退出当前房间');
    const room = this.rooms.get(roomId);
    if (!room) {
      throw new Error('房间不存在');
    }
    if (room.kind !== entry) {
      throw new Error('房间入口不匹配');
    }
    if (socket.data.roomId && !room.ownsSeat(socket.id, playerToken)) {
      throw new Error('请先退出当前房间');
    }
    const result = room.addMember(socket, nickname, playerToken);
    room.joinSocket(socket, result.seat);
    return result;
  }

  setReady(socket: Socket, ready?: boolean): void {
    const { room, seat } = this.resolve(socket);
    room.setReady(seat, ready);
  }

  sendChat(socket: Socket, text: unknown, roomId?: string) {
    const { room, seat } = this.resolve(socket);
    if (roomId !== undefined && room.id !== roomId) throw new Error('房间不匹配');
    room.sendChat(seat, text);
  }

  startHoldem(socket: Socket) {
    const { room, seat } = this.resolve(socket);
    room.startHoldem(seat);
  }

  actHoldem(socket: Socket, turnId: string, action: HoldemAction, amount?: number) {
    const { room, seat } = this.resolve(socket);
    room.actHoldem(seat, turnId, action, amount);
  }

  play(socket: Socket, cards: Card[]): void {
    const { room, seat } = this.resolve(socket);
    room.play(seat, cards);
  }

  call(socket: Socket, rank: number, suit: number): void {
    const { room, seat } = this.resolve(socket);
    room.call(seat, rank, suit);
  }

  exchangeCards(socket: Socket, stage: TributeAction, cards: Card[]): void {
    const { room, seat } = this.resolve(socket);
    room.exchangeCards(seat, stage, cards);
  }

  pass(socket: Socket): void {
    const { room, seat } = this.resolve(socket);
    room.pass(seat);
  }

  addBot(socket: Socket): void {
    const { room } = this.resolve(socket);
    room.addBot('');
  }

  setRematchVote(socket: Socket, vote?: boolean): Record<string, unknown> {
    const { room, seat } = this.resolve(socket);
    return room.setRematchVote(seat, vote);
  }

  leave(socket: Socket): void {
    const { room, seat } = this.resolve(socket);
    socket.leave(room.id);
    delete socket.data.roomId;
    room.leave(seat);
    this.releaseIdleRoom(room);
  }

  disconnect(socket: Socket): void {
    this.rooms.get(socket.data.roomId)?.markDisconnected(socket.id);
  }

  close(): void {
    clearInterval(this.cleanup);
    for (const room of this.rooms.values()) room.close();
    this.rooms.clear();
  }

  private resolve(socket: Socket): { room: Room; seat: number } {
    const room = this.rooms.get(socket.data.roomId);
    const seat = room?.getMemberSeat(socket.id);
    if (!room || seat === undefined) throw new Error('你尚未加入房间');
    return { room, seat };
  }

  private generateRoomId(): string {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const roomId = String(Math.floor(1000 + Math.random() * 9000));
      if (!this.rooms.has(roomId)) {
        return roomId;
      }
    }
    throw new Error('暂时无法创建房间');
  }
}
