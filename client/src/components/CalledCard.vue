<script setup lang="ts">
import { computed } from 'vue';
import type { GameState, ScoreTotal } from '../types';
import CardView from './CardView.vue';

const props = defineProps<{ call: NonNullable<GameState['call']>; players: ScoreTotal[] }>();
const caller = computed(() => props.players.find(p => p.seat === props.call.callerSeat)?.nickname);
</script>

<template>
  <div class="called-card">
    <bdi>{{ caller }}</bdi>叫<CardView class="compact" :card="call" />
  </div>
</template>

<style scoped>
.called-card {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  line-height: 1.2;
  white-space: nowrap;
}
bdi { font-weight: 650; white-space: normal; overflow-wrap: anywhere; }
.called-card .face { --w: 39px; height: 25px; font-size: 17px; }
.called-card :deep(.face .index) { flex-direction: row; gap: 1px; }
.called-card :deep(.face .index svg) { width: .85em; height: .85em; }
@media (max-width: 740px), (max-height: 620px) {
  .called-card { gap: 4px; }
  .called-card .face { --w: 34px; height: 22px; font-size: 15px; }
}
</style>
