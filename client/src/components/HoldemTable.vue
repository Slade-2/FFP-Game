<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { Bot, Coins, LogOut, Settings, Timer, Trophy, WifiOff } from '@lucide/vue';
import type { HoldemState } from '../../../server/holdem';
import { audioEngine } from '../audio';
import {
  createBannerEffect, createBigPlayEffect, diffHoldemState, getPlayEffect, type TableEffectEvent,
} from '../experience';
import { usePreferences } from '../preferences';
import { chipCount, chipMoves, flyChips, POT_INTERVAL } from '../holdemChips';
import type { Panel, RoomState } from '../types';
import { cardKey } from '../cards';
import CardView from './CardView.vue';
import Countdown from './Countdown.vue';
import HoldemControls from './HoldemControls.vue';
import RoomChat from './RoomChat.vue';
import PlayerAvatar from './PlayerAvatar.vue';
import TableEffects from './TableEffects.vue';

const props = defineProps<{ state: HoldemState; room: RoomState; seat: number; busy: boolean; live: boolean; readonly?: boolean }>();
const emit = defineEmits<{
  act: [event: string, data: object]; panel: [name: Panel]; notify: [message: string];
}>();

const { animationsActive } = usePreferences();
const activeEffect = shallowRef<TableEffectEvent | null>(null);
const feltShake = ref(false);
const potBump = ref(false);
const chipLayer = ref<HTMLElement>();
let chipsInAt = 0;
const flippedBoard = ref<Record<number, number>>({});
const seatPulse = ref<Record<number, 'bet' | 'allin' | 'out'>>({});
const dealKey = ref(0);
let effectTimer = 0;
let shakeTimer = 0;
let potTimer = 0;
let flipTimer = 0;
let pulseTimer = 0;
let outcomeTimer = 0;

