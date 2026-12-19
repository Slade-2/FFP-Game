<script setup lang="ts">
import { computed } from 'vue';
import { ArrowLeftRight, CheckCheck, History, PlayCircle, Settings, Trophy } from '@lucide/vue';
import { cardKey, modeNames, playNames, signed, sortCards } from '../cards';
import { classifyGameOutcome } from '../experience';
import { usePreferences } from '../preferences';
import type { GameOver, GameState, Panel, RematchState, ReplayStatusPayload, RoomState } from '../types';
import CalledCard from './CalledCard.vue';
import CardView from './CardView.vue';
import Countdown from './Countdown.vue';
import RoomChat from './RoomChat.vue';
import ReportButton from './ReportButton.vue';
import { tableReport } from '../report';

const props = defineProps<{
  room: RoomState;
  seat: number;
  result: GameOver;
  call: GameState['call'];
  rematch: RematchState | null;
  busy: boolean;
  hasReview: boolean;
  readonly?: boolean;
  replayStatus?: ReplayStatusPayload | null;
  replayWaiting?: boolean;
}>();
defineEmits<{ vote: [value: boolean]; sit: []; leave: []; records: []; review: []; panel: [name: Panel]; replay: [replayId: string] }>();
const { animationsActive } = usePreferences();
const report = computed(() => props.readonly ? null : tableReport(props.room, props.result));
const outcome = computed(() => props.seat < 0 ? 'neutral' : classifyGameOutcome(props.result, props.seat));
const petals = Array.from({ length: 12 }, (_, i) => ({
  id: i,
  left: `${8 + i * 7.6}%`,
  delay: `${(i % 4) * 90}ms`,
  drift: `${(i % 2 === 0 ? 1 : -1) * (10 + (i % 3) * 8)}px`,
  kind: i % 3 === 0 ? 'petal' : 'spark',
}));
const voted = computed(() => props.rematch?.votes.includes(props.seat));
const nextRound = computed(() => {
  const plan = props.result.nextTribute;
  if (!plan) return '头包尾 · 下局免贡';
  const kind = plan.winners.length !== 2 ? '独打' : plan.giveCount === 2 ? '双贡' : '单贡';
  if (props.seat < 0) return '原桌再开 · ' + kind;
  return kind + (plan.winners.includes(props.seat)
    ? ` · 下局收贡 ${plan.returnCount} 张，再还贡 ${plan.returnCount} 张`
    : ` · 下局贡出最大的 ${plan.giveCount} 张`);
});
const rows = computed(() => props.result.rankings.map(seat => {
  const total = props.result.totals?.find(item => item.seat === seat);
  const player = props.room.players.find(item => item.seat === seat);
  const last = props.result.lastPlay?.seat === seat ? props.result.lastPlay : null;
  return {
    seat, name: total?.nickname ?? player?.nickname ?? '已离开',
    score: total?.score ?? player?.score,
    change: props.result.scoreChanges?.[seat] ?? (seat === props.seat ? props.result.yourScoreChange : undefined),
    last,
    cards: last?.cards ?? sortCards(props.result.remainingHands[seat]),
  };
}));
</script>

