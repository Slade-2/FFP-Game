<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { Check, ChevronRight, Hourglass, LockKeyhole, LogOut, Settings } from '@lucide/vue';
import type { TributeState } from '../../../server/tribute';
import { audioEngine } from '../audio';
import { cardKey, cardName, sortCards } from '../cards';
import { createBannerEffect, diffTributeState, type TableEffectEvent } from '../experience';
import { usePreferences } from '../preferences';
import type { Card, Panel, RoomState } from '../types';
import CardView from './CardView.vue';
import Countdown from './Countdown.vue';
import TransferList from './TransferList.vue';
import RoomChat from './RoomChat.vue';
import PlayerAvatar from './PlayerAvatar.vue';
import TableEffects from './TableEffects.vue';

const props = defineProps<{
  room: RoomState;
  seat: number;
  hand: Card[];
  state: TributeState;
  deadline: number | null;
  busy: boolean;
  freshStamp?: number;
  readonly?: boolean;
}>();
const emit = defineEmits<{
  act: [event: string, data: object];
  panel: [name: Panel];
}>();

const { animationsActive } = usePreferences();
const activeEffect = shallowRef<TableEffectEvent | null>(null);
let effectTimer = 0;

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
}

const selected = ref<number[]>([]);
const steps = computed(() => [
  { stage: 'give', label: '贡牌' },
  ...(props.state.winners.length === 3 ? [{ stage: 'take', label: '选贡' }] : []),
  { stage: 'return', label: '还贡' },
  ...(props.state.losers.length > 1 ? [{ stage: 'pick', label: '选牌' }] : []),
  { stage: 'done', label: '完成' },
]);
const step = computed(() => steps.value.findIndex(item => item.stage === props.state.stage));
const mine = computed(() => props.state.actors.includes(props.seat));
const returning = computed(() => mine.value && props.state.stage === 'return');
const required = computed(() => returning.value ? props.state.returnCount : 1);
const preview = computed(() => props.hand.filter(card => selected.value.includes(cardKey(card))));
// 贡出的牌只用于回显。如果原牌被还给自己，手中只保留拿回的那一张。
const given = computed(() => props.state.stage === 'done' ? [] : props.state.gifts
  .filter(item => item.from === props.seat && !props.hand.some(c => cardKey(c) === cardKey(item.card)))
  .map(item => item.card));
const displayHand = computed(() => sortCards([...props.hand, ...given.value]));
const received = computed(() => [...props.state.gifts, ...props.state.returns]
  .filter(item => item.to === props.seat).map(item => cardKey(item.card)));
const chooseLabel = computed(() => props.state.stage === 'take' ? '选贡牌' : '选还贡牌');
const name = (seat: number) => seat === props.seat ? '我' : props.room.players.find(p => p.seat === seat)?.nickname;
const status = computed(() => {
  const { actors, stage, returnCount, giveCount, winners } = props.state;
  if (stage === 'give') return `每人贡出最大的 ${giveCount} 张牌`;
  if (stage === 'done') return '换牌完成，即将叫牌';
  if (returning.value) return `选 ${returnCount} 张还贡，不能还 ♦4`;
  if (stage === 'return') return (winners.includes(props.seat) ? '已还贡 · ' : '') + '等待' + actors.map(name).join('、') + '还贡';
  return mine.value ? '轮到你' + chooseLabel.value : '等待' + name(actors[0]) + chooseLabel.value;
});
const pending = computed(() => props.state.winners.filter(seat =>
  !(!props.readonly && returning.value && seat === props.seat) && !props.state.returns.some(item => item.from === seat),
));

watch([() => props.state.stage, mine], () => { selected.value = []; });
watch(animationsActive, active => {
  if (!active) showEffect(null);
});
watch(() => props.state, (next, prev) => {
  if (props.readonly) return;
  const events = diffTributeState(prev, next, props.seat, false);
  for (const evt of events) {
    if (evt.type === 'give') {
      audioEngine.play('tributeExchange');
      showEffect(createBannerEffect('tribute', '贡牌开始', { subtitle: '交出最大手牌' }));
    } else if (evt.type === 'transfer') {
      audioEngine.play('tributeExchange');
    } else if (evt.type === 'done') {
      audioEngine.play('teamReveal');
      showEffect(createBannerEffect('tribute', '换牌完成', { subtitle: '即将进入叫牌', durationMs: 820 }));
    } else if (evt.type === 'my-turn') {
      audioEngine.play('myTurn');
    }
  }
});

