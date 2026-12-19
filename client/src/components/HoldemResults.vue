<script setup lang="ts">
import { computed } from 'vue';
import { Bot, History, PlayCircle, Settings, Trophy } from '@lucide/vue';
import type { TournamentResult } from '../../../server/holdem';
import { usePreferences } from '../preferences';
import type { Panel, ReplayStatusPayload, RoomState } from '../types';
import { signed } from '../cards';
import RoomChat from './RoomChat.vue';
import ReportButton from './ReportButton.vue';
import { tournamentReport } from '../report';

const props = defineProps<{
  room: RoomState;
  seat: number;
  result: TournamentResult;
  finishedAt: number;
  busy: boolean;
  readonly?: boolean;
  replayStatus?: ReplayStatusPayload | null;
  replayWaiting?: boolean;
}>();
defineEmits<{ again: []; sit: []; leave: []; records: []; panel: [name: Panel]; replay: [replayId: string] }>();
const { animationsActive } = usePreferences();
const report = computed(() => props.readonly ? null : tournamentReport(props.room, props.result, props.finishedAt));
const isChampion = computed(() => props.result.some(row => row.seat === props.seat && row.rank === 1));
const won = computed(() => (props.result.find(row => row.seat === props.seat)?.scoreChange ?? 0) > 0);
const practice = computed(() => props.room.testing || props.result.filter(p => !p.isBot).length < 2);
function badge(p: TournamentResult[number]): string {
  const tied = props.result.filter(row => row.rank === p.rank).length > 1;
  const parts: string[] = [];
  if (p.isBot) parts.push('机器人');
  if (p.rank === 1) parts.push('冠军');
  else if (tied) parts.push('并列');
  if (!p.isBot && p.humanRank) parts.push(`真人第 ${p.humanRank}`);
  return parts.join(' · ');
}
const petals = Array.from({ length: 14 }, (_, i) => ({
  id: i,
  left: `${6 + i * 6.7}%`,
  delay: `${(i % 5) * 85}ms`,
  drift: `${(i % 2 === 0 ? 1 : -1) * (10 + (i % 3) * 8)}px`,
  kind: i % 3 === 0 ? 'petal' : 'spark',
}));
</script>

