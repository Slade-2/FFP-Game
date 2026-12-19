<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { ArrowLeftRight, ChevronRight, LogOut, RotateCcw, Settings, Timer } from '@lucide/vue';
import { audioEngine } from '../audio';
import { cardKey, cardName, modeNames, playNames, selectRange } from '../cards';
import {
  classifyGameOutcome, createBannerEffect, createBigPlayEffect, getPlayEffect, type TableEffectEvent,
} from '../experience';
import { usePreferences } from '../preferences';
import type { Card, GameState, LiveGameEvent, Panel, RoomState, TablePlay } from '../types';
import CardView from './CardView.vue';
import CalledCard from './CalledCard.vue';
import PlayerSeat from './PlayerSeat.vue';
import CallPanel from './CallPanel.vue';
import Countdown from './Countdown.vue';
import RoomChat from './RoomChat.vue';
import TableEffects from './TableEffects.vue';

const props = defineProps<{
  room: RoomState;
  game: GameState;
  seat: number;
  busy: boolean;
  dealStamp?: number;
  subscribeLive?: (listener: (event: LiveGameEvent) => void) => () => void;
  readonly?: boolean;
  finalPlay?: TablePlay | null;
}>();
const emit = defineEmits<{
  act: [event: string, data?: object];
  panel: [name: Panel];
  notify: [message: string];
  settle: [];
}>();

const { animationsActive } = usePreferences();
const activeEffect = shallowRef<TableEffectEvent | null>(null);
const feltShake = ref(false);
let effectTimer = 0;
let shakeTimer = 0;

function clearEffect() {
  window.clearTimeout(effectTimer);
  activeEffect.value = null;
}

function showEffect(fx: TableEffectEvent | null) {
  window.clearTimeout(effectTimer);
  if (!fx || !animationsActive.value) {
    activeEffect.value = null;
    return;
  }
  activeEffect.value = fx;
  effectTimer = window.setTimeout(() => {
    if (activeEffect.value?.id === fx.id) activeEffect.value = null;
  }, fx.durationMs + 40);
  if (fx.shake) {
    feltShake.value = false;
    window.clearTimeout(shakeTimer);
    requestAnimationFrame(() => {
      if (!animationsActive.value) return;
      feltShake.value = true;
      shakeTimer = window.setTimeout(() => { feltShake.value = false; }, 340);
    });
  }
}

const selected = shallowRef<Card[]>([]);
const last = computed(() => props.finalPlay ?? props.game.result?.lastPlay);
const mine = computed(() => !props.readonly && !props.game.result && props.game.turn?.seat === props.seat);
const locked = computed(() => Boolean(props.readonly || props.game.result || props.busy || props.game.calling
  || (mine.value && props.game.canRespond === false)));
const canPass = computed(() => mine.value && props.game.turn?.table);
const sideOf = (seat: number) => ['bottom', 'right', 'top', 'left'][(seat - Math.max(0, props.seat) + 4) % 4];
const players = computed(() => props.room.players.map(player => ({
  player, side: sideOf(player.seat),
  count: props.game.result?.remainingHands[player.seat].length ?? props.game.turn?.cardCounts[player.seat] ?? 13,
  rank: props.game.rankings.indexOf(player.seat) + 1,
  action: props.game.turn?.tableActions[player.seat],
})));
const name = (seat: number) => props.room.players.find(p => p.seat === seat)?.nickname
  ?? props.game.result?.totals?.find(p => p.seat === seat)?.nickname;
const status = computed(() => {
  const { turn, calling, canRespond } = props.game;
  if (calling) return '请叫牌';
  if (!turn) return '等待首家叫牌';
  if (!mine.value) return name(turn.seat) + ' 思考中…';
  if (canRespond === false && canPass.value) return '没有可管的牌';
  if (turn.mustIncludeDiamondFour) return '首手须带 ♦4';
  if (turn.isLead) return '请领出';
  return '轮到你出牌';
});
let drag: {
  pointer: number; x: number; start: number; end: number; timer: number;
  initial: Card[]; edges: number[];
} | null = null;
let suppressClick = false;

function toggleCard(event: MouseEvent, index: number) {
  // 滑动结束后浏览器还可能派发 click。键盘触发的 click 始终有效。
  if (locked.value || (suppressClick && event.detail)) return;
  if (selected.value.length === 5 && !selected.value.includes(props.game.hand[index])) {
    emit('notify', '一次最多出 5 张牌');
    return;
  }
  const next = selectRange(props.game.hand, selected.value, index, index);
  if (next.length !== selected.value.length) {
    audioEngine.unlockFromGesture();
    audioEngine.play('cardSelect');
  }
  selected.value = next;
}

function startDrag(event: PointerEvent, start: number) {
  if (locked.value || drag || !event.isPrimary || event.button !== 0) return;
  const button = event.currentTarget as HTMLButtonElement;
  button.setPointerCapture(event.pointerId);
  suppressClick = false;
  drag = {
    pointer: event.pointerId, x: event.clientX, start, end: -1, initial: selected.value,
    edges: Array.from(button.parentElement!.children, card => card.getBoundingClientRect().right),
    timer: window.setTimeout(() => preview(start), 180),
  };
}