<template>
  <main class="results" :class="{ readonly }">
    <section class="paper" :class="'outcome-' + outcome">
      <div v-if="!readonly && outcome === 'win' && animationsActive" class="celebrate-layer" aria-hidden="true">
        <span
          v-for="p in petals" :key="p.id" class="cel-piece" :class="'cel-' + p.kind"
          :style="{ left: p.left, '--delay': p.delay, '--drift': p.drift }"
        />
      </div>
      <header>
        <div class="title">
          <h1><Trophy class="cup" />{{ seat < 0 ? '观战结算' : result.rankings[0] === seat ? '拿下头游' : '本局结算' }}</h1>
          <ReportButton v-if="!readonly && report" :report="report" />
          <RoomChat v-if="!readonly" :seat="seat" />
          <button v-if="!readonly" class="icon-btn" aria-label="设置" @click="$emit('panel', 'settings')">
            <Settings :size="18" />
          </button>
          <button v-if="hasReview" class="review-button" aria-label="换牌记录" title="换牌记录" @click="$emit('review')">
            <ArrowLeftRight :size="15" /><span>换牌记录</span>
          </button>
        </div>
        <div>
          <p>{{ modeNames[room.mode] }} · 房间 {{ room.roomId }}
            <span v-if="room.testing || room.players.some(p => p.isBot)"> · 不计入总分</span>
          </p>
          <CalledCard v-if="call" :call="call" :players="result.totals ?? room.players" />
        </div>
      </header>
      <ol class="scores">
        <li v-for="(row, i) in rows" :key="row.seat" :class="{ self: row.seat === seat }">
          <div class="identity">
            <b :class="{ unranked: i >= result.rankedCount }">{{ i < result.rankedCount ? i + 1 : '—' }}</b>
            <i class="portrait" :class="'cat-' + row.seat" />
            <strong class="truncate" :title="row.name">{{ row.name }}</strong>
            <small v-if="row.seat === seat">我</small>
          </div>
          <div
            v-if="row.cards.length" class="card-summary" :class="row.last ? 'closing' : 'remaining'"
            :aria-label="row.name + (row.last ? '的最后一手' : '的剩牌')"
          >
            <small v-if="row.last">最后一手 · {{ playNames[row.last.type] }}</small>
            <small v-else>{{ i >= result.rankedCount ? '未出完' : '剩牌' }} · {{ row.cards.length }} 张</small>
            <div class="spread">
              <CardView
                v-for="(card, j) in row.cards" :key="cardKey(card)" class="compact" :card="card"
                :style="{ '--i': j }"
              />
            </div>
          </div>
          <small v-else class="out"><CheckCheck :size="16" />已出完</small>
          <div class="points">
            <small>总分 {{ row.score }}</small>
            <span v-if="row.change !== undefined" :class="{ gain: row.change > 0 }">{{ signed(row.change) }}</span>
          </div>
        </li>
      </ol>
      <div v-if="room.mode === 'tribute'" class="next-round">{{ nextRound }}</div>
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
        <button @click="$emit('leave')">返回大厅</button>
        <button v-if="seat < 0" class="primary" :disabled="busy || room.players.length === 4" @click="$emit('sit')">
          {{ room.players.length === 4 ? '观战中 · 等待下一局' : '入座参加下一局' }}
        </button>
        <button v-else class="primary" :disabled="busy || room.players.length !== 4" @click="$emit('vote', !voted)">
          {{ room.players.length !== 4 ? '有玩家已离开' : voted ? '取消投票' : '再来一局' }}
          <small v-if="rematch?.count">{{ rematch.count }}/4</small>
          <Countdown v-if="rematch?.expiresAt" :deadline="rematch.expiresAt" />
        </button>
        <button @click="$emit('records')"><History :size="16" />我的战绩</button>
      </footer>
    </section>
  </main>
</template>