function clearChips() {
  chipsInAt = 0;
  const layer = chipLayer.value;
  if (!layer) return;
  layer.getAnimations?.({ subtree: true }).forEach(a => a.cancel());
  layer.replaceChildren();
  layer.parentElement?.querySelectorAll('.pot-stack').forEach(pile => pile.getAnimations?.().forEach(a => a.cancel()));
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

function triggerPotBump() {
  if (!animationsActive.value) return;
  potBump.value = false;
  window.clearTimeout(potTimer);
  requestAnimationFrame(() => {
    if (!animationsActive.value) return;
    potBump.value = true;
    potTimer = window.setTimeout(() => { potBump.value = false; }, 320);
  });
}

function pulseSeats(entries: Array<[number, 'bet' | 'allin' | 'out']>, ms = 680) {
  if (!animationsActive.value || !entries.length) return;
  window.clearTimeout(pulseTimer);
  const next: Record<number, 'bet' | 'allin' | 'out'> = {};
  for (const [seatId, kind] of entries) next[seatId] = kind;
  seatPulse.value = next;
  pulseTimer = window.setTimeout(() => { seatPulse.value = {}; }, ms);
}

const streets = { preflop: '翻牌前', flop: '翻牌', turn: '转牌', river: '河牌' };
const actions = { check: '过牌', call: '跟注', raise: '加注', allin: '全下', fold: '弃牌' };
const pot = computed(() => props.state.pots.reduce((total, amount) => total + amount, 0));
const mine = computed(() => props.state.players.find(p => p.seat === props.seat));
const last = computed(() => props.state.players.some(p => p.rank === 1));
const name = (seat: number) => props.room.players.find(p => p.seat === seat)?.nickname;
const tied = (rank: number) => props.state.players.filter(p => p.rank === rank).length > 1;
const potLabel = (i: number) => i ? '边池' + i : '主池';
const seats = computed(() => {
  const { players, button, smallSeat, bigSeat, actor, result } = props.state;
  const origin = Math.max(0, players.findIndex(p => p.seat === props.seat));
  // 固定自己在下方，其余按实际座次顺时针排布。淘汰后也保留原位。
  const slots = [[], [], [0, 3], [0, 2, 4], [0, 1, 3, 5], [0, 1, 2, 4, 5], [0, 1, 2, 3, 4, 5]];
  return players.map((p, i) => {
    const member = props.room.players.find(m => m.seat === p.seat)!;
    const out = p.rank && p.rank > 1;
    const win = result?.awards.reduce((n, award) => n + (award.winners.find(w => w.seat === p.seat)?.amount ?? 0), 0);
    const label = p.allIn ? '全下' : p.action ? actions[p.action] : '下注';
    let status = label + (p.bet || (!p.action && !p.allIn) ? ' ' + p.bet : '');
    if (p.folded) status = '弃牌' + (p.bet ? ' ' + p.bet : '');
    if (out) status = '淘汰 #' + p.rank;
    else if (win) status = '赢得 ' + win;
    const marker = p.seat === button ? (p.seat === smallSeat ? 'D·小' : 'D')
      : p.seat === smallSeat ? '小' : p.seat === bigSeat ? '大' : '';
    return {
      ...p, member, status, out, marker, win, active: p.seat === actor,
      own: p.seat === props.seat, slot: slots[players.length][(i - origin + players.length) % players.length],
    };
  });
});

function handleHoldemDiff(prev: HoldemState | null, next: HoldemState) {
  if (props.readonly) return;
  if (!props.live || prev?.handNumber !== next.handNumber) {
    clearChips();
    window.clearTimeout(outcomeTimer);
  }
  if (!props.live) return;
  const events = diffHoldemState(prev, next, props.seat, props.live);
  if (!events.length) return;

  let playedShowdownSfx = false;
  let shownMajorBanner = false;
  const pulses: Array<[number, 'bet' | 'allin' | 'out']> = [];

  for (const evt of events) {
    if (chipLayer.value && animationsActive.value && (evt.type === 'deal' || evt.type === 'action')) {
      const duration = flyChips(chipLayer.value, chipMoves(evt, next), next.big);
      if (duration) chipsInAt = Math.max(chipsInAt, performance.now() + duration);
    }
    switch (evt.type) {
      case 'deal':
        dealKey.value++;
        flippedBoard.value = {};
        audioEngine.play('deal');
        audioEngine.play('bet');
        triggerPotBump();
        showEffect(createBannerEffect('deal', ''));
        break;
      case 'board-flip': {
        audioEngine.playBoardFlips(evt.newIndices.length);
        if (animationsActive.value) {
          window.clearTimeout(flipTimer);
          const map: Record<number, number> = {};
          evt.newIndices.forEach((boardIdx, order) => { map[boardIdx] = order; });
          flippedBoard.value = map;
          flipTimer = window.setTimeout(() => { flippedBoard.value = {}; }, 720);
        }
        break;
      }
      case 'action':
        if (evt.action === 'allin') {
          audioEngine.play('allIn');
          pulses.push([evt.seat, 'allin']);
          triggerPotBump();
          showEffect(createBannerEffect('all-in', '全下', {
            subtitle: `${name(evt.seat) ?? ''} · ALL IN`,
          }));
          shownMajorBanner = true;
        } else if (evt.action === 'call' || evt.action === 'raise') {
          audioEngine.play('bet');
          pulses.push([evt.seat, 'bet']);
          triggerPotBump();
        } else if (evt.action === 'check') {
          audioEngine.play('pass');
          pulses.push([evt.seat, 'bet']);
        } else if (evt.action === 'fold') {
          audioEngine.play('fold');
        }
        break;
      case 'showdown': {
        const spec = getPlayEffect(evt.hand);
        if (spec.isBig) {
          const winnerLabel = evt.winnerSeats.map(s => name(s)).filter(Boolean).join(' / ');
          audioEngine.playForType(evt.hand);
          playedShowdownSfx = true;
          showEffect(createBigPlayEffect(evt.hand, { subtitle: winnerLabel || undefined }));
          shownMajorBanner = true;
        }
        break;
      }
      case 'hand-result': {
        window.clearTimeout(outcomeTimer);
        // 最后一笔筹码先落桌，再依次分池。只延后视觉和提示音，行动与发牌照常。
        const delay = Math.max(playedShowdownSfx ? 420 : 120, chipsInAt - performance.now() + 50);
        const moves = chipMoves(evt, next);
        if (chipLayer.value && animationsActive.value) {
          const layer = chipLayer.value;
          layer.parentElement?.querySelectorAll('.pot-stack').forEach((pile, i) => {
            pile.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: 110, delay: delay + i * POT_INTERVAL, fill: 'backwards' });
          });
          flyChips(layer, moves, next.big, delay);
        }
        if (evt.wonByMe) {
          const firstWin = moves.find(m => m.kind === 'award' && m.seat === props.seat);
          outcomeTimer = window.setTimeout(() => audioEngine.play('win'), delay + (firstWin?.pot ?? 0) * POT_INTERVAL);
          if (!shownMajorBanner) {
            showEffect(createBannerEffect('win', '收下底池'));
            shownMajorBanner = true;
          }
        } else if (evt.lostByMe && !playedShowdownSfx) {
          outcomeTimer = window.setTimeout(() => audioEngine.play('lose'), delay);
        }
        break;
      }
      case 'eliminate':
        for (const s of evt.seats) pulses.push([s, 'out']);
        audioEngine.play('eliminate');
        if (!shownMajorBanner) {
          const who = evt.seats.map(s => name(s)).filter(Boolean).join('、');
          showEffect(createBannerEffect('eliminate', evt.includesMe ? '遗憾淘汰' : '玩家淘汰', {
            subtitle: evt.includesMe && evt.myRank ? `第 ${evt.myRank} 名` : who,
          }));
          shownMajorBanner = true;
        }
        break;
      case 'champion':
        audioEngine.play('champion');
        showEffect(createBannerEffect('champion', '冠军诞生', {
          subtitle: `${name(evt.winnerSeat) ?? ''} 夺得冠军`,
        }));
        shownMajorBanner = true;
        break;
      case 'my-turn':
        audioEngine.play('myTurn');
        break;
    }
  }

  if (pulses.length) pulseSeats(pulses);
}

