<script setup lang="ts">
import { nextTick, onUnmounted, ref, watch } from 'vue';
import { X } from '@lucide/vue';
import type { Interaction, InteractionKind } from '../../../server/room';
import { audioEngine } from '../audio';
import { usePreferences } from '../preferences';
import type { LiveGameEvent, RoomState } from '../types';

const props = defineProps<{
  room: RoomState;
  subscribeLive: (listener: (event: LiveGameEvent) => void) => () => void;
}>();
const emit = defineEmits<{ toss: [seat: number, kind: InteractionKind] }>();
const { animationsActive } = usePreferences();
const labels = { water: '泼水', tomato: '扔番茄', egg: '扔鸡蛋' };
const menu = ref<HTMLDivElement>();
const target = ref<number | null>(null);
const effects = ref<(Interaction & {
  id: number; hit: boolean; style: Record<string, string>; timer: number; hitTimer: number;
})[]>([]);
const droplets = Array.from({ length: 20 }, (_, i) => {
  const angle = Math.PI * 2 * i / 20;
  const radius = 50 + (i * 37 % 64);
  return {
    '--x': Math.cos(angle) * radius + 'px', '--y': Math.sin(angle) * radius + 'px',
    '--spin': i * 47 + 'deg', '--size': 5 + i * 7 % 13 + 'px',
  };
});

async function pick(button: HTMLElement) {
  audioEngine.unlockFromGesture();
  const seat = Number(button.dataset.avatar);
  if (seat === target.value) return close();
  target.value = seat;
  await nextTick();
  if (!menu.value) return;
  const box = button.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = menu.value;
  const x = Math.max(8, Math.min(innerWidth - width - 8, box.left + (box.width - width) / 2));
  const y = box.top >= height + 16 ? box.top - height - 8 : box.bottom + 8;
  menu.value.style.left = x + 'px';
  menu.value.style.top = Math.max(8, Math.min(innerHeight - height - 8, y)) + 'px';
}
defineExpose({ pick, close });
function close() { target.value = null; }
function outside(event: PointerEvent) {
  if (!(event.target as Element | null)?.closest?.('.prop-menu, [data-avatar]:not([data-self-avatar])')) close();
}
function escape(event: KeyboardEvent) { if (event.key === 'Escape') close(); }
function toss(kind: InteractionKind) {
  audioEngine.unlockFromGesture();
  if (target.value !== null) emit('toss', target.value, kind);
  close();
}
function point(seat: number) {
  const selector = seat < 0 ? '[data-spectator]' : '[data-avatar="' + seat + '"]';
  const box = document.querySelector(selector)?.getBoundingClientRect();
  return box?.width ? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    : { x: innerWidth / 2, y: innerHeight - 40 };
}
const unsubscribe = props.subscribeLive(event => {
  if (event.kind !== 'interaction' || document.hidden) return;
  const item = event.interaction;
  const start = point(item.from);
  const end = point(item.target);
  const style = {
    left: end.x + 'px', top: end.y + 'px', '--dx': start.x - end.x + 'px', '--dy': start.y - end.y + 'px',
    '--arc': -Math.min((end.y + start.y) * 0.32, 130, innerHeight * 0.2) + 'px',
  };
  const fx = { ...item, id: event.seq, hit: false, style, timer: 0, hitTimer: 0 };
  fx.timer = window.setTimeout(() => {
    window.clearTimeout(fx.hitTimer);
    effects.value = effects.value.filter(entry => entry.id !== event.seq);
  }, 1780);
  if (!animationsActive.value) {
    fx.hitTimer = window.setTimeout(() => impact(fx), 520);
  }
  effects.value.push(fx);
  audioEngine.play('throw');
});
function impact(fx: typeof effects.value[number]) {
  if (fx.hit) return;
  fx.hit = true;
  window.clearTimeout(fx.hitTimer);
  audioEngine.play(fx.kind);
}
function clearEffects() {
  for (const fx of effects.value) {
    window.clearTimeout(fx.timer);
    window.clearTimeout(fx.hitTimer);
  }
  effects.value = [];
}
watch(animationsActive, clearEffects);
watch(() => props.room.phase, close);
window.addEventListener('resize', close);
document.addEventListener('pointerdown', outside);
document.addEventListener('keydown', escape);
onUnmounted(() => {
  unsubscribe();
  clearEffects();
  window.removeEventListener('resize', close);
  document.removeEventListener('pointerdown', outside);
  document.removeEventListener('keydown', escape);
});
</script>

