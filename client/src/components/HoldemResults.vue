<script setup lang="ts">
import { History, Trophy } from '@lucide/vue';
import type { TournamentResult } from '../../../server/holdem';
import type { RoomState } from '../types';
import { signed } from '../cards';
import RoomChat from './RoomChat.vue';

defineProps<{ room: RoomState; seat: number; result: TournamentResult; busy: boolean }>();
defineEmits<{ again: []; leave: []; records: [] }>();
</script>

<template>
  <main class="tournament-results">
    <section class="paper">
      <header>
        <h1><Trophy :size="28" />锦标赛结算</h1>
        <RoomChat :seat="seat" />
      </header>
      <p>德州扑克 · {{ result.length }} 人 · 房间 {{ room.roomId }}{{ room.testing ? ' · 不计入总分' : '' }}</p>
      <ol class="standings">
        <li v-for="p in result" :key="p.seat" :class="{ self: p.seat === seat }">
          <b>{{ p.rank }}</b>
          <i class="portrait" :class="'cat-' + p.seat" />
          <strong class="truncate">{{ p.nickname }}{{ p.seat === seat ? '（我）' : '' }}</strong>
          <small v-if="p.rank === 1">冠军</small>
          <small v-else-if="result.filter(row => row.rank === p.rank).length > 1">并列</small>
          <span :class="{ red: p.scoreChange > 0 }">{{ signed(p.scoreChange) }}</span>
        </li>
      </ol>
      <footer data-chat-stop>
        <button :disabled="busy" @click="$emit('leave')">返回大厅</button>
        <button class="primary" :disabled="busy" @click="$emit('again')">再来一局</button>
        <button @click="$emit('records')"><History :size="16" />对局记录</button>
      </footer>
      <p>再来一局将回到原房间，由房主重新开赛</p>
    </section>
  </main>
</template>

<style scoped>
.tournament-results {
  display: grid;
  place-items: center;
  min-height: 100dvh;
  padding: max(12px, var(--top)) max(12px, var(--right)) max(15px, var(--bottom)) max(12px, var(--left));
}
.paper { width: min(100%, 590px); min-width: 0; padding: clamp(20px, 5vw, 38px); text-align: center; }
header, h1 { display: flex; align-items: center; gap: 8px; justify-content: center; }
h1 { font: 36px/1.2 var(--brush); }
h1 svg { color: #ad641e; }
p { font-size: 13px; color: var(--muted); margin-top: 10px; }
.standings { margin-block: 18px; }
.standings li:first-child small { font-weight: 750; color: #995112; }
footer { display: grid; grid-template-columns: 1fr 1.3fr 1fr; gap: 6px; font-size: 15px; }
footer button { min-height: 40px; }
@media (max-width: 460px) {
  h1 { font-size: 28px; }
  footer { grid-template-columns: 1fr 1fr; }
  footer .primary { grid-row: 1; grid-column: 1 / -1; min-height: 44px; }
  p { font-size: 12px; }
}
@media (max-height: 650px) {
  .standings { margin-block: 9px; }
  .standings li { min-height: 42px; padding-block: 5px; }
  .standings .portrait { width: 30px; }
}
@media (max-height: 560px) and (orientation: landscape), (max-height: 540px) and (min-width: 480px) {
  .paper { padding: 12px 20px; }
  header { display: inline-flex; vertical-align: middle; }
  h1 { font-size: 22px; }
  header + p { display: inline; padding-left: 10px; }
  .standings { margin-block: 5px; }
  .standings li { min-height: 30px; padding-block: 2px; font-size: 14px; }
  .standings .portrait { width: 24px; }
  .standings span, .standings b { font-size: 16px; }
  p { margin-top: 5px; font-size: 12px; }
}
@media (max-height: 350px) and (orientation: landscape) {
  .tournament-results { padding-block: max(3px, var(--top)) max(8px, var(--bottom)); }
  .standings li { min-height: 27px; padding-block: 1px; }
  .standings .portrait { width: 22px; }
}
</style>
