<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { BookOpen, LogOut, RotateCcw, Timer } from '@lucide/vue';
import { cardKey, cardName, playNames } from '../cards';
import type { Card, GameState, Panel, RoomState } from '../types';
import CardView from './CardView.vue';
import PlayerSeat from './PlayerSeat.vue';
import CallPanel from './CallPanel.vue';
import Countdown from './Countdown.vue';

const props = defineProps<{ room: RoomState; game: GameState; seat: number; busy: boolean }>();
const emit = defineEmits<{
  act: [event: string, data?: object];
  panel: [name: Panel];
  notify: [message: string];
}>();

const selected = ref<Card[]>([]);
const mine = computed(() => props.game.turn?.seat === props.seat);
const canPass = computed(() => mine.value && props.game.turn?.table);
const players = computed(() => props.room.players.map(player => ({
  player, side: ['bottom', 'right', 'top', 'left'][(player.seat - props.seat + 4) % 4],
  count: props.game.turn?.cardCounts[player.seat] ?? 13,
  rank: props.game.rankings.indexOf(player.seat) + 1,
  action: props.game.turn?.tableActions[player.seat],
})));
const name = (seat: number) => props.room.players.find(p => p.seat === seat)?.nickname;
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
watch(() => props.game.hand, () => { selected.value = []; });
watch(() => props.game.canRespond, can => { if (can === false) selected.value = []; });

function toggleCard(card: Card) {
  const index = selected.value.indexOf(card);
  if (index >= 0) selected.value.splice(index, 1);
  else if (selected.value.length === 5) emit('notify', '一次最多出 5 张牌');
  else selected.value.push(card);
}
</script>

<template>
  <main class="game-screen">
    <header class="game-header">
      <button aria-label="离开牌局" @click="emit('panel', 'leave')"><LogOut :size="20" /></button>
      <strong>{{ room.mode === 'dahua' ? '打花' : '打朋友' }}</strong>
      <span class="room-code">{{ room.testing ? '测试' : '房间' }} {{ room.roomId }}</span>
      <div v-if="game.call" class="called-card">
        <span class="truncate">{{ name(game.call.callerSeat) }}</span>叫
        <CardView :card="game.call" />
      </div>
      <button class="rules-button" aria-label="玩法说明" @click="emit('panel', 'rules')"><BookOpen :size="20" /></button>
    </header>
    <div class="table-container" :class="{ calling: game.calling }">
      <section class="arena" aria-label="牌桌">
        <div class="felt" aria-hidden="true"></div>
        <template v-for="{ player, side, count, rank, action } in players" :key="player.seat">
          <PlayerSeat
            :class="side" :player="player" :count="count" :rank="rank" :own-seat="seat"
            :team="game.team" :current="game.turn?.seat === player.seat"
          />
          <div
            role="group" class="trick" :class="[side, { latest: game.turn?.table?.seat === player.seat }]"
            :aria-label="player.nickname + '的出牌'"
          >
            <div v-if="action?.kind === 'play'" :key="cardKey(action.cards[0])" class="played">
              <CardView v-for="card in action.cards" :key="cardKey(card)" :card="card" />
              <small v-if="action.type">{{ playNames[action.type] }}</small>
            </div>
            <span v-else-if="action" class="passed">不出</span>
          </div>
        </template>
        <div v-if="game.call && game.turn?.mustIncludeDiamondFour" class="announcement" role="status">
          <CardView :card="game.call" />
          <span class="truncate">{{ name(game.call.callerSeat) }} 叫了 {{ cardName(game.call) }}</span>
        </div>
        <div v-else class="crest" aria-hidden="true">
          <img src="/mark.svg" alt="" /><span>{{ room.mode === 'dahua' ? '打花' : '打朋友' }}</span>
        </div>
      </section>
      <section class="controls" :class="{ active: mine }">
        <div class="turn-note" role="status">
          <Timer v-if="mine" :size="17" />
          <span class="truncate">{{ status }}</span>
          <Countdown v-if="game.deadline && mine" :deadline="game.deadline" />
        </div>
        <div v-if="mine && game.canRespond !== null" class="action-row">
          <button v-if="canPass" class="pass" :disabled="busy" @click="emit('act', 'game:pass')">
            {{ game.canRespond ? '不出' : '要不起' }}
          </button>
          <button
            v-if="game.canRespond" class="primary play" :disabled="busy || !selected.length"
            @click="emit('act', 'game:play', { cards: selected })"
          >出牌</button>
        </div>
        <button v-if="selected.length" class="clear" aria-label="取消选牌" @click="selected = []">
          <RotateCcw :size="16" /><span>重选</span>
        </button>
      </section>
      <CallPanel
        v-if="game.calling" :hand="game.hand" :deadline="game.deadline" :busy="busy"
        @call="emit('act', 'game:call', $event)"
      />
    </div>
    <section class="hand-zone" aria-label="我的手牌">
      <div v-if="game.hand.length" class="hand">
        <button
          v-for="(card, i) in game.hand" :key="cardKey(card)" class="hand-card"
          :aria-label="cardName(card)" :aria-pressed="selected.includes(card)" :style="{ '--i': i }"
          :data-card-key="card.r + ':' + card.s"
          :disabled="game.calling || busy || (mine && game.canRespond === false)"
          @click="toggleCard(card)"
        >
          <CardView :card="card" />
        </button>
      </div>
      <p v-else>你已出完 · 第 {{ game.rankings.indexOf(seat) + 1 }} 名</p>
    </section>
  </main>
</template>
<style src="../table.css"></style>