<template>
  <div v-if="target !== null" ref="menu" class="prop-menu" role="group" aria-label="头像互动">
    <div>送给 <strong class="truncate">{{ room.players.find(p => p.seat === target)?.nickname }}</strong>
      <button aria-label="关闭互动" data-no-tap-sfx @click="close"><X :size="16" /></button>
    </div>
    <button v-for="(label, kind) in labels" :key="kind" data-no-tap-sfx @click="toss(kind)">
      <i class="prop" :class="kind" aria-hidden="true" />{{ label }}
    </button>
  </div>
  <div v-if="effects.length" class="toss-layer">
    <div class="captions" aria-live="polite">
      <div v-for="fx in effects" :key="fx.id" class="caption">
        <small v-if="fx.spectator">观战</small>
        <bdi class="truncate">{{ fx.nickname }}</bdi>
        <span>{{ labels[fx.kind] }} →</span>
        <bdi class="truncate">{{ fx.targetName }}</bdi>
      </div>
    </div>
    <template v-if="animationsActive">
      <div v-for="fx in effects" :key="fx.id" class="effect" :class="fx.kind" :style="fx.style" aria-hidden="true">
        <i v-if="!fx.hit" class="prop flying" :class="fx.kind" @animationend.self="impact(fx)" />
        <div v-else class="impact">
          <i class="splat" />
          <i v-for="(drop, i) in droplets" :key="i" class="drop" :style="drop" />
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.prop-menu {
  position: fixed;
  z-index: 90;
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
  width: 228px;
  padding: 5px 9px 10px;
  background: #fff5d9;
  color: var(--ink);
  box-shadow: 0 6px 22px #001610aa, inset 0 0 0 2px #ffe9ad;
  border: 1px solid #c69549;
  border-radius: 16px;
  font-size: 13px;
}
.prop-menu > div { grid-column: 1 / -1; display: flex; gap: 5px; align-items: center; padding-left: 5px; }
.prop-menu div button { width: 32px; height: 30px; margin-left: auto; }
.prop-menu > button {
  flex-direction: column;
  background: #eccb853b;
  padding: 8px 0 5px;
  border-radius: 11px;
  gap: 4px;
  font-weight: 650;
}
.prop-menu > button:hover { background: #eed3a1; }
.prop { font-size: 32px; width: 1em; height: 1em; display: grid; place-items: center; filter: drop-shadow(0 3px 2px #4a270f44); }
.prop::before, .prop::after { content: ''; grid-area: 1/1; }
.water.prop::before {
  width: .79em; height: .79em; transform: rotate(45deg);
  border-radius: 15% 60% 60% 60%;
  background: radial-gradient(ellipse at 28% 57%, #fff 3%, transparent 17%), radial-gradient(at 40% 35%, #95f9ff, #14a9ed 54%, #095eaf 75%, #b9f7ff 92%);
  box-shadow: inset 0 0 0 1px #baf3ff;
}
.tomato.prop::before {
  width: 1em; height: .85em; margin-top: .1em;
  border-radius: 45% 46% 50% 54%;
  background: radial-gradient(ellipse at 25% 30%, #ffd9a6, transparent 13%), radial-gradient(at 35% 32%, #ff9160, #ee3523 52%, #b31211 72%, #850e07);
}
.tomato.prop::after {
  width: .7em; height: .48em; margin-top: -.65em; background: linear-gradient(140deg,#91cd3c,#145d25 90%);
  clip-path: polygon(46% 44%, 43% 7%, 59% 4%, 56% 44%, 94% 22%, 74% 53%, 100% 76%, 60% 68%, 42% 100%, 35% 64%, 0 82%, 23% 47%, 5% 17%);
}
.egg.prop::before {
  width: .78em; height: 1em; border-radius: 55% 55% 50% 50% / 68% 68% 39% 39%;
  background: radial-gradient(at 37% 34%, white 8%, #ffe8b7 53%, #c77833 82%);
  border: 1px solid #b67135; transform: rotate(18deg);
}
.toss-layer, .toss-layer * { pointer-events: none; user-select: none; }
.toss-layer { z-index: 72; position: fixed; inset: 0; overflow: hidden; }
.captions { position: absolute; inset: max(12%, var(--top)) 8px auto; display: grid; justify-items: center; gap: 4px; }
.caption {
  display: flex; gap: 7px; align-items: center; max-width: 100%; padding: 6px 13px;
  background: #052822ed; border: 1px solid #dcb775; border-radius: 30px;
  font-size: clamp(12px, 2.2vw, 16px); text-shadow: 0 1px #00190f;
}
.caption small, .caption span { color: var(--gold); font-weight: 700; white-space: nowrap; }
.effect { position: absolute; --juice: #ff4124; --light: #ffac75; }
.effect.water { --juice: #32c6ff; --light: #b8fcff; }
.effect.egg { --juice: #ffce39; --light: #fffbe9; }
.flying { position: absolute; font-size: clamp(46px, 7vw, 78px); left: -.5em; top: -.5em; animation: flight .52s linear both; }
@keyframes flight {
  0% { transform: translate(var(--dx), var(--dy)) scale(.5) rotate(-55deg); }
  25% { transform: translate(calc(.75 * var(--dx)), calc(.75 * (var(--dy) + var(--arc)))) scale(1) rotate(42deg); }
  50% { transform: translate(calc(.5 * var(--dx)), calc(.5 * var(--dy) + var(--arc))) scale(1.24) rotate(150deg); }
  75% { transform: translate(calc(.25 * var(--dx)), calc(.25 * var(--dy) + .75 * var(--arc))) scale(1.06) rotate(256deg); }
  100% { transform: translate(0, 0) scale(.85) rotate(358deg); }
}
.splat, .drop { position: absolute; background: var(--juice); }
.splat {
  width: 76px; height: 68px; top: -34px; left: -38px;
  border-radius: 71% 39% 66% 42% / 35% 78% 55% 76%;
  box-shadow: -22px 3px 0 -10px var(--juice), 18px 5px 0 -10px var(--juice), 1px 16px 0 -9px var(--juice), inset 6px 5px 4px #fffa;
  animation: splash 1.08s ease-out both;
}
.water .splat { background: radial-gradient(ellipse at center, #25b5ee77, #4ee3ffdc 55%, #cbffff); }
.egg .splat { background: radial-gradient(circle at 47% 45%, #ffe983 6%, #fcaf14 30%, #e98605 36%, #fff5d6 38%, white 70%); --juice: #fff8df; }
.drop {
  width: var(--size); height: calc(1.45 * var(--size)); border-radius: 70% 20% 70% 50%;
  box-shadow: inset 2px 3px 2px var(--light), 0 2px 4px #11251245;
  animation: spray .88s ease-out both;
}
.egg .drop:nth-child(odd) { clip-path: polygon(0 0, 100% 33%, 47% 50%, 90% 100%, 13% 85%); background: #fff7da; }
.tomato .drop:nth-child(3n) { background: #ffd479; width: 5px; height: 9px; }
@keyframes splash {
  0% { transform: scale(.2); }
  18% { transform: scale(1.43, 1.16) rotate(20deg); }
  38% { transform: scale(1) rotate(-8deg); }
  70% { opacity: .95; }
  100% { transform: translateY(22px) scale(.93, 1.25); opacity: 0; }
}
@keyframes spray {
  0% { transform: scale(.1); }
  48% { transform: translate(var(--x), var(--y)) rotate(var(--spin)); opacity: 1; }
  100% { transform: translate(calc(1.35 * var(--x)), calc(var(--y) + 70px)) rotate(calc(2 * var(--spin))) scale(.4); opacity: 0; }
}
</style>
