<script setup lang="ts">
import { computed } from 'vue';
import { History, Trophy } from '@lucide/vue';
import { signed } from '../cards';
import type { GameOver, RematchState, RoomState } from '../types';
import Countdown from './Countdown.vue';

const props = defineProps<{
  room: RoomState;
  seat: number;
  result: GameOver;
  rematch: RematchState | null;
  busy: boolean;
}>();
defineEmits<{ vote: [value: boolean]; leave: []; records: [] }>();
const voted = computed(() => props.rematch?.votes.includes(props.seat));
const rows = computed(() => props.result.rankings.map(seat => {
  const total = props.result.totals?.find(item => item.seat === seat);
  const player = props.room.players.find(item => item.seat === seat);
  return {
    seat, name: total?.nickname ?? player?.nickname ?? '已离开',
    score: total?.score ?? player?.score,
    change: props.result.scoreChanges?.[seat] ?? (seat === props.seat ? props.result.yourScoreChange : undefined),
  };
}));
</script>

<template>
  <main class="results">
    <section class="paper">
      <Trophy class="cup" :size="38" />
      <h1>{{ result.rankings[0] === seat ? '拿下头游' : '本局结算' }}</h1>
      <p>{{ room.mode === 'dahua' ? '打花' : '打朋友' }} · 房间 {{ room.roomId }}
        <span v-if="room.testing || room.players.some(p => p.isBot)"> · 不计入总分</span>
      </p>
      <ol class="standings">
        <li v-for="(row, i) in rows" :key="row.seat" :class="{ self: row.seat === seat }">
          <b>{{ i + 1 }}</b><i class="portrait" :class="'cat-' + row.seat" />
          <strong class="truncate">{{ row.name }}</strong><small v-if="row.seat === seat">我</small>
          <small>总分 {{ row.score }}</small>
          <span v-if="row.change !== undefined">{{ signed(row.change) }}</span>
        </li>
      </ol>
      <button class="primary" :disabled="busy || room.players.length !== 4" @click="$emit('vote', !voted)">
        {{ room.players.length !== 4 ? '有玩家已离开' : voted ? '取消投票' : '再来一局' }}
        <small v-if="rematch?.count">{{ rematch.count }}/4</small>
        <Countdown v-if="rematch?.expiresAt" :deadline="rematch.expiresAt" />
      </button>
      <footer>
        <button @click="$emit('leave')">返回大厅</button>
        <button @click="$emit('records')"><History :size="16" />对局记录</button>
      </footer>
    </section>
  </main>
</template>