const now = ref(Date.now());
const timer = props.readonly ? 0 : window.setInterval(() => { now.value = Date.now(); }, 500);
onMounted(() => {
  if (!props.readonly) handleHoldemDiff(null, props.state);
});
onBeforeUnmount(() => {
  clearChips();
  if (timer) window.clearInterval(timer);
  window.clearTimeout(effectTimer);
  window.clearTimeout(shakeTimer);
  window.clearTimeout(potTimer);
  window.clearTimeout(flipTimer);
  window.clearTimeout(pulseTimer);
  window.clearTimeout(outcomeTimer);
});
const blindClock = computed(() => {
  const seconds = Math.ceil((props.state.nextAt - now.value) / 1000);
  if (seconds <= 0) return '下手升盲';
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
});
watch(animationsActive, active => {
  if (!active) {
    clearChips();
    showEffect(null);
    feltShake.value = false;
    potBump.value = false;
    flippedBoard.value = {};
    seatPulse.value = {};
  }
});
watch(() => props.state, (next, prev) => {
  if (!props.readonly) handleHoldemDiff(prev, next);
}, { flush: 'post' });
watch(() => mine.value?.rank, rank => {
  if (!props.readonly && rank && rank > 1) emit('notify', '你已淘汰 · ' + (tied(rank) ? '并列' : '') + '第 ' + rank + ' 名');
});
</script>