function preview(end: number) {
  if (!drag || end === drag.end) return;
  window.clearTimeout(drag.timer);
  suppressClick = true;
  drag.end = end;
  const next = selectRange(props.game.hand, drag.initial, drag.start, end);
  if (next.length !== selected.value.length) {
    audioEngine.unlockFromGesture();
    audioEngine.play('cardSelect');
  }
  selected.value = next;
}

function moveDrag(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.pointer) return;
  if (drag.end < 0 && Math.abs(event.clientX - drag.x) < 5) return;
  const index = drag.edges.findIndex(right => event.clientX < right);
  preview(index < 0 ? drag.edges.length - 1 : index);
}

function endDrag(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.pointer) return;
  moveDrag(event);
  window.clearTimeout(drag.timer);
  drag = null;
}

function cancelDrag(event?: PointerEvent) {
  if (!drag || (event && event.pointerId !== drag.pointer)) return;
  window.clearTimeout(drag.timer);
  selected.value = drag.initial;
  drag = null;
}

watch(animationsActive, active => {
  if (!active) {
    clearEffect();
    feltShake.value = false;
  }
});
watch(locked, value => { if (value) cancelDrag(); });
watch([() => props.game.hand, () => props.game.canRespond === false, last], ([hand, cannotPlay, over], [before]) => {
  if (cannotPlay || over || hand !== before) {
    cancelDrag();
    selected.value = [];
  }
});

let unsubscribeLive: (() => void) | null = null;
onMounted(() => {
  if (props.readonly || !props.subscribeLive) return;
  if (props.dealStamp && Date.now() - props.dealStamp < 1200 && !props.game.calling && !props.game.result) {
    showEffect(createBannerEffect('deal', ''));
  }
  unsubscribeLive = props.subscribeLive(event => {
    switch (event.kind) {
      case 'deal':
        showEffect(createBannerEffect('deal', ''));
        break;
      case 'play': {
        const spec = getPlayEffect(event.play.type);
        if (spec.isBig) {
          const suit = event.play.type === 'FLUSH' || event.play.type === 'STRAIGHT_FLUSH'
            ? event.play.cards[0]?.s
            : undefined;
          showEffect(createBigPlayEffect(event.play.type, {
            subtitle: name(event.play.seat),
            suit,
          }));
        } else if (activeEffect.value?.kind !== 'big-play') {
          clearEffect();
        }
        break;
      }
      case 'round-reset':
        if (activeEffect.value?.kind !== 'big-play') clearEffect();
        break;
      case 'call-result':
        showEffect(createBannerEffect('call', '叫牌揭晓', {
          subtitle: `${name(event.call.callerSeat) ?? ''} 叫了 ${cardName(event.call)}`,
          card: event.call,
        }));
        break;
      case 'team-reveal':
        if (!activeEffect.value || activeEffect.value.tier < 5) {
          showEffect(createBannerEffect('team-reveal', event.team.selfCall ? '独打亮牌' : '队友现身', {
            subtitle: event.team.selfCall
              ? `${name(event.team.callerSeat) ?? ''} 1 打 3`
              : `${name(event.team.callerSeat) ?? ''} · ${name(event.team.teammateSeat) ?? ''}`,
          }));
        }
        break;
      case 'game-over': {
        const outcome = classifyGameOutcome(event.result, props.seat);
        if (outcome === 'win' && !activeEffect.value) {
          showEffect(createBannerEffect('win', event.result.rankings[0] === props.seat ? '拿下头游' : '本局胜出'));
        }
        break;
      }
    }
  });
});

onUnmounted(() => {
  cancelDrag();
  clearEffect();
  window.clearTimeout(shakeTimer);
  unsubscribeLive?.();
});
</script>

