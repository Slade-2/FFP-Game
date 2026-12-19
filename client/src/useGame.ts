import { onMounted, onUnmounted, provide, ref, shallowReactive, shallowRef, type InjectionKey } from 'vue';
import { CHAT_HISTORY, type ChatMessage } from '../../server/chat';
import type { HoldemState, TournamentResult } from '../../server/holdem';
import type { EmoteEvent, EmoteKind, Interaction, InteractionKind } from '../../server/room';
import { cardKey, sortCards } from './cards';
import { entry, socket } from './socket';
import type { Card, GameMode, GameOver, GameState, LiveGameEvent, LiveGameEventInput, RematchState, ReplayStatusPayload, RoomState, TablePlay, Team, Turn } from './types';

interface Session {
  roomId: string;
  seat: number;
  playerToken: string;
}
type Reply = ({ ok: true } & Partial<Session & { nickname: string; code: string; expiresAt: number; cooldownMs: number }>)
  | { ok: false; error: string; transient?: boolean };

export const identityKey: InjectionKey<{
  issue: () => Promise<Reply>;
  bind: (code: string) => Promise<Reply>;
}> = Symbol('device-identity');

export const chatKey: InjectionKey<{
  messages: ChatMessage[];
  unread: number;
  open: boolean;
  send: (text: string) => Promise<boolean>;
}> = Symbol('room-chat');

function emptyGame(): GameState {
  return {
    hand: [], tribute: null, turn: null, canRespond: null, calling: false, call: null, team: null,
    deadline: null, rankings: [], result: null, rematch: null,
  };
}