<template>
  <main class="holdem-table" :class="{ readonly }">
    <header v-if="!readonly" class="holdem-header">
      <button aria-label="离开牌局" @click="emit('panel', 'leave')"><LogOut :size="19" /></button>
      <strong>德州</strong>
      <span class="room-code">{{ seat < 0 ? '观战' : room.testing ? '测试' : '房间' }} {{ room.roomId }}</span>
      <div class="blind-bar" aria-label="盲注级别">
        <b>第 {{ state.level }} 级</b>
        <span>盲注 {{ state.small }}/{{ state.big }}</span>
        <span class="blind-clock"><Timer :size="15" />{{ blindClock }}</span>
        <span>下级 {{ state.nextSmall }}/{{ state.nextSmall * 2 }}</span>
      </div>
      <span class="hand-count">第 {{ state.handNumber }} 手</span>
      <RoomChat :seat="seat" />
      <button aria-label="设置" @click="emit('panel', 'settings')"><Settings :size="19" /></button>
    </header>

    <section class="holdem-arena" aria-label="德州牌桌">
      <div class="felt" :class="{ shake: feltShake }" aria-hidden="true" />
      <div v-if="!readonly" ref="chipLayer" class="chip-layer" aria-hidden="true" />
      <section class="board" :class="{ settled: state.result }" aria-label="公共牌和底池">
        <div class="pot-total" :class="{ bump: potBump }">
          <i v-if="state.pots.length === 1" class="pot-stack poker-chip" data-chip-pot="0" :style="{ '--count': chipCount(pot, state.big) }" aria-hidden="true" />
          <Coins v-else :size="18" />
          底池 <b>{{ pot }}</b><span>{{ state.result?.showdown ? '摊牌' : streets[state.street] }}</span>
          <strong
            v-if="activeEffect?.title" :key="activeEffect.id"
            class="pot-banner" :class="[activeEffect.kind, 'tier-' + activeEffect.tier]"
            :title="activeEffect.subtitle" :style="{ '--duration': activeEffect.durationMs + 'ms' }"
          >{{ activeEffect.title }}</strong>
        </div>
        <div class="board-cards">
          <template v-for="(_, i) in 5" :key="i">
            <CardView
              v-if="state.board[i]"
              :key="cardKey(state.board[i])"
              :card="state.board[i]"
              :class="{ 'board-flip': flippedBoard[i] !== undefined, 'river-flip': i === 4 && flippedBoard[i] !== undefined }"
              :style="flippedBoard[i] !== undefined ? { '--flip-i': flippedBoard[i] } : undefined"
            />
            <i v-else aria-hidden="true" />
          </template>
        </div>
        <div v-if="state.pots.length > 1" class="pot-list">
          <span v-for="(amount, i) in state.pots" :key="i">
            <i class="pot-stack poker-chip" :data-chip-pot="i" :style="{ '--count': chipCount(amount, state.big) }" aria-hidden="true" />
            <template v-if="i">边<i>池</i>{{ i }}</template><template v-else>主池</template> {{ amount }}
          </span>
        </div>
      </section>

      <article
        v-for="p in seats" :key="p.seat" :class="['holdem-seat', 'position-' + p.slot, {
          own: p.own, active: p.active, folded: p.folded, out: p.out, winner: p.win, committed: p.allIn,
          'pulse-bet': seatPulse[p.seat] === 'bet',
          'pulse-allin': seatPulse[p.seat] === 'allin',
          'pulse-out': seatPulse[p.seat] === 'out',
        }]" :aria-label="p.member.nickname + (p.own ? '（我）' : '')" :aria-current="p.active"
        :data-chat-stop="p.own ? '' : undefined"
        :data-chip-seat="p.seat"
      >
        <component v-if="p.cards.length" :is="readonly || p.own ? 'div' : 'button'" :data-avatar="readonly || p.own ? undefined : p.seat" :data-no-tap-sfx="readonly ? undefined : ''"
          :key="readonly ? 'ro-' + p.seat : dealKey + '-' + p.cards.length" class="hole-pair" :aria-label="p.own ? '我的底牌' : p.member.nickname + (readonly ? '的底牌' : '的底牌，点击互动')">
          <CardView v-for="(card, ci) in p.cards" :key="cardKey(card)" :card="card" :class="{ compact: !p.own }" :style="{ '--ci': ci }" />
        </component>
        <PlayerAvatar v-else :seat="p.seat" :viewer="seat" :name="p.member.nickname" :readonly="readonly" />
        <div class="seat-lines">
          <div class="seat-name">
            <PlayerAvatar v-if="p.own && p.cards.length" :seat="p.seat" :viewer="seat" :name="p.member.nickname" :readonly="readonly" class="own-mini" />
            <span v-if="p.member.isBot" class="bot-tag" aria-label="机器人"><Bot :size="12" aria-hidden="true" />AI</span>
            <span class="truncate" :title="p.member.nickname">{{ p.member.nickname }}</span>
            <WifiOff v-if="!p.member.connected" aria-label="离线" :size="13" />
            <Countdown v-if="!readonly && p.active" :deadline="state.deadline" />
          </div>
          <div class="stack">
            <span v-if="p.marker" class="marker" :class="{ dealer: p.seat === state.button, inline: p.cards.length }">{{ p.marker }}</span>
            <i v-if="!p.marker || !p.cards.length" aria-hidden="true" />
            {{ p.chips }}<small v-if="p.own">我</small>
          </div>
          <span class="seat-status">{{ p.status }}</span>
        </div>
      </article>
      <TableEffects v-if="!readonly" :effect="activeEffect" ambient />
    </section>

    <div v-if="!readonly || state.result" class="holdem-dock" data-chat-stop>
      <section v-if="state.result" class="hand-result" role="status">
        <header>
          <Trophy :size="17" />
          <strong>{{ state.result.showdown ? '摊牌结果' : '其余玩家弃牌' }}</strong>
          <span v-if="mine?.rank && mine.rank > 1">已淘汰 · 第 {{ mine.rank }} 名</span>
          <button
            v-else-if="!readonly && seat < 0" type="button" class="spectator-avatar compact" data-spectator data-self-avatar data-no-tap-sfx
            aria-label="观战发送全屏表情" title="点击发送全屏表情"
          >
            <i class="portrait cat-spectator" aria-hidden="true" /><span>表情</span>
          </button>
          <span v-if="!readonly">{{ last ? '比赛结算' : '下一手' }} <Countdown :deadline="state.deadline" /></span>
        </header>
        <div class="award-list">
          <div v-for="(award, i) in state.result.awards" :key="i" class="award">
            <b>{{ potLabel(i) }} {{ award.amount }}</b>
            <span v-if="award.hand">{{ award.hand }}</span>
            <strong v-for="winner in award.winners" :key="winner.seat">
              <span class="truncate" :title="name(winner.seat)">{{ name(winner.seat) }}</span> +{{ winner.amount }}
            </strong>
          </div>
          <div v-if="state.result.refund" class="refund">
            退回 <span class="truncate" :title="name(state.result.refund.seat)">{{ name(state.result.refund.seat) }}</span>
            未被跟注的 {{ state.result.refund.amount }}
          </div>
        </div>
      </section>
      <div v-else-if="!readonly && seat < 0" class="spectator-bar watch-status" data-spectator>
        <button
          type="button" class="spectator-avatar" data-self-avatar data-no-tap-sfx
          aria-label="观战发送全屏表情" title="点击发送全屏表情"
        >
          <i class="portrait cat-spectator" aria-hidden="true" /><span>表情</span>
        </button>
        <span>观战中 · {{ name(state.actor!) }} 正在行动</span>
      </div>
      <HoldemControls
        v-else-if="!readonly" :seat="seat" :state="state" :pot="pot" :busy="busy"
        @act="(event, data) => emit('act', event, data)" @notify="emit('notify', $event)"
      />
    </div>
  </main>
</template>

<style src="../holdem.css"></style>
