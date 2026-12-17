import { onMounted, onUnmounted, provide, ref, shallowReactive, shallowRef, type InjectionKey } from 'vue';
import { CHAT_HISTORY, type ChatMessage } from '../../server/chat';
import type { HoldemState, TournamentResult } from '../../server/holdem';
import { cardKey, sortCards } from './cards';
import { entry, socket } from './socket';
import type { Card, GameMode, GameOver, GameState, LiveGameEvent, LiveGameEventInput, RematchState, RoomState, TablePlay, Team, Turn } from './types';

interface Session {
  roomId: string;
  seat: number;
  playerToken: string;
}
type Reply = ({ ok: true } & Partial<Session>) | { ok: false; error: string; transient?: boolean };

export const chatKey: InjectionKey<{
  messages: ChatMessage[];
  unread: number;
  open: boolean;
  preview: ChatMessage | null;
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
  const chat = shallowReactive({
    messages: [] as ChatMessage[], unread: 0, open: false, preview: null as ChatMessage | null, send: sendChat,
  });
  provide(chatKey, chat);
  const connected = ref(false);
  const pending = ref(false);
  const toast = ref('');
  const freshHoldem = ref(false);
  const liveListeners = new Set<(event: LiveGameEvent) => void>();
  let liveSeq = 0;
  let freshDeal = false;
  let freshTribute = false;
  let freshCall = false;
  let publicCallRevealed = false;
  let toastTimer: number;
  let previewTimer: number;
  let restoreTimer: number;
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

  function resetRoom() {
    window.clearTimeout(restoreTimer);
    resumeId = null;
    seat.value = null;
    room.value = null;
    holdem.value = null;
    standings.value = null;
    freshHoldem.value = false;
    freshDeal = false;
    freshTribute = false;
    freshCall = false;
    publicCallRevealed = false;
    window.clearTimeout(previewTimer);
    Object.assign(chat, { messages: [], unread: 0, open: false, preview: null });
    pending.value = false;
    Object.assign(game, emptyGame());
    history.replaceState(null, '', location.pathname);
  }

  async function enter(data: { mode: GameMode; withBots: boolean } | { roomId: string }, restoring = false) {
    if (pending.value) return;
    const name = nickname.value.trim();
    if (!name && !restoring) return notify('请先输入昵称');
    const epoch = connection;
    pending.value = true;
    const reply = await request('mode' in data ? 'room:create' : 'room:join', {
      ...data, nickname: name, playerToken: token.value || undefined,
    });
    if (connection !== epoch) return;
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
    if (reply.seat === undefined || !reply.roomId || !reply.playerToken) return;
    seat.value = reply.seat;
    token.value = reply.playerToken;
    resumeId = reply.roomId;
    localStorage.setItem('ffp:playerToken', reply.playerToken);
    localStorage.setItem('ffp:nickname', name);
    localStorage.setItem(roomKey, reply.roomId);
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
    resetRoom();
  }

  function restore() {
    if (resumeId && token.value) void enter({ roomId: resumeId }, true);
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
      restore();
    });
    socket.on('disconnect', () => {
      connection++;
      window.clearTimeout(restoreTimer);
      pending.value = false;
      connected.value = false;
    });
    socket.on('room:replaced', () => {
      connection++;
      resetRoom();
      notify('你已在其他页面进入该房间');
    });
    socket.on('room:state', (state: RoomState) => {
      if (room.value?.phase === 'waiting' && state.phase === 'playing' && state.mode === 'holdem') {
        freshHoldem.value = true;
      } else if (state.phase === 'waiting') {
        freshHoldem.value = false;
      }
      room.value = state;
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
      if (chat.open) return;
      if (message.seat !== seat.value) chat.unread++;
      chat.preview = message;
      window.clearTimeout(previewTimer);
      previewTimer = window.setTimeout(() => { chat.preview = null; }, 3800);
    });
    socket.on('holdem:state', (state: HoldemState) => {
      const offset = Date.now() - state.serverNow;
      standings.value = null;
      holdem.value = { ...state, deadline: state.deadline + offset, nextAt: state.nextAt + offset };
    });
    socket.on('holdem:over', (result: TournamentResult) => {
      const live = holdem.value !== null;
      holdem.value = null;
      freshHoldem.value = false;
      standings.value = result;
      if (live && seat.value !== null) {
        const me = result.find(row => row.seat === seat.value);
        pushLive({ kind: 'holdem-over', isChampion: me?.rank === 1, won: (me?.scoreChange ?? 0) > 0 });
      }
    });
    // 服务端在 join 的应答前重放发牌和回合。先接收快照，不能依赖此时的本地座位。
    socket.on('game:start', () => {
      freshDeal = true;
      freshTribute = true;
      freshCall = true;
      publicCallRevealed = false;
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
      if (live) pushLive({ kind: 'game-over', result });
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
    document.addEventListener('visibilitychange', resume);
    socket.connect();
  });

  function reveal(callerSeat: number, teammateSeat: number) {
    game.team = { callerSeat, teammateSeat, selfCall: callerSeat === teammateSeat };
  }

  onUnmounted(() => {
    window.clearTimeout(previewTimer);
    window.clearTimeout(toastTimer);
    window.clearTimeout(restoreTimer);
    window.removeEventListener('online', resume);
    window.removeEventListener('focus', resume);
    document.removeEventListener('visibilitychange', resume);
    socket.removeAllListeners();
    socket.disconnect();
  });

  return {
    room, game, holdem, standings, seat, token, nickname, invite, connected, pending, toast,
    freshHoldem, subscribeLive, enter, act, leave, notify, reconnect,
  };
}
