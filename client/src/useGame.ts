import { onMounted, onUnmounted, ref, shallowReactive, shallowRef } from 'vue';
import { cardKey, sortCards } from './cards';
import { entry, socket } from './socket';
import type { Card, GameMode, GameOver, GameState, RematchState, RoomState, TablePlay, Team, Turn } from './types';

interface Session {
  roomId: string;
  seat: number;
  playerToken: string;
}
type Reply = ({ ok: true } & Partial<Session>) | { ok: false; error: string; transient?: boolean };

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
  const connected = ref(false);
  const pending = ref(false);
  const toast = ref('');
  let toastTimer: number;
  let restoreTimer: number;
  let connection = 0;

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

  function resetRoom() {
    window.clearTimeout(restoreTimer);
    resumeId = null;
    seat.value = null;
    room.value = null;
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
    socket.on('room:state', (state: RoomState) => { room.value = state; });
    // 服务端在 join 的应答前重放发牌和回合。先接收快照，不能依赖此时的本地座位。
    socket.on('game:deal', ({ cards }: { cards: Card[] }) => {
      Object.assign(game, emptyGame(), { hand: sortCards(cards) });
    });
    socket.on('game:hand', ({ cards }: { cards: Card[] }) => { game.hand = sortCards(cards); });
    socket.on('game:tribute', (state: GameState['tribute']) => {
      game.tribute = state;
      game.deadline = null;
    });
    socket.on('game:call-request', () => { game.calling = true; });
    socket.on('game:call-result', (call: Card & { callerSeat: number; playedSeat?: number }) => {
      game.calling = false;
      game.call = call;
      game.deadline = null;
      if (call.playedSeat !== undefined) reveal(call.callerSeat, call.playedSeat);
    });
    socket.on('game:team-reveal', (team: Team) => { game.team = team; });
    socket.on('game:play', (play: TablePlay) => {
      const call = game.call;
      if (call && play.cards.some(card => cardKey(card) === cardKey(call))) {
        reveal(call.callerSeat, play.seat);
      }
      if (play.seat === seat.value) {
        const played = new Set(play.cards.map(cardKey));
        game.hand = game.hand.filter(card => !played.has(cardKey(card)));
      }
    });
    socket.on('game:turn', (turn: Turn) => {
      game.turn = turn;
      game.canRespond = null;
      game.deadline = null;
      if (turn.rankings) game.rankings = turn.rankings;
    });
    socket.on('game:turn-control', (control: { seat: number; canRespond: boolean }) => {
      if (control.seat === game.turn?.seat) game.canRespond = control.canRespond;
    });
    socket.on('game:deadline', ({ expiresAt, serverNow }: { expiresAt: number; serverNow: number }) => {
      game.deadline = Date.now() + expiresAt - serverNow;
    });
    socket.on('game:rank', (rank: { seat: number }) => {
      game.rankings = [...game.rankings, rank.seat];
    });
    socket.on('game:over', (result: GameOver) => {
      game.deadline = null;
      game.result = result;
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
    window.clearTimeout(toastTimer);
    window.clearTimeout(restoreTimer);
    window.removeEventListener('online', resume);
    window.removeEventListener('focus', resume);
    document.removeEventListener('visibilitychange', resume);
    socket.removeAllListeners();
    socket.disconnect();
  });

  return {
    room, game, seat, token, nickname, invite, connected, pending, toast,
    enter, act, leave, notify, reconnect,
  };
}