<style scoped>
.results {
  padding: max(16px, var(--top)) max(12px, var(--right)) max(20px, var(--bottom)) max(12px, var(--left));
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  place-items: center;
  min-height: 100dvh;
  text-align: center;
}
.paper {
  width: min(100%, 920px);
  padding: clamp(22px, 4vw, 38px);
  container-type: inline-size;
  overflow: hidden;
  animation: settle-in .28s cubic-bezier(.2,.8,.3,1) backwards;
}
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
  animation: cel-fall .95s cubic-bezier(.2, .6, .35, 1) var(--delay, 0ms) forwards;
}
.cel-spark {
  border-radius: 50%;
  background: radial-gradient(circle, #fff6c9, #e5a93c 70%, transparent);
  box-shadow: 0 0 6px #f3c45d;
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
  100% { transform: translate3d(var(--drift, 12px), 115px, 0) rotate(140deg) scale(.6); opacity: 0; }
}
.outcome-win .cup {
  color: #cf7215;
  animation: cup-pop .56s cubic-bezier(.18, .92, .3, 1.2) backwards;
}
@keyframes cup-pop {
  0% { transform: scale(.55) rotate(-14deg); opacity: 0; }
  65% { transform: scale(1.16) rotate(6deg); opacity: 1; }
  100% { transform: scale(1) rotate(0deg); opacity: 1; }
}
.icon-btn {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  color: var(--ink);
  flex: none;
}
@keyframes settle-in { from { opacity: 0; transform: translateY(12px) scale(.98); } }
h1, .title, .identity, .points, .out, .spread { display: flex; align-items: center; gap: 9px; }
.title { justify-content: center; flex-wrap: wrap; }
.review-button {
  color: #1c624d;
  border: 1px solid #a4bda7;
  border-radius: 18px;
  min-height: 34px;
  padding-inline: 10px;
  gap: 4px;
  font-size: 13px;
  font-weight: 650;
}
h1 { font: 44px/1.2 var(--brush); justify-content: center; }
.cup { width: .8em; height: .8em; color: #ad641e; }
p { margin-top: 6px; color: var(--muted); font-size: 14px; }
.called-card { margin-top: 5px; font-size: 14px; }
.scores { margin: 12px 0; }
/* 固定在两行之间留出弹幕位置，消息到达时不移动下方的投票按钮。 */
.scores li:nth-child(3) { margin-top: 35px; }
li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 54%) minmax(0, 16%);
  gap: 12px;
  align-items: center;
  padding: 10px 12px;
  min-height: 88px;
  border-block: 1px solid transparent;
}
li + li { border-top-color: #e5d4b5; }
li.self { border-color: #b0ccab; background: #e6f0dc; border-radius: 12px; }
li.self + li { border-top-color: transparent; }
.identity b { font: bold 22px Georgia, serif; color: #a75313; min-width: 1.1em; }
.identity .unranked { color: #86765c; font-size: 17px; }
.identity small { background: #16604e; color: white; padding: 1px 5px; border-radius: 5px; }
.identity small, .points small { white-space: nowrap; }
.points { justify-content: flex-end; }
.points span { font: 750 24px/1.1 system-ui; min-width: 2em; text-align: right; }
.points .gain { color: var(--red); }
.scores :is(.out, .card-summary small, .points small) { color: #605947; font-size: 13px; }
.card-summary { container-type: inline-size; text-align: left; }
.card-summary small { display: block; margin-bottom: 4px; }
.scores .closing small { color: #925014; font-weight: 650; }
.spread { --w: min(34px, (100cqw - 24px) / 13); gap: 2px; }
.spread .face { animation: show-card .29s calc(var(--i) * 28ms) backwards; }
@keyframes show-card { from { transform: rotateY(80deg) translateY(6px); opacity: 0; } }
.out { gap: 5px; }
.next-round { color: #89521d; margin: -6px auto 18px; font-size: 15px; font-weight: 650; }
footer { display: grid; grid-template-columns: 1fr minmax(220px, 40%) 1fr; gap: 12px; }
footer button { min-height: 44px; font-weight: 600; font-size: 15px; }
footer .primary { min-height: 50px; font-size: 17px; }
footer .countdown { color: inherit; }
@container (max-width: 735px) {
  .points { flex-direction: column-reverse; align-items: flex-end; gap: 2px; }
  .points span { font-size: 20px; }
  .identity { gap: 6px; }
  .portrait { width: 32px; }
  li { gap: 7px; min-height: 72px; padding-inline: 6px; }
}
@container (max-width: 525px) {
  h1 { font-size: 34px; }
  p, .next-round { font-size: 12px; }
  .scores { margin: 8px 0; }
  li { grid-template-columns: minmax(0, 1fr) auto auto; min-height: 56px; padding: 8px 6px; }
  .points { grid-column: 3; grid-row: 1; }
  .card-summary { display: flex; flex-direction: column; grid-column: 1 / -1; grid-row: 2; }
  .card-summary small { font-size: 12px; }
  .card-summary.closing { flex-direction: row; align-items: center; gap: 10px; }
  .card-summary.closing small { margin: 0; }
  .spread { --w: min(34px, 3dvh, (100cqw - 24px) / 13); }
  .identity b { font-size: 17px; }
  .identity { font-size: 14px; }
  .out { gap: 2px; }
  .out svg { display: none; }
  .next-round { margin: 0 auto 12px; }
  footer { grid-template-columns: 1fr 1fr; gap: 8px; }
  footer .primary { grid-column: 1 / -1; grid-row: 1; min-height: 43px; }
  footer button { font-size: 14px; min-height: 36px; }
}
@media (max-height: 805px) and (max-width: 610px) and (orientation: portrait) {
  .results { padding-block: max(6px, var(--top)) max(12px, var(--bottom)); }
  .paper { padding: 18px; }
  h1 { font-size: 27px; }
  li { padding-block: 4px; gap: 3px; min-height: 44px; }
  .spread { --w: min(28px, (100cqw - 24px) / 13); }
  .card-summary small { margin-bottom: 2px; }
  .scores :is(.card-summary small, .points small) { font-size: 12px; }
  .points, .card-summary { line-height: 1.1; }
  .points span { font-size: 18px; }
  .identity .portrait { width: 28px; }
  footer { gap: 6px; }
}
@media (max-height: 620px) and (orientation: portrait) {
  .paper { padding-block: 14px; }
  .scores { margin-block: 5px; }
  li { padding-block: 3px; }
  .spread { --w: min(4dvh, (100cqw - 24px) / 13); }
  .next-round { margin: 0 auto 6px; }
}
@container (max-width: 395px) {
  .title { gap: 5px; }
  .title:has(.review-button) h1 { font-size: 27px; }
  .title .chat-toggle, .title .icon-btn { width: 32px; height: 32px; }
  .title .review-button { padding-inline: 7px; font-size: 12px; }
}
@container (max-width: 314px) {
  .title .review-button { width: 32px; min-height: 32px; }
  .title .review-button span { display: none; }
}
@media (max-height: 680px) and (orientation: landscape) {
  .results { padding-block: max(6px, var(--top)) max(12px, var(--bottom)); }
  .paper { padding: 13px 18px 16px; }
  header { display: flex; gap: 12px; align-items: center; justify-content: center; }
  h1 { font-size: 25px; }
  p, .next-round { font-size: 12px; margin: 0; }
  .called-card { font-size: 12px; margin-top: 2px; }
  .next-round { margin-bottom: 6px; }
  .scores { margin: 5px 0; }
  li { min-height: clamp(38px, 13dvh, 66px); padding: 2px 6px; grid-template-columns: minmax(0, 1fr) 53% 15%; gap: 5px; }
  .card-summary, .points { grid-area: auto; }
  .identity { font-size: 13px; gap: 5px; }
  .identity b, .identity .unranked { font-size: 15px; }
  .portrait { width: 26px; }
  .spread { --w: min(26px, 5.6dvh, (100cqw - 24px) / 13); }
  .card-summary small { margin-bottom: 0; line-height: 1.15; }
  .scores :is(.out, .card-summary small, .points small) { font-size: 11px; }
  .points span { font-size: 17px; }
  .points { line-height: 1.1; }
  footer { grid-template-columns: 1fr minmax(185px, 40%) 1fr; }
  footer button, footer .primary { grid-area: auto; min-height: 36px; font-size: 14px; }
}
@media (max-width: 660px) and (orientation: landscape) {
  .title { gap: 5px; flex-shrink: 0; }
  .title h1 { font-size: 22px; }
  .title .review-button { width: 32px; min-height: 32px; padding: 0; }
  .title .review-button span { display: none; }
}
@media (max-height: 355px) and (orientation: landscape) {
  .paper { padding-block: 10px; }
  .title .chat-toggle, .title .icon-btn { width: 31px; height: 31px; }
  .scores { margin-block: 2px; }
  li { min-height: 35px; }
  .scores li:nth-child(3) { margin-top: 30px; }
  .next-round { margin-bottom: 3px; }
}
.replay-entry {
  display: flex;
  justify-content: center;
  margin: 0 auto 10px;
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
.results.readonly {
  min-height: 0;
  padding: 8px clamp(8px, 1.8vw, 18px);
}
.results.readonly .paper {
  animation: none;
  padding: clamp(14px, 2.6vw, 28px);
}
.results.readonly .scores li:nth-child(3) {
  margin-top: 0;
}
.results.readonly .spread .face {
  animation: none;
}
</style>