export function useGame() {
  const roomKey = entry === 'test' ? 'ffp:testRoomId' : 'ffp:roomId';
  const watchKey = roomKey + ':spectator';
  const invite = new URLSearchParams(location.search).get('room') ?? '';
  const nickname = ref(localStorage.getItem('ffp:nickname') ?? '');
  const token = ref(localStorage.getItem('ffp:playerToken') ?? '');
  const savedRoom = localStorage.getItem(roomKey);
  let resumeId = invite && invite !== savedRoom ? null : savedRoom;
  const room = shallowRef<RoomState | null>(null);
  const seat = ref<number | null>(null);
  const game = shallowReactive(emptyGame());
  const holdem = shallowRef<HoldemState | null>(null);
  const standings = shallowRef<TournamentResult | null>(null);
  const holdemFinishedAt = ref(0);
  const replayStatus = shallowRef<ReplayStatusPayload | null>(null);
  const replayStatusWaiting = ref(false);
  const liveGameStartSeq = ref(0);
  const chat = shallowReactive({
    messages: [] as ChatMessage[], unread: 0, open: false, send: sendChat,
  });
  provide(chatKey, chat);
  provide(identityKey, { issue: () => request('identity:issue', { playerToken: token.value }), bind });
  const connected = ref(false);
  const pending = ref(false);
  const toast = ref('');
  const emoteCooldownUntil = ref(0);
  const liveHoldem = ref(false);
  let joining = false;
  const liveListeners = new Set<(event: LiveGameEvent) => void>();
  let liveSeq = 0;
  let freshDeal = false;
  let freshTribute = false;
  let freshCall = false;
  let publicCallRevealed = false;
  let toastTimer: number;
  let restoreTimer: number;
  let replayWaitTimer: number;
  let pendingReplayStatus: ReplayStatusPayload | null = null;
  let connection = 0;

  function subscribeLive(listener: (event: LiveGameEvent) => void) {
    liveListeners.add(listener);
    return () => { liveListeners.delete(listener); };
  }

  function pushLive(event: LiveGameEventInput) {
    const payload: LiveGameEvent = { ...event, seq: ++liveSeq };
    for (const listener of liveListeners) listener(payload);
  }

  function notify(message: string) {
    toast.value = message;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { toast.value = ''; }, 2800);
  }

  async function request(event: string, data: object): Promise<Reply> {
    if (!socket.connected) return { ok: false, error: '连接中断，正在重连', transient: true };
    try {
      return await socket.timeout(5000).emitWithAck(event, data);
    } catch {
      return { ok: false, error: '服务器响应超时，正在重新连接', transient: true };
    }
  }

  // 聊天不占用游戏操作锁，即使聊天应答较慢，也可继续出牌或下注。
  async function sendChat(text: string) {
    const roomId = room.value?.roomId;
    if (!roomId) return false;
    const reply = await request('chat:send', { roomId, text });
    if (!reply.ok) notify(reply.error);
    return reply.ok;
  }

  async function interact(target: number, kind: InteractionKind) {
    const roomId = room.value?.roomId;
    if (!roomId) return;
    const reply = await request('interaction:throw', { roomId, target, kind });
    if (!reply.ok && room.value?.roomId === roomId) notify(reply.error);
  }

  async function sendEmote(kind: EmoteKind) {
    const roomId = room.value?.roomId;
    if (!roomId) return;
    const reply = await request('emote:send', { roomId, kind });
    if (room.value?.roomId !== roomId) return;
    if (reply.ok) {
      emoteCooldownUntil.value = Date.now() + (reply.cooldownMs ?? 6000);
    } else {
      notify(reply.error);
    }
  }

  function clearReplayStatus() {
    window.clearTimeout(replayWaitTimer);
    replayStatus.value = null;
    replayStatusWaiting.value = false;
    pendingReplayStatus = null;
  }

  function currentSettlement(): { mode: GameMode; finishedAt: number } | null {
    const activeRoom = room.value;
    if (!activeRoom || seat.value === null || seat.value < 0) return null;
    if (activeRoom.mode === 'holdem') {
      if (!standings.value || !holdemFinishedAt.value) return null;
      return { mode: 'holdem', finishedAt: holdemFinishedAt.value };
    }
    const finishedAt = game.result?.finishedAt;
    if (!finishedAt) return null;
    return { mode: activeRoom.mode, finishedAt };
  }

  function syncReplayStatus(startWait = false) {
    const settlement = currentSettlement();
    if (!settlement) {
      if (replayStatus.value) {
        replayStatus.value = null;
      }
      replayStatusWaiting.value = false;
      window.clearTimeout(replayWaitTimer);
      return;
    }
    if (
      pendingReplayStatus
      && pendingReplayStatus.mode === settlement.mode
      && pendingReplayStatus.finishedAt === settlement.finishedAt
    ) {
      replayStatus.value = pendingReplayStatus;
      pendingReplayStatus = null;
      replayStatusWaiting.value = false;
      window.clearTimeout(replayWaitTimer);
      return;
    }
    if (
      replayStatus.value
      && (replayStatus.value.mode !== settlement.mode || replayStatus.value.finishedAt !== settlement.finishedAt)
    ) {
      replayStatus.value = null;
    }
    if (startWait && !replayStatus.value) {
      replayStatusWaiting.value = true;
      window.clearTimeout(replayWaitTimer);
      replayWaitTimer = window.setTimeout(() => {
        replayStatusWaiting.value = false;
      }, 5000);
    }
  }

  function resetTable() {
    holdem.value = null;
    standings.value = null;
    holdemFinishedAt.value = 0;
    liveHoldem.value = false;
    freshDeal = false;
    freshTribute = false;
    freshCall = false;
    publicCallRevealed = false;
    clearReplayStatus();
    Object.assign(game, emptyGame());
  }

  function resetRoom() {
    window.clearTimeout(restoreTimer);
    resumeId = null;
    joining = false;
    seat.value = null;
    room.value = null;
    emoteCooldownUntil.value = 0;
    resetTable();
    Object.assign(chat, { messages: [], unread: 0, open: false });
    pending.value = false;
    history.replaceState(null, '', location.pathname);
  }

  function changeIdentity(credential: string, name: string) {
    resetRoom();
    localStorage.removeItem('ffp:roomId');
    localStorage.removeItem('ffp:testRoomId');
    localStorage.removeItem('ffp:roomId:spectator');
    localStorage.removeItem('ffp:testRoomId:spectator');
    token.value = credential;
    nickname.value = name;
    if (credential) {
      localStorage.setItem('ffp:nickname', name);
      localStorage.setItem('ffp:playerToken', credential);
    } else {
      localStorage.removeItem('ffp:nickname');
      localStorage.removeItem('ffp:playerToken');
    }
  }

  // 同浏览器其他标签页也可能完成迁移。同步身份但不自动抢走其他页面的座位。
  function syncIdentity(event?: StorageEvent) {
    if (event?.key && event.key !== 'ffp:playerToken') return;
    const stored = localStorage.getItem('ffp:playerToken') ?? '';
    if (stored === token.value) return;
    resetRoom();
    token.value = stored;
    nickname.value = localStorage.getItem('ffp:nickname') ?? '';
    reconnect();
  }

  // 先在新设备保留随机凭证。若服务器已提交但应答丢失，重连仍能找回接管的身份。
  const transferKey = 'ffp:pendingTransfer';
  async function bind(code: string): Promise<Reply> {
    if (room.value) return { ok: false, error: '请先返回大厅' };
    if (!connected.value || pending.value || localStorage.getItem(transferKey)) {
      return { ok: false, error: '正在确认设备身份，请稍后再试' };
    }
    const next = 't_' + Array.from(crypto.getRandomValues(new Uint8Array(32)),
      b => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(transferKey, next);
    pending.value = true;
    const reply = await request('identity:bind', { code, next });
    pending.value = false;
    if (!reply.ok && reply.transient) {
      reconnect();
      return reply;
    }
    if (reply.ok && reply.nickname) changeIdentity(next, reply.nickname);
    if (localStorage.getItem(transferKey) === next) localStorage.removeItem(transferKey);
    return reply;
  }

  function revoked() {
    connection++;
    if (token.value === localStorage.getItem('ffp:playerToken')) changeIdentity('', '');
    else syncIdentity();
    notify('身份已迁移到其他设备，请重新输入昵称');
  }

  async function checkIdentity() {
    const epoch = connection;
    const next = localStorage.getItem(transferKey);
    if (next || token.value) {
      pending.value = true;
      for (const credential of [next, token.value]) {
        if (!credential) continue;
        const reply = await request('identity:check', { playerToken: credential });
        if (epoch !== connection) return;
        if (!reply.ok && reply.transient) {
          restoreTimer = window.setTimeout(checkIdentity, 1500);
          return;
        }
        if (credential === next) {
          if (reply.ok && reply.nickname) {
            changeIdentity(credential, reply.nickname);
            notify('身份已接管');
          }
          localStorage.removeItem(transferKey);
        } else if (!reply.ok) revoked();
        if (reply.ok) break;
      }
      pending.value = false;
    }
    restore();
  }

  async function enter(data: { mode: GameMode; withBots: boolean } | { roomId: string; spectator?: boolean; sit?: boolean }, restoring = false) {
    if (pending.value) return;
    const name = nickname.value.trim();
    if (!name && !restoring) return notify('请先输入昵称');
    const epoch = connection;
    pending.value = true;
    joining = 'roomId' in data;
    // 观战没有私有发牌报文来清空旧手。断线期间有可能已重赛或换桌。
    if (restoring && 'spectator' in data && data.spectator) resetTable();
    const reply = await request('mode' in data ? 'room:create' : data.sit ? 'room:sit' : 'room:join', {
      ...data, nickname: name, playerToken: token.value || undefined,
    });
    if (connection !== epoch) return;
    joining = false;
    pending.value = false;
    if (!reply.ok) {
      if (restoring) {
        if (reply.transient) {
          restoreTimer = window.setTimeout(restore, 1500);
        } else {
          localStorage.removeItem(roomKey);
          resetRoom();
        }
      } else if (reply.transient) {
        reconnect();
      }
      notify(reply.error);
      return;
    }
    if (reply.seat === undefined || !reply.roomId) return;
    seat.value = reply.seat;
    localStorage.setItem('ffp:nickname', name);
    if (reply.seat < 0) localStorage.setItem(watchKey, reply.roomId);
    else localStorage.removeItem(watchKey);
    if (reply.playerToken) {
      token.value = reply.playerToken;
      localStorage.setItem('ffp:playerToken', reply.playerToken);
    }
    if ('sit' in data) {
      standings.value = null;
      holdemFinishedAt.value = 0;
      clearReplayStatus();
    } else {
      syncReplayStatus(true);
    }
    resumeId = reply.roomId;
    localStorage.setItem(roomKey, reply.roomId);
  }

  function sit() {
    if (room.value) void enter({ roomId: room.value.roomId, sit: true });
  }

  async function act(event: string, data: object = {}) {
    if (pending.value) return false;
    pending.value = true;
    const epoch = connection;
    const reply = await request(event, data);
    if (connection !== epoch) return false;
    pending.value = false;
    if (!reply.ok) {
      notify(reply.error);
      if (reply.transient) reconnect();
      return false;
    }
    return true;
  }

  async function leave() {
    if (socket.connected && !(await act('room:leave'))) return;
    localStorage.removeItem(roomKey);
    localStorage.removeItem(watchKey);
    resetRoom();
  }

  function restore() {
    const spectator = localStorage.getItem(watchKey) === resumeId;
    if (resumeId && (token.value || spectator)) void enter({ roomId: resumeId, spectator }, true);
  }
  function reconnect() {
    socket.disconnect().connect();
  }
  function resume() {
    if (!document.hidden && !socket.connected) socket.connect();
  }

  onMounted(() => {
    socket.on('connect', () => {
      connected.value = true;
      void checkIdentity();
    });
    socket.on('identity:revoked', revoked);
    socket.on('disconnect', () => {
      connection++;
      window.clearTimeout(restoreTimer);
      joining = false;
      pending.value = false;
      connected.value = false;
    });
    socket.on('room:replaced', () => {
      connection++;
      resetRoom();
      notify('你已在其他页面进入该房间');
    });
    socket.on('room:state', (state: RoomState) => {
      room.value = state;
      if (state.phase === 'waiting' && state.mode !== 'holdem') {
        Object.assign(game, emptyGame());
        clearReplayStatus();
      } else {
        syncReplayStatus(false);
      }
    });
    socket.on('chat:history', (messages: ChatMessage[]) => {
      const last = chat.messages.at(-1)?.id ?? 0;
      if (!chat.open && seat.value !== null) {
        chat.unread += messages.filter(m => m.id > last && m.seat !== seat.value).length;
      }
      chat.messages = messages;
    });
    socket.on('chat:message', (message: ChatMessage) => {
      chat.messages = [...chat.messages, message].slice(-CHAT_HISTORY);
      if (!chat.open && message.seat !== seat.value) chat.unread++;
      pushLive({ kind: 'chat', message });
    });
    socket.on('interaction:show', (interaction: Interaction) => pushLive({ kind: 'interaction', interaction }));
    socket.on('emote:show', (emote: EmoteEvent) => pushLive({ kind: 'emote', emote }));
    socket.on('holdem:state', (state: HoldemState) => {
      // 加入和原连接重连都会在应答前收到快照，不补播断线期间的下注和派奖。
      const startedLive = !joining && holdem.value === null;
      liveHoldem.value = !joining;
      const offset = Date.now() - state.serverNow;
      standings.value = null;
      holdemFinishedAt.value = 0;
      clearReplayStatus();
      holdem.value = { ...state, deadline: state.deadline + offset, nextAt: state.nextAt + offset };
      if (startedLive) liveGameStartSeq.value++;
    });
    socket.on('holdem:over', (result: TournamentResult, finishedAt: number) => {
      const live = !joining && holdem.value !== null;
      holdem.value = null;
      liveHoldem.value = false;
      standings.value = result;
      holdemFinishedAt.value = finishedAt;
      syncReplayStatus(true);
      if (live && seat.value !== null && seat.value >= 0) {
        const me = result.find(row => row.seat === seat.value);
        pushLive({ kind: 'holdem-over', isChampion: me?.rank === 1, won: (me?.scoreChange ?? 0) > 0 });
      }
    });
    // 服务端在 join 的应答前重放发牌和回合。先接收快照，不能依赖此时的本地座位。
    socket.on('game:start', () => {
      Object.assign(game, emptyGame());
      clearReplayStatus();
      freshDeal = true;
      freshTribute = true;
      freshCall = true;
      publicCallRevealed = false;
      if (!joining) liveGameStartSeq.value++;
    });
    socket.on('game:deal', ({ cards }: { cards: Card[] }) => {
      Object.assign(game, emptyGame(), { hand: sortCards(cards) });
      publicCallRevealed = false;
      if (freshDeal) {
        freshDeal = false;
        pushLive({ kind: 'deal' });
      }
    });
    socket.on('game:hand', ({ cards }: { cards: Card[] }) => { game.hand = sortCards(cards); });
    socket.on('game:tribute', (state: GameState['tribute']) => {
      game.tribute = state;
      game.deadline = null;
      if (state) {
        const fresh = freshTribute;
        freshTribute = false;
        if (state.stage === 'done') freshCall = true;
        pushLive({ kind: 'tribute', state, fresh });
      }
    });
    socket.on('game:call-request', () => {
      game.calling = true;
      if (freshCall) {
        freshCall = false;
        pushLive({ kind: 'call-request' });
      }
    });
    socket.on('game:call-result', (call: Card & { callerSeat: number; playedSeat?: number; replay?: boolean }) => {
      game.calling = false;
      game.call = call;
      game.deadline = null;
      if (call.playedSeat !== undefined) {
        publicCallRevealed = true;
        reveal(call.callerSeat, call.playedSeat);
      }
      if (!call.replay) {
        pushLive({ kind: 'call-result', call });
      }
    });
    socket.on('game:team-reveal', (team: Team) => { game.team = team; });
    socket.on('game:play', (play: TablePlay) => {
      const call = game.call;
      let justRevealed: Team | null = null;
      if (call && play.cards.some(card => cardKey(card) === cardKey(call))) {
        reveal(call.callerSeat, play.seat);
        if (!publicCallRevealed) {
          publicCallRevealed = true;
          justRevealed = { callerSeat: call.callerSeat, teammateSeat: play.seat, selfCall: call.callerSeat === play.seat };
        }
      }
      if (play.seat === seat.value) {
        const played = new Set(play.cards.map(cardKey));
        game.hand = game.hand.filter(card => !played.has(cardKey(card)));
      }
      pushLive({ kind: 'play', play });
      if (justRevealed) pushLive({ kind: 'team-reveal', team: justRevealed });
    });
    socket.on('game:pass', ({ seat: passSeat }: { seat: number }) => {
      pushLive({ kind: 'pass', seat: passSeat });
    });
    socket.on('game:round-reset', ({ seat: nextSeat }: { seat: number }) => {
      pushLive({ kind: 'round-reset', seat: nextSeat });
    });
    socket.on('game:turn', (turn: Turn) => {
      game.turn = turn;
      game.canRespond = null;
      game.deadline = null;
      if (turn.rankings) game.rankings = turn.rankings;
    });
    socket.on('game:turn-control', (control: { seat: number; canRespond: boolean; replay?: boolean }) => {
      if (control.seat === game.turn?.seat) game.canRespond = control.canRespond;
      if (!control.replay && control.seat === seat.value) {
        pushLive({ kind: 'my-turn', canRespond: control.canRespond });
      }
    });
    socket.on('game:deadline', ({ expiresAt, serverNow }: { expiresAt: number; serverNow: number }) => {
      game.deadline = Date.now() + expiresAt - serverNow;
    });
    socket.on('game:rank', (rank: { seat: number }) => {
      game.rankings = [...game.rankings, rank.seat];
    });
    socket.on('game:over', (result: GameOver) => {
      const live = Boolean(result.lastPlay && game.turn);
      game.deadline = null;
      game.result = result;
      syncReplayStatus(true);
      if (live) pushLive({ kind: 'game-over', result });
    });
    socket.on('replay:status', (payload: ReplayStatusPayload) => {
      pendingReplayStatus = payload;
      syncReplayStatus(false);
    });
    socket.on('game:rematch-state', (state: RematchState & { serverNow: number }) => {
      const expiresAt = state.expiresAt ? Date.now() + state.expiresAt - state.serverNow : null;
      game.rematch = { ...state, expiresAt };
    });
    socket.on('game:rematch-cancelled', ({ message }) => {
      game.rematch = null;
      notify(message);
    });
    socket.on('game:error', ({ message }) => notify(message || '操作失败'));
    window.addEventListener('online', resume);
    window.addEventListener('focus', resume);
    window.addEventListener('storage', syncIdentity);
    document.addEventListener('visibilitychange', resume);
    socket.connect();
  });

  function reveal(callerSeat: number, teammateSeat: number) {
    game.team = { callerSeat, teammateSeat, selfCall: callerSeat === teammateSeat };
  }

  onUnmounted(() => {
    window.clearTimeout(toastTimer);
    window.clearTimeout(restoreTimer);
    window.clearTimeout(replayWaitTimer);
    window.removeEventListener('online', resume);
    window.removeEventListener('focus', resume);
    window.removeEventListener('storage', syncIdentity);
    document.removeEventListener('visibilitychange', resume);
    socket.removeAllListeners();
    socket.disconnect();
  });

  return {
    room, game, holdem, standings, seat, token, nickname, invite, connected, pending, toast,
    emoteCooldownUntil, liveHoldem, holdemFinishedAt, replayStatus, replayStatusWaiting, liveGameStartSeq,
    clearReplayStatus, subscribeLive, enter, sit, act, interact, sendEmote, leave, notify, reconnect,
  };
}
