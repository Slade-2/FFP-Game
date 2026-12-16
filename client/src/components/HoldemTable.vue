<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { BookOpen, Coins, LogOut, Timer, Trophy, WifiOff } from '@lucide/vue';
import type { HoldemState } from '../../../server/holdem';
import type { Panel, RoomState } from '../types';
import { cardKey } from '../cards';
import CardView from './CardView.vue';
import Countdown from './Countdown.vue';
import HoldemControls from './HoldemControls.vue';
import RoomChat from './RoomChat.vue';

const props = defineProps<{ state: HoldemState; room: RoomState; seat: number; busy: boolean }>();
const emit = defineEmits<{
  act: [event: string, data: object]; panel: [name: Panel]; notify: [message: string];
}>();
const streets = { preflop: '翻牌前', flop: '翻牌', turn: '转牌', river: '河牌' };
const actions = { check: '过牌', call: '跟注', raise: '加注', allin: '全下', fold: '弃牌' };
const pot = computed(() => props.state.pots.reduce((total, amount) => total + amount, 0));
const mine = computed(() => props.state.players.find(p => p.seat === props.seat)!);
const last = computed(() => props.state.players.some(p => p.rank === 1));
const name = (seat: number) => props.room.players.find(p => p.seat === seat)?.nickname;
const tied = (rank: number) => props.state.players.filter(p => p.rank === rank).length > 1;
const potLabel = (i: number) => i ? '边池' + i : '主池';
const seats = computed(() => {
  const { players, button, smallSeat, bigSeat, actor, result } = props.state;
  const origin = players.findIndex(p => p.seat === props.seat);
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

const now = ref(Date.now());
const timer = window.setInterval(() => { now.value = Date.now(); }, 500);
onUnmounted(() => window.clearInterval(timer));
const blindClock = computed(() => {
  const seconds = Math.ceil((props.state.nextAt - now.value) / 1000);
  if (seconds <= 0) return '下手升盲';
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
});
watch(() => mine.value.rank, rank => {
  if (rank && rank > 1) emit('notify', '你已淘汰 · ' + (tied(rank) ? '并列' : '') + '第 ' + rank + ' 名');
});
</script>

<template>
  <main class="holdem-table">
    <header class="holdem-header">
      <button aria-label="离开牌局" @click="emit('panel', 'leave')"><LogOut :size="19" /></button>
      <strong>德州</strong>
      <span class="room-code">{{ room.testing ? '测试' : '房间' }} {{ room.roomId }}</span>
      <div class="blind-bar" aria-label="盲注级别">
        <b>第 {{ state.level }} 级</b>
        <span>盲注 {{ state.small }}/{{ state.big }}</span>
        <span class="blind-clock"><Timer :size="15" />{{ blindClock }}</span>
        <span>下级 {{ state.nextSmall }}/{{ state.nextSmall * 2 }}</span>
      </div>
      <span class="hand-count">第 {{ state.handNumber }} 手</span>
      <RoomChat :seat="seat" />
      <button aria-label="玩法说明" @click="emit('panel', 'rules')"><BookOpen :size="19" /></button>
    </header>

    <section class="holdem-arena" aria-label="德州牌桌">
      <div class="felt" aria-hidden="true" />
      <section class="board" aria-label="公共牌和底池">
        <div class="pot-total"><Coins :size="18" />底池 <b>{{ pot }}</b><span>{{ state.result?.showdown ? '摊牌' : streets[state.street] }}</span></div>
        <div class="board-cards">
          <template v-for="(_, i) in 5" :key="i">
            <CardView v-if="state.board[i]" :key="cardKey(state.board[i])" :card="state.board[i]" />
            <i v-else aria-hidden="true" />
          </template>
        </div>
        <div v-if="state.pots.length > 1" class="pot-list">
          <span v-for="(amount, i) in state.pots" :key="i"><template v-if="i">边<i>池</i>{{ i }}</template><template v-else>主池</template> {{ amount }}</span>
        </div>
      </section>

      <article
        v-for="p in seats" :key="p.seat" :class="['holdem-seat', 'position-' + p.slot, {
          own: p.own, active: p.active, folded: p.folded, out: p.out, winner: p.win, committed: p.allIn,
        }]" :aria-label="p.member.nickname + (p.own ? '（我）' : '')" :aria-current="p.active"
        :data-chat-stop="p.own ? '' : undefined"
      >
        <div v-if="p.cards.length" class="hole-pair" :aria-label="p.own ? '我的底牌' : p.member.nickname + '的底牌'">
          <CardView v-for="card in p.cards" :key="cardKey(card)" :card="card" :class="{ compact: !p.own }" />
        </div>
        <i v-else class="portrait" :class="'cat-' + p.seat" />
        <div class="seat-lines">
          <div class="seat-name">
            <span class="truncate" :title="p.member.nickname">{{ p.member.nickname }}</span>
            <WifiOff v-if="!p.member.connected" aria-label="离线" :size="13" />
            <Countdown v-if="p.active" :deadline="state.deadline" />
          </div>
          <div class="stack">
            <span v-if="p.marker" class="marker" :class="{ dealer: p.seat === state.button, inline: p.cards.length }">{{ p.marker }}</span>
            <i v-if="!p.marker || !p.cards.length" aria-hidden="true" />
            {{ p.chips }}<small v-if="p.own">我</small>
          </div>
          <span class="seat-status">{{ p.status }}</span>
        </div>
      </article>
    </section>

    <div class="holdem-dock" data-chat-stop>
      <section v-if="state.result" class="hand-result" role="status">
        <header>
          <Trophy :size="17" />
          <strong>{{ state.result.showdown ? '摊牌结果' : '其余玩家弃牌' }}</strong>
          <span v-if="mine.rank && mine.rank > 1">已淘汰 · 第 {{ mine.rank }} 名</span>
          <span>{{ last ? '比赛结算' : '下一手' }} <Countdown :deadline="state.deadline" /></span>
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
      <HoldemControls
        v-else :seat="seat" :state="state" :pot="pot" :busy="busy"
        @act="(event, data) => emit('act', event, data)" @notify="emit('notify', $event)"
      />
    </div>
  </main>
</template>

<style src="../holdem.css"></style>