<template>
  <main class="tournament-results" :class="{ readonly }">
    <section class="paper" :class="{ champion: isChampion, won }">
      <div v-if="!readonly && (isChampion || won) && animationsActive" class="celebrate-layer" aria-hidden="true">
        <span
          v-for="p in petals" :key="p.id" class="cel-piece" :class="'cel-' + p.kind"
          :style="{ left: p.left, '--delay': p.delay, '--drift': p.drift }"
        />
      </div>
      <header>
        <h1><Trophy :size="28" class="cup" />{{ isChampion ? '勇夺冠军' : '锦标赛结算' }}</h1>
        <ReportButton v-if="!readonly && report" :report="report" />
        <RoomChat v-if="!readonly" :seat="seat" />
        <button v-if="!readonly" class="icon-btn" aria-label="设置" @click="$emit('panel', 'settings')">
          <Settings :size="18" />
        </button>
      </header>
      <p>德州扑克 · {{ result.length }} 人 · 房间 {{ room.roomId }}{{ practice ? ' · 不计入总分' : '' }}</p>
      <ol class="standings">
        <li v-for="(p, i) in result" :key="p.seat" :class="{ self: p.seat === seat, middle: !readonly && i === Math.ceil(result.length / 2) }">
          <b>{{ p.rank }}</b>
          <i class="portrait" :class="'cat-' + p.seat" />
          <strong class="truncate">{{ p.nickname }}{{ p.seat === seat ? '（我）' : '' }}</strong>
          <small v-if="badge(p)"><Bot v-if="p.isBot" :size="14" aria-hidden="true" />{{ badge(p) }}</small>
          <span :class="{ red: p.scoreChange > 0 }">{{ p.isBot ? '—' : signed(p.scoreChange) }}</span>
        </li>
      </ol>
      <div v-if="!readonly && seat >= 0" class="replay-entry" data-chat-stop>
        <button
          v-if="replayStatus?.replayId"
          type="button"
          class="replay-btn"
          @click="$emit('replay', replayStatus.replayId)"
        >
          <PlayCircle :size="16" />回放本局
        </button>
        <button v-else-if="replayWaiting" type="button" class="replay-btn pending" disabled>
          回放准备中…
        </button>
        <span v-else class="replay-none">无回放</span>
      </div>
      <footer v-if="!readonly" data-chat-stop>
        <button :disabled="busy" @click="$emit('leave')">返回大厅</button>
        <button v-if="seat < 0 && room.players.length < 6" class="primary" :disabled="busy" @click="$emit('sit')">入座参加下一局</button>
        <button v-else class="primary" :disabled="busy" @click="$emit('again')">{{ seat < 0 ? '继续观战' : '再来一局' }}</button>
        <button @click="$emit('records')"><History :size="16" />我的战绩</button>
      </footer>
      <p v-if="!readonly">{{ seat < 0 ? '正在观战，可在下局开始前入座' : '再来一局将回到原房间，由房主重新开赛' }}</p>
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
.paper {
  width: min(100%, 590px);
  min-width: 0;
  padding: clamp(20px, 5vw, 38px);
  text-align: center;
  overflow: hidden;
  animation: settle-in .3s cubic-bezier(.2, .85, .3, 1) backwards;
}
@keyframes settle-in { from { opacity: 0; transform: translateY(12px) scale(.97); } }
.celebrate-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  border-radius: inherit;
}
.cel-piece {
  position: absolute;
  top: -10px;
  width: 9px;
  height: 9px;
  opacity: 0;
  animation: cel-fall .98s cubic-bezier(.2, .6, .35, 1) var(--delay, 0ms) forwards;
}
.cel-spark {
  border-radius: 50%;
  background: radial-gradient(circle, #fff6c9, #e5a93c 70%, transparent);
  box-shadow: 0 0 7px #f3c45d;
}
.cel-petal {
  width: 11px;
  height: 11px;
  border-radius: 75% 15% 75% 15%;
  background: linear-gradient(135deg, #e75a3c, #b62a1a);
}
@keyframes cel-fall {
  0% { transform: translate3d(0, 0, 0) rotate(0deg) scale(.5); opacity: 0; }
  18% { opacity: .95; }
  75% { opacity: .75; }
  100% { transform: translate3d(var(--drift, 12px), 120px, 0) rotate(145deg) scale(.6); opacity: 0; }
}
.champion .cup {
  color: #cf7215;
  filter: drop-shadow(0 0 8px #f4c65b88);
  animation: cup-pop .62s cubic-bezier(.18, .92, .3, 1.2) backwards;
}
@keyframes cup-pop {
  0% { transform: scale(.5) rotate(-18deg); opacity: 0; }
  62% { transform: scale(1.2) rotate(6deg); opacity: 1; }
  100% { transform: scale(1) rotate(0deg); opacity: 1; }
}
.icon-btn {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  color: var(--ink);
  flex: none;
}
header, h1 { display: flex; align-items: center; gap: 8px; justify-content: center; }
h1 { font: 36px/1.2 var(--brush); }
h1 svg { color: #ad641e; }
p { font-size: 13px; color: var(--muted); margin-top: 10px; }
.standings { margin-block: 12px; }
.standings .middle { margin-top: 35px; }
.standings li:first-child small { font-weight: 750; color: #995112; }
footer { display: grid; grid-template-columns: 1fr 1.3fr 1fr; gap: 6px; font-size: 15px; }
footer button { min-height: 40px; }
@media (max-width: 460px) {
  header { gap: 5px; }
  h1 { font-size: clamp(21px, 6.6vw, 28px); white-space: nowrap; gap: 4px; }
  h1 svg { width: 1em; }
  .icon-btn { width: 32px; }
  .standings li { gap: 7px; padding-inline: 4px; }
  .standings small { font-size: 12px; }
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
  .paper { padding-block: 7px; }
  footer button { min-height: 36px; }
  .standings li { min-height: 27px; padding-block: 1px; }
  .standings .portrait { width: 22px; }
}
.replay-entry {
  display: flex;
  justify-content: center;
  margin: 0 auto 8px;
}
.replay-btn {
  min-height: 36px;
  padding: 0 14px;
  border-radius: 18px;
  border: 1px solid #16604e88;
  background: #e6f2e8;
  color: #115443;
  font-size: 14px;
  font-weight: 650;
}
.replay-btn.pending {
  opacity: .72;
  background: #f3ead4;
  border-color: #c8b48c;
  color: var(--muted);
}
.replay-none {
  font-size: 13px;
  color: var(--muted);
}
.tournament-results.readonly {
  min-height: 0;
  padding: 8px clamp(8px, 1.8vw, 18px);
}
.tournament-results.readonly .paper {
  animation: none;
  padding: clamp(14px, 3vw, 28px);
}
</style>
