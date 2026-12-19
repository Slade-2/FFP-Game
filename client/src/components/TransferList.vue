<script setup lang="ts">
import { ArrowRight, Check } from '@lucide/vue';
import type { Transfer } from '../../../server/tribute';
import { cardKey } from '../cards';
import type { Card, ScoreTotal } from '../types';
import CardView from './CardView.vue';
import PlayerAvatar from './PlayerAvatar.vue';

const props = defineProps<{
  transfers: Transfer[];
  players: ScoreTotal[];
  seat: number;
  choosing?: boolean;
  selected?: number;
  busy?: boolean;
  interactive?: boolean;
  readonly?: boolean;
}>();
defineEmits<{ choose: [card: Card] }>();

function name(seat: number) {
  if (seat === props.seat) return '我';
  return props.players.find(p => p.seat === seat)?.nickname ?? '已离开';
}
</script>

<template>
  <component
    :is="!readonly && choosing && to === null ? 'button' : 'div'"
    v-for="({ from, card, to }, i) in transfers" :key="cardKey(card)"
    class="transfer" :class="{ chosen: !readonly && selected === cardKey(card), delivered: to !== null }"
    :data-no-tap-sfx="!readonly && choosing && to === null ? '' : undefined"
    :style="{ '--i': i }" :disabled="!readonly && choosing && to === null && busy || undefined"
    :aria-pressed="!readonly && choosing && to === null ? selected === cardKey(card) : undefined"
    @click="!readonly && choosing && to === null && $emit('choose', card)"
  >
    <span class="person">
      <PlayerAvatar v-if="!readonly && interactive && (!choosing || to !== null)" :seat="from" :viewer="seat" :name="name(from)" />
      <i v-else class="portrait" :class="'cat-' + from" />
      <span class="truncate" :title="name(from)">{{ name(from) }}</span>
    </span>
    <CardView class="compact" :card="card" />
    <ArrowRight class="flow" :size="18" />
    <span v-if="to !== null" :key="to" class="person target">
      <PlayerAvatar v-if="!readonly && interactive" :seat="to" :viewer="seat" :name="name(to)" />
      <i v-else class="portrait" :class="'cat-' + to" />
      <span class="truncate" :title="name(to)">{{ name(to) }}</span>
    </span>
    <span v-else class="choice">
      <template v-if="!readonly && selected === cardKey(card)"><Check :size="16" />已选</template>
      <template v-else>{{ !readonly && choosing ? '选这张' : '待选' }}</template>
    </span>
  </component>
</template>

<style scoped>
.transfer {
  --w: min(3.8dvh, 35px);
  display: grid;
  width: 100%;
  grid-template-columns: minmax(0, 1fr) auto auto minmax(0, 1fr);
  align-items: center;
  gap: clamp(8px, 1vw, 18px);
  min-height: clamp(34px, 7.3dvh, 68px);
  padding: 2px 5%;
  border-radius: 9px;
  animation: enter-row .22s ease-out backwards;
}
.opening .transfer { animation-delay: calc(var(--i) * 105ms); }
.opening .transfer .face { animation: deal-gift .4s ease-out calc(var(--i) * 105ms) backwards; }
.opening .transfer .target { animation-delay: calc(.18s + var(--i) * 105ms); }
@keyframes deal-gift {
  from { transform: translateX(-12px) rotateY(80deg); opacity: .2; }
}
.person, .choice { display: flex; align-items: center; gap: 7px; min-width: 0; }
.person { font-size: clamp(13px, 1.2vw, 16px); font-weight: 600; }
.portrait { width: clamp(22px, 4dvh, 34px); }
.flow { color: #af8b4e; }
.delivered .flow { color: #c77a27; animation: flow-pulse .42s ease-out backwards; }
@keyframes flow-pulse {
  0% { transform: translateX(-6px) scale(.85); opacity: .4; }
  55% { transform: translateX(3px) scale(1.16); opacity: 1; }
  100% { transform: translateX(0) scale(1); }
}
.target { animation: received .3s cubic-bezier(.2,.8,.2,1.1) backwards; }
.choice { color: #776c53; font-size: 14px; }
.transfer + .transfer { border-top: 1px solid #cfbb932e; }
button.transfer {
  background: #f7e7be;
  box-shadow: inset 0 0 0 1px #c9a060;
  cursor: pointer;
}
button.transfer + .transfer, .transfer + button.transfer { margin-top: 2px; }
button.transfer .choice { color: #84421f; font-weight: 650; }
button.transfer.chosen {
  background: #c9ecd8;
  box-shadow: inset 0 0 0 2px #11725c;
}
button.chosen .choice, button.chosen .flow { color: #075543; }
button.chosen .face { transform: rotate(-5deg) scale(1.08); }
@keyframes enter-row { from { opacity: 0; transform: translateX(-10px); } }
@keyframes received { from { opacity: 0; transform: translateX(-16px); } }
@media (max-width: 720px), (max-height: 620px) {
  .transfer { gap: 8px; padding: 1px 4%; }
  .person { font-size: 13px; gap: 5px; }
  .choice { font-size: 12px; }
}
@media (max-width: 720px) and (orientation: portrait), (max-width: 540px) {
  .transfer { min-height: clamp(23px, 4.1dvh, 48px); --w: clamp(17px, 2.55dvh, 29px); }
  .portrait { width: clamp(17px, 3.3dvh, 27px); }
}
@media (max-height: 540px) and (orientation: landscape) {
  .transfer { min-height: clamp(22px, 6.9dvh, 36px); }
  .portrait { width: clamp(16px, 5.2dvh, 26px); }
  .person { font-size: 12px; }
  .transfer .flow { width: 14px; }
}
@media (max-height: 700px) and (max-width: 720px), (max-height: 540px) and (orientation: landscape) {
  button.transfer + .transfer, .transfer + button.transfer { margin-top: 1px; }
  button.chosen .face { transform: none; }
  .transfer .face { --w: 38px; height: 19px; font-size: 14px; }
  .transfer :deep(.index) { flex-direction: row; gap: 2px; }
  .transfer :deep(.index svg) { width: 13px; height: 13px; }
}
</style>