<template>
  <main class="game-screen" :class="{ readonly }">
    <header v-if="!readonly" class="game-header">
      <button aria-label="离开牌局" @click="emit('panel', 'leave')"><LogOut :size="20" /></button>
      <strong :aria-label="modeNames[room.mode]">{{ room.mode === 'dahua' ? '打花' : '打朋友' }}</strong>
      <button v-if="game.tribute?.stage === 'done' && seat >= 0" class="review-button" @click="emit('panel', 'review')">
        <ArrowLeftRight :size="16" />换牌记录
      </button>
      <em v-else-if="room.mode !== 'dahua'" class="variant">{{ room.mode === 'tribute' ? '贡牌' : '积分' }}</em>
      <span class="room-code">{{ seat < 0 ? '观战' : room.testing ? '测试' : '房间' }} {{ room.roomId }}</span>
      <CalledCard v-if="game.call" :call="game.call" :players="game.result?.totals ?? room.players" />
      <RoomChat :key="String(game.calling)" :seat="seat" />
      <button aria-label="设置" @click="emit('panel', 'settings')"><Settings :size="20" /></button>
    </header>
    <div class="table-container" :class="{ calling: game.calling }">
      <section class="arena" aria-label="牌桌">
        <div class="felt" :class="{ shake: feltShake }" aria-hidden="true"></div>
        <template v-for="{ player, side, count, rank, action } in players" :key="player.seat">
          <PlayerSeat
            :class="side" :player="player" :count="count" :rank="rank" :own-seat="seat" :readonly="readonly"
            :team="game.team" :current="(last?.seat ?? game.turn?.seat) === player.seat"
          />
          <div
            v-if="!last" role="group" class="trick" :class="[side, { latest: game.turn?.table?.seat === player.seat }]"
            :aria-label="player.nickname + '的出牌'"
          >
            <div
              v-if="action?.kind === 'play'"
              :key="action.cards.map(cardKey).join('-')"
              class="played"
              :class="'play-' + getPlayEffect(action.type).style"
            >
              <CardView v-for="(card, idx) in action.cards" :key="cardKey(card)" :card="card" :style="{ '--i': idx }" />
              <small v-if="action.type">{{ playNames[action.type] }}</small>
            </div>
            <span v-else-if="action" class="passed">不出</span>
          </div>
        </template>
        <div v-if="last" class="final-play" :class="sideOf(last.seat)" role="status">
          <div class="final-title">最后一手</div>
          <div class="final-cards">
            <CardView v-for="(card, i) in last.cards" :key="cardKey(card)" :card="card" :style="{ '--i': i }" />
          </div>
          <div class="final-caption"><span class="truncate">{{ name(last.seat) }}</span> · {{ playNames[last.type] }}</div>
        </div>
        <div v-else-if="game.call && game.turn?.mustIncludeDiamondFour" class="announcement" role="status">
          <CardView :card="game.call" />
          <span><bdi>{{ name(game.call.callerSeat) }}</bdi> 叫了 {{ cardName(game.call) }}</span>
        </div>
        <div v-else class="crest" aria-hidden="true">
          <img src="/mark.svg" alt="" /><span>{{ room.mode === 'dahua' ? '打花' : '打朋友' }}</span>
        </div>
        <TableEffects v-if="!readonly" :effect="activeEffect" />
      </section>
      <template v-if="!readonly">
        <section v-if="last" class="controls" data-chat-stop>
          <button class="settle" @click="emit('settle')">查看结算<ChevronRight :size="17" /></button>
        </section>
        <section v-else class="controls" data-chat-stop :class="{ active: mine }">
          <div class="turn-note" role="status">
            <Timer v-if="mine" :size="17" />
            <span class="truncate">{{ status }}</span>
            <Countdown v-if="game.deadline && mine" :deadline="game.deadline" />
          </div>
          <div v-if="mine && game.canRespond !== null" class="action-row">
            <button v-if="canPass" class="pass" data-no-tap-sfx :disabled="busy" @click="emit('act', 'game:pass')">
              {{ game.canRespond ? '不出' : '要不起' }}
            </button>
            <button
              v-if="game.canRespond" class="primary play" data-no-tap-sfx :disabled="busy || !selected.length"
              @click="emit('act', 'game:play', { cards: selected })"
            >出牌</button>
          </div>
          <button v-if="selected.length" class="clear" aria-label="取消选牌" @click="selected = []">
            <RotateCcw :size="16" /><span>重选</span>
          </button>
        </section>
        <CallPanel
          v-if="game.calling" data-chat-avoid :hand="game.hand" :deadline="game.deadline" :busy="busy"
          @call="emit('act', 'game:call', $event)"
        />
      </template>
    </div>
    <template v-if="!readonly">
      <section v-if="seat < 0" class="hand-zone">
        <div class="spectator-bar" data-spectator>
          <button
            type="button" class="spectator-avatar" data-self-avatar data-no-tap-sfx
            aria-label="观战发送全屏表情" title="点击发送全屏表情"
          >
            <i class="portrait cat-spectator" aria-hidden="true" /><span>表情</span>
          </button>
          <p>观战中 · 只显示公开牌面</p>
        </div>
      </section>
      <section v-else class="hand-zone" aria-label="我的手牌">
        <div
          v-if="game.hand.length" :key="dealStamp" class="hand" @contextmenu.prevent
          @pointermove="moveDrag" @pointerup="endDrag" @pointercancel="cancelDrag" @lostpointercapture="cancelDrag"
        >
          <button
            v-for="(card, i) in game.hand" :key="cardKey(card)" class="hand-card" data-no-tap-sfx
            :aria-label="cardName(card)" :aria-pressed="selected.includes(card)" :style="{ '--i': i }"
            :data-card-key="card.r + ':' + card.s"
            :disabled="locked" @pointerdown="startDrag($event, i)" @click="toggleCard($event, i)"
          >
            <CardView :card="card" />
          </button>
        </div>
        <p v-else>你已出完 · 第 {{ game.rankings.indexOf(seat) + 1 }} 名</p>
      </section>
    </template>
  </main>
</template>
<style src="../table.css"></style>