onMounted(() => {
  if (props.readonly) return;
  if (props.freshStamp && Date.now() - props.freshStamp < 1200 && props.state.stage === 'give') {
    showEffect(createBannerEffect('tribute', '贡牌开始', { subtitle: '交出最大手牌' }));
  }
});

onUnmounted(() => window.clearTimeout(effectTimer));

function select(card: Card) {
  const key = cardKey(card);
  const before = selected.value.join(',');
  if (selected.value.includes(key)) selected.value = selected.value.filter(item => item !== key);
  else if (required.value === 1) selected.value = [key];
  else if (selected.value.length < required.value) selected.value.push(key);
  if (selected.value.join(',') !== before) {
    audioEngine.unlockFromGesture();
    audioEngine.play('cardSelect');
  }
}

function submit() {
  const { stage, gifts, returns } = props.state;
  const pool = stage === 'take' ? gifts : returns;
  const cards = returning.value
    ? preview.value
    : pool.filter(item => item.to === null && selected.value.includes(cardKey(item.card))).map(item => item.card);
  emit('act', 'game:exchange', { stage, cards });
}
</script>

<template>
  <main class="exchange" :class="{ readonly, opening: !readonly && state.stage === 'give', paired: state.winners.length === 2 }">
    <header v-if="!readonly" class="game-header">
      <button aria-label="离开牌局" @click="emit('panel', 'leave')"><LogOut :size="19" /></button>
      <span class="room-code">{{ seat < 0 ? '观战' : '房间' }} {{ room.roomId }}</span>
      <nav class="stage-nav" aria-label="换牌进度">
        <template v-for="(item, i) in steps" :key="item.stage">
          <ChevronRight v-if="i" :size="15" />
          <b :aria-current="i === step ? 'step' : undefined" :class="{ completed: i < step }">{{ item.label }}</b>
        </template>
      </nav>
      <RoomChat :key="state.stage + mine" :seat="seat" />
      <button aria-label="设置" @click="emit('panel', 'settings')"><Settings :size="19" /></button>
    </header>
    <nav v-else class="stage-nav readonly-stage-nav" aria-label="换牌进度">
      <template v-for="(item, i) in steps" :key="item.stage">
        <ChevronRight v-if="i" :size="15" />
        <b :aria-current="i === step ? 'step' : undefined" :class="{ completed: i < step }">{{ item.label }}</b>
      </template>
    </nav>

    <section v-if="!readonly && seat < 0" class="watch-exchange paper">
      <h2>换牌中</h2>
      <div v-for="player in room.players" :key="player.seat">
        <PlayerAvatar :seat="player.seat" :viewer="seat" :name="player.nickname" />
        <strong class="truncate">{{ player.nickname }}</strong>
        <span>{{ state.actors.includes(player.seat) ? '正在操作' : state.losers.includes(player.seat) ? '贡牌方' : '收贡方' }}</span>
      </div>
      <div class="spectator-bar" data-spectator>
        <button
          type="button" class="spectator-avatar" data-self-avatar data-no-tap-sfx
          aria-label="观战发送全屏表情" title="点击发送全屏表情"
        >
          <i class="portrait cat-spectator" aria-hidden="true" /><span>表情</span>
        </button>
        <p>观战中 · 换牌内容仅对参赛玩家可见</p>
      </div>
    </section>
    <div v-else class="trade-desk">
      <section class="ledger paper" :data-chat-avoid="mine && state.stage === 'take' ? '' : undefined" :class="{ active: ['give', 'take'].includes(state.stage) }">
        <header>
          <h2>贡牌</h2>
          <span v-if="state.winners.length === 3" class="sequence">
            <template v-for="(s, i) in state.winners" :key="s">
              <ChevronRight v-if="i" :size="12" />
              <span class="truncate" :class="{ current: state.stage === 'take' && state.actors.includes(s) }">{{ name(s) }}</span>
            </template>
            <span>· 两轮</span>
          </span>
          <span v-else-if="state.winners.length === 1">独打胜出 · 三家各贡两张</span>
          <span v-else>{{ state.giveCount === 2 ? '双贡' : '单贡' }} · 从大到小轮流发</span>
        </header>
        <TransferList
          :transfers="state.gifts" :players="room.players" :seat="seat" :busy="busy"
          :interactive="!readonly" :readonly="readonly"
          :choosing="!readonly && mine && state.stage === 'take'" :selected="!readonly && state.stage === 'take' ? selected[0] : undefined"
          @choose="select"
        />
      </section>
      <section class="ledger paper" :data-chat-avoid="!readonly && mine && state.stage === 'pick' ? '' : undefined" :class="{ active: ['return', 'pick'].includes(state.stage) }">
        <header>
          <h2>还贡</h2>
          <span v-if="state.losers.length === 1" class="loser-target">
            <PlayerAvatar :seat="state.losers[0]" :viewer="seat" :name="name(state.losers[0]) ?? ''" :readonly="readonly" />
            <span class="truncate">{{ name(state.losers[0]) }} 收齐 6 张</span>
          </span>
          <span v-else class="sequence">
            <template v-for="(s, i) in state.pickOrder" :key="s">
              <ChevronRight v-if="i" :size="12" />
              <span class="truncate" :class="{ current: state.stage === 'pick' && state.actors.includes(s) }">{{ name(s) }}</span>
            </template>
            <span>· {{ state.giveCount === 2 ? '两轮' : '一轮' }}</span>
          </span>
        </header>
        <TransferList
          :transfers="state.returns" :players="room.players" :seat="seat" :busy="busy"
          :interactive="!readonly" :readonly="readonly"
          :choosing="!readonly && mine && state.stage === 'pick'" :selected="!readonly && state.stage === 'pick' ? selected[0] : undefined"
          @choose="select"
        />
        <div v-if="state.returns.length < state.gifts.length" class="pending-returns">
          <div v-if="!readonly && returning" class="preview" aria-label="待确认的还贡牌">
            <template v-for="(_, i) in required" :key="i">
              <CardView v-if="preview[i]" class="compact" :card="preview[i]" />
              <span v-else aria-hidden="true">+</span>
            </template>
          </div>
          <div v-for="s in pending" :key="s" class="pending-player">
            <PlayerAvatar :seat="s" :viewer="seat" :name="name(s) ?? ''" :readonly="readonly" />
            <strong class="truncate">{{ name(s) }}</strong>
            <Hourglass :size="14" />待还 {{ state.returnCount }} 张
          </div>
        </div>
      </section>
    </div>

    <div v-if="!readonly" class="trade-dock" data-chat-stop>
      <div class="trade-action">
        <div class="trade-prompt" role="status">
          <Check v-if="state.stage === 'done'" :size="19" />
          <span class="truncate">{{ status }}</span>
          <Countdown v-if="mine && deadline" :deadline="deadline" />
        </div>
        <button v-if="mine" class="primary" :disabled="busy || selected.length !== required" @click="submit">
          {{ returning ? '确认还贡' : '确认选牌' }}
          <small v-if="returning">{{ selected.length }}/{{ required }}</small>
        </button>
      </div>
      <section v-if="seat >= 0" class="hand-grid" :class="{ short: displayHand.length <= 13 }" aria-label="我的手牌">
        <button
          v-for="(card, i) in displayHand" :key="cardKey(card)" class="trade-card" data-no-tap-sfx :style="{ '--i': i }"
          :aria-label="cardName(card) + (given.includes(card) ? '，已贡出' : '')" :aria-pressed="selected.includes(cardKey(card))"
          :class="{ given: given.includes(card), received: received.includes(cardKey(card)), locked: returning && !cardKey(card) }"
          :disabled="busy || !returning || given.includes(card) || !cardKey(card) || (required > 1 && selected.length === required && !selected.includes(cardKey(card)))"
          @click="select(card)"
        >
          <CardView class="compact" :card="card" />
          <LockKeyhole v-if="returning && !cardKey(card)" class="lock" :size="14" />
        </button>
      </section>
    </div>
    <TableEffects v-if="!readonly" :effect="activeEffect" />
  </main>
</template>

<style src="../tribute.css"></style>
