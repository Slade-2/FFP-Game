<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, shallowRef, watch } from 'vue';
import { X } from '@lucide/vue';
import type { EmoteEvent, EmoteKind } from '../../../server/room';
import { audioEngine } from '../audio';
import { EMOTE_LIST, getEmoteSpec, type EmoteSpec } from '../emotes';
import { usePreferences } from '../preferences';
import type { LiveGameEvent, RoomState } from '../types';

const props = defineProps<{
  room: RoomState;
  seat: number;
  cooldownUntil: number;
  subscribeLive: (listener: (event: LiveGameEvent) => void) => () => void;
}>();
const emit = defineEmits<{ send: [kind: EmoteKind] }>();

const { animationsActive } = usePreferences();
const menu = ref<HTMLDivElement>();
const open = ref(false);
const now = ref(Date.now());
let tickTimer = 0;

interface ActiveEmote extends EmoteEvent {
  id: number;
  spec: EmoteSpec;
}

const activeEmote = shallowRef<ActiveEmote | null>(null);
const staticCaption = shallowRef<ActiveEmote | null>(null);
let emoteTimer = 0;
let captionTimer = 0;

const cooldownSeconds = computed(() => Math.max(0, Math.ceil((props.cooldownUntil - now.value) / 1000)));

watch(() => props.cooldownUntil, until => {
  window.clearInterval(tickTimer);
  now.value = Date.now();
  if (until > now.value) {
    tickTimer = window.setInterval(() => {
      now.value = Date.now();
      if (now.value >= props.cooldownUntil) window.clearInterval(tickTimer);
    }, 250);
  }
});

// Deterministic full-viewport particle specs so layout is smooth & jitter-free
const fallingItems = Array.from({ length: 22 }, (_, i) => ({
  id: i,
  style: {
    '--x': `${((i * 19 + 7) % 94) + 3}vw`,
    '--drift': `${((i % 2 === 0 ? 1 : -1) * (18 + (i * 13) % 54))}px`,
    '--delay': `${(i % 9) * 110}ms`,
    '--dur': `${1650 + (i % 5) * 180}ms`,
    '--rot': `${((i % 2 === 0 ? 1 : -1) * (180 + (i * 47) % 240))}deg`,
    '--size': `${20 + (i % 4) * 6}px`,
  },
}));

const breezeItems = Array.from({ length: 20 }, (_, i) => ({
  id: i,
  style: {
    '--y': `${((i * 17 + 9) % 84) + 8}vh`,
    '--dy': `${((i % 3) - 1) * 78}px`,
    '--delay': `${(i % 8) * 95}ms`,
    '--dur': `${1450 + (i % 4) * 200}ms`,
    '--rot': `${((i * 53) % 360) - 180}deg`,
    '--size': `${14 + (i % 4) * 5}px`,
  },
}));

const hurryStreaks = Array.from({ length: 16 }, (_, i) => ({
  id: i,
  style: {
    '--ang': `${(i / 16) * 360}deg`,
    '--delay': `${(i % 2) * 280 + (i % 4) * 22}ms`,
    '--len': `${18 + (i % 3) * 8}vmax`,
  },
}));

const fireworks = [
  { id: 0, style: { left: '19%', top: '24%', '--delay': '180ms', '--scale': '0.96' } },
  { id: 1, style: { left: '81%', top: '26%', '--delay': '320ms', '--scale': '1.04' } },
  { id: 2, style: { left: '50%', top: '18%', '--delay': '480ms', '--scale': '1.16' } },
  { id: 3, style: { left: '24%', top: '68%', '--delay': '620ms', '--scale': '0.9' } },
  { id: 4, style: { left: '78%', top: '66%', '--delay': '720ms', '--scale': '0.95' } },
];

const fireworkRays = Array.from({ length: 12 }, (_, i) => ({
  id: i,
  style: { '--ang': `${i * 30}deg` },
}));

const steamPaths = [
  { id: 0, style: { left: '26%', '--delay': '120ms', '--scale': '0.88' } },
  { id: 1, style: { left: '42%', '--delay': '40ms', '--scale': '1.05' } },
  { id: 2, style: { left: '56%', '--delay': '200ms', '--scale': '1.12' } },
  { id: 3, style: { left: '70%', '--delay': '310ms', '--scale': '0.9' } },
  { id: 4, style: { left: '34%', '--delay': '380ms', '--scale': '0.82' } },
];

async function pick(button: HTMLElement) {
  audioEngine.unlockFromGesture();
  if (open.value) return close();
  open.value = true;
  now.value = Date.now();
  await nextTick();
  if (!menu.value) return;
  const box = button.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = menu.value;
  const x = Math.max(8, Math.min(innerWidth - width - 8, box.left + (box.width - width) / 2));
  const y = box.top >= height + 16 ? box.top - height - 8 : box.bottom + 8;
  menu.value.style.left = x + 'px';
  menu.value.style.top = Math.max(8, Math.min(innerHeight - height - 8, y)) + 'px';
}

function close() {
  open.value = false;
}

defineExpose({ pick, close });

function choose(kind: EmoteKind) {
  audioEngine.unlockFromGesture();
  if (cooldownSeconds.value > 0) return;
  emit('send', kind);
  close();
}

function clearVisuals() {
  window.clearTimeout(emoteTimer);
  window.clearTimeout(captionTimer);
  activeEmote.value = null;
  staticCaption.value = null;
}

const unsubscribe = props.subscribeLive(event => {
  if (event.kind !== 'emote' || document.hidden) return;
  const spec = getEmoteSpec(event.emote.kind);
  const entry: ActiveEmote = { ...event.emote, id: event.seq, spec };

  // 音效开关独立于动画与减少动态效果生效
  audioEngine.play(spec.sfx);

  if (animationsActive.value) {
    window.clearTimeout(captionTimer);
    staticCaption.value = null;
    window.clearTimeout(emoteTimer);
    activeEmote.value = entry;
    emoteTimer = window.setTimeout(() => {
      if (activeEmote.value?.id === entry.id) activeEmote.value = null;
    }, spec.durationMs + 60);
  } else {
    window.clearTimeout(emoteTimer);
    activeEmote.value = null;
    window.clearTimeout(captionTimer);
    staticCaption.value = entry;
    captionTimer = window.setTimeout(() => {
      if (staticCaption.value?.id === entry.id) staticCaption.value = null;
    }, 2400);
  }
});

function outside(event: PointerEvent) {
  if (!(event.target as Element | null)?.closest?.('.emote-menu, [data-self-avatar]')) close();
}
function escape(event: KeyboardEvent) {
  if (event.key === 'Escape') close();
}

watch(animationsActive, active => {
  if (!active) {
    window.clearTimeout(emoteTimer);
    activeEmote.value = null;
  }
});
watch(() => props.room.phase, close);

window.addEventListener('resize', close);
document.addEventListener('pointerdown', outside);
document.addEventListener('keydown', escape);

onUnmounted(() => {
  unsubscribe();
  clearVisuals();
  window.clearInterval(tickTimer);
  window.removeEventListener('resize', close);
  document.removeEventListener('pointerdown', outside);
  document.removeEventListener('keydown', escape);
});
</script>

<template>
  <div v-if="open" ref="menu" class="emote-menu" role="group" aria-label="全屏表情选择">
    <div class="emote-menu-head">
      <strong>全屏表情</strong>
      <small v-if="seat < 0" class="menu-tag">观战</small>
      <span v-if="cooldownSeconds > 0" class="cooldown-hint">冷却 {{ cooldownSeconds }}s</span>
      <button type="button" aria-label="关闭表情" data-no-tap-sfx @click="close"><X :size="16" /></button>
    </div>
    <button
      v-for="item in EMOTE_LIST"
      :key="item.kind"
      type="button"
      class="emote-option"
      :class="{ cooling: cooldownSeconds > 0 }"
      :disabled="cooldownSeconds > 0"
      data-no-tap-sfx
      @click="choose(item.kind)"
    >
      <svg class="emote-thumb" viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <template v-if="item.kind === 'tea'">
          <path d="M25 14c0-4 4-4 4-8M33 13c0-4 4-4 4-8M41 15c0-3 3-4 3-7" stroke="#1b7c65" stroke-width="2.4" stroke-linecap="round" />
          <ellipse cx="32" cy="24" rx="16" ry="5" fill="#fffdf4" stroke="#c49445" stroke-width="2" />
          <circle cx="32" cy="19.5" r="3" fill="#c73b24" stroke="#f3ca79" stroke-width="1.5" />
          <path d="M16 25c1 15 6 22 16 22s15-7 16-22H16Z" fill="#e7f4ec" stroke="#166250" stroke-width="2.2" />
          <path d="M22 33c4 3 16 3 20 0" stroke="#c49445" stroke-width="1.8" stroke-linecap="round" />
          <ellipse cx="32" cy="49" rx="20" ry="5" fill="#165e4e" stroke="#e4bc72" stroke-width="1.8" />
        </template>
        <template v-else-if="item.kind === 'fortune'">
          <path d="M14 40c2 9 8 13 18 13s16-4 18-13l-6-7H20l-6 7Z" fill="#f4bf4f" stroke="#9e5c10" stroke-width="2" />
          <ellipse cx="32" cy="34" rx="12" ry="7" fill="#ffe48f" stroke="#b97718" stroke-width="1.8" />
          <path d="M21 20h22" stroke="#c63521" stroke-width="4.5" stroke-linecap="round" />
          <circle cx="32" cy="23" r="8.5" fill="#ffd463" stroke="#9c590c" stroke-width="2" />
          <path d="M26 24.5h12" stroke="#9c590c" stroke-width="1.8" />
          <circle cx="32" cy="27.5" r="2" fill="#9c590c" />
          <path d="M13 18l3-5 3 5-3 3-3-3ZM47 16l2.5-4 2.5 4-2.5 2.5L47 16Z" fill="#e39d28" />
        </template>
        <template v-else-if="item.kind === 'hurry'">
          <rect x="10" y="45" width="44" height="8" rx="3" fill="#164b3f" stroke="#d8b062" stroke-width="1.8" />
          <g transform="rotate(-14 32 32)">
            <rect x="13" y="21" width="38" height="16" rx="4" fill="#9e2a1b" stroke="#f5cb73" stroke-width="2" />
            <path d="M20 29h24" stroke="#ffd983" stroke-width="2.2" stroke-linecap="round" />
            <circle cx="32" cy="29" r="3" fill="#ffd983" />
          </g>
          <path d="M11 20l5 4M53 16l-5 5M32 9v6" stroke="#d84c30" stroke-width="2.6" stroke-linecap="round" />
        </template>
        <template v-else-if="item.kind === 'admire'">
          <path d="M32 49L9 27A32 32 0 0 1 55 27L32 49Z" fill="#c93823" stroke="#f2c464" stroke-width="2.2" />
          <path d="M32 49L18 22M32 49L27 19M32 49L37 19M32 49L46 22" stroke="#ffe194" stroke-width="1.5" opacity=".85" />
          <circle cx="32" cy="31" r="5" fill="#ffe6a0" />
          <circle cx="32" cy="31" r="2.2" fill="#b73321" />
          <circle cx="32" cy="49" r="3.2" fill="#91561d" stroke="#f5cb73" stroke-width="1.5" />
        </template>
        <template v-else-if="item.kind === 'cheer'">
          <path d="M32 10v34" stroke="#d99d34" stroke-width="2.5" stroke-linecap="round" />
          <rect x="24" y="12" width="16" height="12" rx="2" transform="rotate(45 32 18)" fill="#c93520" stroke="#ffd87a" stroke-width="1.8" />
          <rect x="15" y="25" width="14" height="6.5" rx="2.5" transform="rotate(-20 22 28)" fill="#d84327" stroke="#ffd97f" stroke-width="1.4" />
          <rect x="35" y="25" width="14" height="6.5" rx="2.5" transform="rotate(20 42 28)" fill="#d84327" stroke="#ffd97f" stroke-width="1.4" />
          <rect x="16" y="36" width="14" height="6.5" rx="2.5" transform="rotate(-16 23 39)" fill="#d84327" stroke="#ffd97f" stroke-width="1.4" />
          <rect x="34" y="36" width="14" height="6.5" rx="2.5" transform="rotate(16 41 39)" fill="#d84327" stroke="#ffd97f" stroke-width="1.4" />
          <path d="M32 45l-4 9M32 45v10M32 45l4 9" stroke="#e49d27" stroke-width="2" stroke-linecap="round" />
          <path d="M12 14l4 2-3 3M52 14l-4 2 3 3" stroke="#e89c24" stroke-width="2.2" stroke-linecap="round" />
        </template>
        <template v-else>
          <path d="M12 48c7-6 18-7 30-5 7 1 11 4 11 6s-14 4-25 3-18-2-16-4Z" fill="#185d52" opacity=".75" />
          <g transform="rotate(-56 31 32)">
            <path d="M17 22c1 14 5 20 14 20s13-6 14-20H17Z" fill="#dfeee7" stroke="#16584b" stroke-width="2.2" />
            <ellipse cx="31" cy="22" rx="14" ry="4" fill="#13483f" stroke="#d8b062" stroke-width="1.8" />
          </g>
          <path d="M40 13c5-4 12-2 11 4-1 5-8 6-9 2-1-2 2-4 4-3" stroke="#b66a22" stroke-width="2.2" stroke-linecap="round" />
        </template>
      </svg>
      <span>{{ item.label }}</span>
    </button>
  </div>

  <div v-if="(activeEmote && animationsActive) || (staticCaption && !animationsActive)" class="emote-layer">
    <div v-if="staticCaption && !animationsActive" class="emote-static-wrap" aria-live="polite">
      <div class="emote-static-pill">
        <small v-if="staticCaption.spectator" class="spec-badge">观战</small>
        <bdi class="truncate">{{ staticCaption.nickname }}</bdi>
        <span>· {{ staticCaption.spec.caption }}</span>
      </div>
    </div>

    <div
      v-if="activeEmote && animationsActive"
      :key="activeEmote.id"
      class="emote-stage"
      :class="'emote-' + activeEmote.kind"
      :style="{ '--em-dur': activeEmote.spec.durationMs + 'ms' }"
      role="status"
      aria-live="polite"
    >
      <div class="emote-backdrop" />
      <div class="emote-corners" aria-hidden="true">
        <i class="corner tl" /><i class="corner tr" /><i class="corner bl" /><i class="corner br" />
      </div>

      <div class="emote-field" aria-hidden="true">
        <template v-if="activeEmote.kind === 'tea'">
          <svg
            v-for="s in steamPaths" :key="s.id" class="steam-ribbon" :style="s.style"
            viewBox="0 0 60 220" fill="none"
          >
            <path
              d="M30 210C10 170 50 135 28 96C12 66 46 38 30 8"
              :stroke="'url(#steamGrad-' + s.id + ')'" stroke-width="8" stroke-linecap="round"
            />
            <defs>
              <linearGradient :id="'steamGrad-' + s.id" x1="30" y1="210" x2="30" y2="8" gradientUnits="userSpaceOnUse">
                <stop stop-color="#f6e0a5" stop-opacity="0" />
                <stop offset="0.45" stop-color="#fff4cf" stop-opacity="0.6" />
                <stop offset="1" stop-color="#d2f4e4" stop-opacity="0" />
              </linearGradient>
            </defs>
          </svg>
          <span
            v-for="p in fallingItems.slice(0, 16)" :key="p.id"
            class="tea-leaf" :class="{ petal: p.id % 3 === 0 }" :style="p.style"
          />
        </template>

        <template v-else-if="activeEmote.kind === 'fortune'">
          <div class="sunburst-rays" />
          <svg class="auspicious-cloud left" viewBox="0 0 180 66" fill="none">
            <path d="M168 46H36c-13 0-24-9-24-20 0-9 7-16 18-16 6 0 12 3 15 8 5-8 15-12 25-12 15 0 27 9 30 21 5-3 10-5 16-5 12 0 22 8 24 18h28" stroke="#ffe18c" stroke-width="4" stroke-linecap="round" />
          </svg>
          <svg class="auspicious-cloud right" viewBox="0 0 180 66" fill="none">
            <path d="M168 46H36c-13 0-24-9-24-20 0-9 7-16 18-16 6 0 12 3 15 8 5-8 15-12 25-12 15 0 27 9 30 21 5-3 10-5 16-5 12 0 22 8 24 18h28" stroke="#ffe18c" stroke-width="4" stroke-linecap="round" />
          </svg>
          <span
            v-for="c in fallingItems" :key="c.id"
            class="coin-drop" :class="{ glint: c.id % 4 === 0 }" :style="c.style"
          />
        </template>

        <template v-else-if="activeEmote.kind === 'hurry'">
          <div class="hurry-ring r1" />
          <div class="hurry-ring r2" />
          <div class="hurry-ring r3" />
          <span v-for="s in hurryStreaks" :key="s.id" class="hurry-streak" :style="s.style" />
        </template>

        <template v-else-if="activeEmote.kind === 'admire'">
          <div class="silk-sweep" />
          <svg class="auspicious-cloud left" viewBox="0 0 180 66" fill="none">
            <path d="M168 46H36c-13 0-24-9-24-20 0-9 7-16 18-16 6 0 12 3 15 8 5-8 15-12 25-12 15 0 27 9 30 21 5-3 10-5 16-5 12 0 22 8 24 18h28" stroke="#ffe49b" stroke-width="3.6" stroke-linecap="round" />
          </svg>
          <svg class="auspicious-cloud right" viewBox="0 0 180 66" fill="none">
            <path d="M168 46H36c-13 0-24-9-24-20 0-9 7-16 18-16 6 0 12 3 15 8 5-8 15-12 25-12 15 0 27 9 30 21 5-3 10-5 16-5 12 0 22 8 24 18h28" stroke="#ffe49b" stroke-width="3.6" stroke-linecap="round" />
          </svg>
          <span
            v-for="b in breezeItems" :key="b.id"
            class="camellia-petal" :class="{ gold: b.id % 4 === 0 }" :style="b.style"
          />
        </template>

        <template v-else-if="activeEmote.kind === 'cheer'">
          <div v-for="fw in fireworks" :key="fw.id" class="firework-burst" :style="fw.style">
            <i v-for="r in fireworkRays" :key="r.id" class="fw-ray" :style="r.style" />
          </div>
          <span
            v-for="c in fallingItems" :key="c.id"
            class="confetti-bit" :class="c.id % 2 === 0 ? 'red' : 'gold'" :style="c.style"
          />
        </template>

        <template v-else>
          <svg class="storm-cloud left" viewBox="0 0 200 76" fill="none">
            <path d="M180 54H38c-14 0-24-9-24-20 0-10 8-17 19-17 6 0 12 3 16 7 6-9 17-15 30-15 16 0 29 10 32 23 5-3 11-4 18-4 13 0 23 8 25 18h26" fill="#06212499" stroke="#7fb3aa88" stroke-width="3" stroke-linecap="round" />
          </svg>
          <svg class="storm-cloud right" viewBox="0 0 200 76" fill="none">
            <path d="M180 54H38c-14 0-24-9-24-20 0-10 8-17 19-17 6 0 12 3 16 7 6-9 17-15 30-15 16 0 29 10 32 23 5-3 11-4 18-4 13 0 23 8 25 18h26" fill="#06212499" stroke="#7fb3aa88" stroke-width="3" stroke-linecap="round" />
          </svg>
          <div class="ink-ripple r1" />
          <div class="ink-ripple r2" />
          <span
            v-for="d in fallingItems.slice(0, 18)" :key="d.id"
            class="chill-drop" :class="{ leaf: d.id % 3 === 0 }" :style="d.style"
          />
        </template>
      </div>

      <div class="emote-center">
        <div class="emote-sender">
          <small v-if="activeEmote.spectator" class="spec-badge">观战</small>
          <i v-else class="portrait" :class="'cat-' + activeEmote.from" aria-hidden="true" />
          <bdi class="truncate">{{ activeEmote.nickname }}</bdi>
        </div>

        <svg class="emote-art" viewBox="0 0 240 210" fill="none" aria-hidden="true">
          <template v-if="activeEmote.kind === 'tea'">
            <ellipse cx="120" cy="176" rx="84" ry="18" fill="#0c463a" stroke="#f2ca77" stroke-width="4" />
            <ellipse cx="120" cy="172" rx="64" ry="11" fill="#176956" stroke="#ffe5a3" stroke-width="2" />
            <path d="M52 94c5 54 25 78 68 78s63-24 68-78H52Z" fill="url(#teaBowl)" stroke="#f0c874" stroke-width="4" />
            <path d="M74 126c16 10 76 10 92 0" stroke="#c89a45" stroke-width="3" stroke-linecap="round" />
            <path d="M98 142c8-8 18-8 22 0 4-8 14-8 22 0-7 8-16 12-22 14-6-2-15-6-22-14Z" fill="#c73b24" opacity=".88" />
            <g class="tea-steam">
              <path d="M92 78c-10-18 12-28 2-46" stroke="#fff2c8" stroke-width="5" stroke-linecap="round" opacity=".85" />
              <path d="M120 72c-10-20 14-32 4-54" stroke="#e4faef" stroke-width="6" stroke-linecap="round" opacity=".9" />
              <path d="M148 78c-8-16 12-26 2-44" stroke="#fff2c8" stroke-width="5" stroke-linecap="round" opacity=".8" />
            </g>
            <g class="tea-lid">
              <ellipse cx="120" cy="91" rx="70" ry="15" fill="#fffaf0" stroke="#d5a651" stroke-width="3.5" />
              <ellipse cx="120" cy="87" rx="46" ry="9" fill="#e6f4ec" stroke="#1e755f" stroke-width="2" />
              <circle cx="120" cy="76" r="10" fill="#c73b24" stroke="#ffe296" stroke-width="3" />
            </g>
            <defs>
              <linearGradient id="teaBowl" x1="52" y1="94" x2="188" y2="172" gradientUnits="userSpaceOnUse">
                <stop stop-color="#fffef6" />
                <stop offset="0.55" stop-color="#e3f3ea" />
                <stop offset="1" stop-color="#b4dacb" />
              </linearGradient>
            </defs>
          </template>

          <template v-else-if="activeEmote.kind === 'fortune'">
            <ellipse cx="120" cy="178" rx="86" ry="14" fill="#4f160855" />
            <g class="fortune-ingot">
              <path d="M36 128c6 34 28 50 84 50s78-16 84-50l-22-24H58l-22 24Z" fill="url(#goldBody)" stroke="#9e5509" stroke-width="4" />
              <ellipse cx="120" cy="108" rx="50" ry="28" fill="url(#goldTop)" stroke="#b36b11" stroke-width="3.5" />
              <path d="M70 132c16 14 84 14 100 0" stroke="#fff4bf" stroke-width="3.5" stroke-linecap="round" opacity=".8" />
            </g>
            <g class="fortune-bell">
              <path d="M74 60c24 14 68 14 92 0" stroke="#c8301c" stroke-width="14" stroke-linecap="round" />
              <path d="M78 60c22 12 62 12 84 0" stroke="#ffd878" stroke-width="3" stroke-linecap="round" stroke-dasharray="7 6" />
              <circle cx="120" cy="74" r="29" fill="url(#bellGold)" stroke="#9c5409" stroke-width="4" />
              <path d="M98 79h44" stroke="#8a4406" stroke-width="4.5" stroke-linecap="round" />
              <circle cx="120" cy="89" r="6.5" fill="#8a4406" />
              <ellipse cx="110" cy="62" rx="8" ry="5" fill="#fff9dc" opacity=".78" transform="rotate(-20 110 62)" />
            </g>
            <g class="fortune-stars">
              <path d="M44 58l7-14 7 14 14 7-14 7-7 14-7-14-14-7 14-7Z" fill="#fff0a6" />
              <path d="M188 46l5-10 5 10 10 5-10 5-5 10-5-10-10-5 10-5Z" fill="#ffe27a" />
            </g>
            <defs>
              <linearGradient id="goldBody" x1="36" y1="104" x2="204" y2="178" gradientUnits="userSpaceOnUse">
                <stop stop-color="#ffe78e" />
                <stop offset="0.5" stop-color="#f2b238" />
                <stop offset="1" stop-color="#be6d0e" />
              </linearGradient>
              <radialGradient id="goldTop" cx="0.4" cy="0.35" r="0.65">
                <stop stop-color="#fff8cc" />
                <stop offset="0.6" stop-color="#ffd15c" />
                <stop offset="1" stop-color="#d4891a" />
              </radialGradient>
              <radialGradient id="bellGold" cx="0.35" cy="0.3" r="0.7">
                <stop stop-color="#fff7c4" />
                <stop offset="0.55" stop-color="#ffca4b" />
                <stop offset="1" stop-color="#b8660c" />
              </radialGradient>
            </defs>
          </template>

          <template v-else-if="activeEmote.kind === 'hurry'">
            <rect x="34" y="148" width="172" height="28" rx="9" fill="#0d4337" stroke="#f1c76e" stroke-width="4" />
            <rect x="46" y="156" width="148" height="12" rx="4" fill="#176151" stroke="#ffd885" stroke-width="1.5" opacity=".75" />
            <g class="gavel-flash">
              <path d="M36 146l-18-16M204 146l18-16M58 134l-14-26M182 134l14-26M120 124v-28" stroke="#ffe58f" stroke-width="6" stroke-linecap="round" />
            </g>
            <g class="gavel-block">
              <rect x="44" y="88" width="152" height="54" rx="11" fill="url(#rosewood)" stroke="#ffd67b" stroke-width="4" />
              <rect x="56" y="98" width="128" height="34" rx="6" stroke="#f7cb72" stroke-width="2.2" opacity=".85" />
              <path d="M74 115h92" stroke="#ffe6a0" stroke-width="3" stroke-linecap="round" />
              <circle cx="120" cy="115" r="11" fill="#c93520" stroke="#ffe496" stroke-width="2.5" />
              <path d="M120 108l5 7-5 7-5-7 5-7Z" fill="#ffe9a6" />
            </g>
            <defs>
              <linearGradient id="rosewood" x1="44" y1="88" x2="196" y2="142" gradientUnits="userSpaceOnUse">
                <stop stop-color="#c43a24" />
                <stop offset="0.52" stop-color="#871c12" />
                <stop offset="1" stop-color="#58100a" />
              </linearGradient>
            </defs>
          </template>

          <template v-else-if="activeEmote.kind === 'admire'">
            <g class="folding-fan">
              <path d="M120 176L26 84A130 130 0 0 1 214 84L120 176Z" fill="url(#fanSilk)" stroke="#ffe08c" stroke-width="4.5" />
              <path d="M120 176L54 62M120 176L86 49M120 176L120 44M120 176L154 49M120 176L186 62" stroke="#ffe6a3" stroke-width="2.6" opacity=".78" />
              <path d="M48 106A98 98 0 0 1 192 106" stroke="#f9d277" stroke-width="2.6" stroke-dasharray="8 6" opacity=".8" />
              <g transform="translate(120 100)">
                <circle cx="0" cy="-16" r="13" fill="#ffd97d" opacity=".95" />
                <circle cx="15" cy="-4" r="13" fill="#ffd97d" opacity=".95" />
                <circle cx="9" cy="13" r="13" fill="#ffd97d" opacity=".95" />
                <circle cx="-9" cy="13" r="13" fill="#ffd97d" opacity=".95" />
                <circle cx="-15" cy="-4" r="13" fill="#ffd97d" opacity=".95" />
                <circle cx="0" cy="0" r="9" fill="#b72b1a" stroke="#fff2bc" stroke-width="2.5" />
              </g>
              <circle cx="120" cy="176" r="11" fill="#7d4316" stroke="#ffe190" stroke-width="3.5" />
            </g>
            <defs>
              <radialGradient id="fanSilk" cx="0.5" cy="0.82" r="0.8">
                <stop stop-color="#f25733" />
                <stop offset="0.55" stop-color="#be2718" />
                <stop offset="1" stop-color="#7c130c" />
              </radialGradient>
            </defs>
          </template>

          <template v-else-if="activeEmote.kind === 'cheer'">
            <g class="cheer-cracker">
              <path d="M120 26v136" stroke="#f2ba48" stroke-width="6" stroke-linecap="round" />
              <rect x="96" y="22" width="48" height="48" rx="7" transform="rotate(45 120 46)" fill="#c92e1b" stroke="#ffe089" stroke-width="4" />
              <path d="M120 32l10 14-10 14-10-14 10-14Z" fill="#ffe699" />
              <rect x="52" y="74" width="54" height="22" rx="7" transform="rotate(-18 79 85)" fill="#de4023" stroke="#ffdc82" stroke-width="3" />
              <rect x="134" y="74" width="54" height="22" rx="7" transform="rotate(18 161 85)" fill="#de4023" stroke="#ffdc82" stroke-width="3" />
              <rect x="56" y="106" width="54" height="22" rx="7" transform="rotate(-14 83 117)" fill="#c92c19" stroke="#ffdc82" stroke-width="3" />
              <rect x="130" y="106" width="54" height="22" rx="7" transform="rotate(14 157 117)" fill="#c92c19" stroke="#ffdc82" stroke-width="3" />
              <rect x="62" y="136" width="50" height="20" rx="7" transform="rotate(-10 87 146)" fill="#de4023" stroke="#ffdc82" stroke-width="3" />
              <rect x="128" y="136" width="50" height="20" rx="7" transform="rotate(10 153 146)" fill="#de4023" stroke="#ffdc82" stroke-width="3" />
              <path d="M120 162l-16 32M120 162l-6 36M120 162l6 36M120 162l16 32" stroke="#f8c24c" stroke-width="4" stroke-linecap="round" />
            </g>
            <g class="cheer-sparks">
              <circle cx="52" cy="86" r="11" fill="#fff4b8" />
              <circle cx="190" cy="116" r="13" fill="#ffe17d" />
              <circle cx="62" cy="148" r="10" fill="#ffbe55" />
              <circle cx="182" cy="72" r="9" fill="#fff4b8" />
            </g>
          </template>

          <template v-else>
            <path class="tea-spill" d="M32 164c26-20 68-24 114-16 26 4 56 14 58 24 2 10-48 16-94 14-46-2-92-10-78-22Z" fill="#0d4a44" stroke="#6db3a6" stroke-width="3" />
            <g class="chill-cup">
              <path d="M64 78c4 48 20 68 52 68s48-20 52-68H64Z" fill="#e1f0ea" stroke="#185d50" stroke-width="4" />
              <ellipse cx="116" cy="78" rx="52" ry="13" fill="#0d3d37" stroke="#e4bc72" stroke-width="3.5" />
              <path d="M84 108c12 7 52 7 64 0" stroke="#c39a51" stroke-width="2.5" stroke-linecap="round" />
            </g>
            <g class="dizzy-swirl">
              <path d="M156 32c18-12 42-4 40 16-2 17-26 22-32 10-5-10 6-18 14-14 7 3 6 11 0 12" stroke="#ffd878" stroke-width="4.5" stroke-linecap="round" />
              <path d="M58 46l-10 18h12l-8 18" stroke="#ffdf87" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" />
            </g>
          </template>
        </svg>

        <div class="emote-plaque">
          <span class="emote-shimmer" />
          <strong class="emote-headline">{{ activeEmote.spec.headline }}</strong>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.emote-menu {
  position: fixed;
  z-index: 90;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  width: 256px;
  padding: 6px 9px 10px;
  background: #fff5d9;
  color: var(--ink);
  box-shadow: 0 8px 26px #001610b8, inset 0 0 0 2px #ffe9ad;
  border: 1px solid #c69549;
  border-radius: 16px;
  font-size: 13px;
}
.emote-menu-head {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 6px;
  padding-left: 5px;
}
.emote-menu-head strong {
  font-size: 13.5px;
  color: var(--ink);
}
.menu-tag {
  padding: 1px 6px;
  border-radius: 99px;
  background: #145e4d;
  color: #fff4d5;
  font-size: 11px;
  font-weight: 700;
}
.cooldown-hint {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--red);
  font-variant-numeric: tabular-nums;
}
.emote-menu-head button {
  width: 30px;
  height: 28px;
  margin-left: auto;
  color: var(--ink);
}
.emote-option {
  flex-direction: column;
  gap: 3px;
  padding: 6px 2px 5px;
  border-radius: 11px;
  background: #eccb853b;
  border: 1px solid transparent;
  font-weight: 650;
  font-size: 12.5px;
  color: var(--ink);
}
.emote-option:hover:not(:disabled) {
  background: #eed3a1;
  border-color: #c69549;
}
.emote-option.cooling {
  opacity: .52;
  filter: saturate(.55);
}
.emote-thumb {
  width: 36px;
  height: 36px;
  filter: drop-shadow(0 2px 2px #4a270f33);
}

/* ==================== FULLSCREEN EMOTE STAGE ==================== */
.emote-layer, .emote-layer * {
  pointer-events: none;
  user-select: none;
}
.emote-layer {
  position: fixed;
  inset: 0;
  z-index: 76;
  overflow: hidden;
}
.emote-static-wrap {
  position: absolute;
  inset: max(12%, var(--top)) 8px auto;
  display: grid;
  justify-items: center;
}
.emote-static-pill {
  display: flex;
  align-items: center;
  gap: 7px;
  max-width: min(94vw, 440px);
  padding: 7px 14px;
  background: #052822f0;
  border: 1px solid #dcb775;
  border-radius: 30px;
  color: #fff4d5;
  font-size: clamp(12px, 2.2vw, 15px);
  box-shadow: 0 4px 16px #00141099;
}
.emote-static-pill span {
  color: var(--gold);
  font-weight: 650;
  white-space: nowrap;
}

.emote-stage {
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  will-change: opacity;
  animation: em-stage-fade var(--em-dur, 2500ms) ease-out forwards;
}

.emote-backdrop {
  position: absolute;
  inset: 0;
  will-change: opacity;
}
.emote-tea .emote-backdrop {
  background: radial-gradient(ellipse at 50% 50%, #1d7f66c4 0%, #07352dc9 55%, #021a17d9 100%);
}
.emote-fortune .emote-backdrop {
  background: radial-gradient(circle at 50% 48%, #f8c64ecc 0%, #b43118c4 48%, #240c06d9 100%);
}
.emote-hurry .emote-backdrop {
  background: radial-gradient(circle at 50% 50%, #df4d28c7 0%, #6d1810cc 52%, #110c0ad9 100%);
}
.emote-admire .emote-backdrop {
  background: radial-gradient(ellipse at 50% 50%, #be331fc4 0%, #0d4b3fc9 56%, #031f1bd9 100%);
}
.emote-cheer .emote-backdrop {
  background: radial-gradient(circle at 50% 48%, #c9371ec7 0%, #4b1518d0 50%, #081c1adc 100%);
}
.emote-chill .emote-backdrop {
  background: radial-gradient(ellipse at 50% 48%, #16484ec9 0%, #08252bd4 58%, #021116e3 100%);
}

/* Ornate parlor gold corner accents */
.emote-corners {
  position: absolute;
  inset: clamp(10px, 2.5vw, 24px);
}
.corner {
  position: absolute;
  width: clamp(28px, 6vw, 56px);
  height: clamp(28px, 6vw, 56px);
  border: 2.5px solid #f7d48899;
  animation: em-corner-in var(--em-dur, 2500ms) ease-out forwards;
}
.corner.tl { top: 0; left: 0; border-right: 0; border-bottom: 0; border-top-left-radius: 10px; }
.corner.tr { top: 0; right: 0; border-left: 0; border-bottom: 0; border-top-right-radius: 10px; }
.corner.bl { bottom: 0; left: 0; border-right: 0; border-top: 0; border-bottom-left-radius: 10px; }
.corner.br { bottom: 0; right: 0; border-left: 0; border-top: 0; border-bottom-right-radius: 10px; }

.emote-field {
  position: absolute;
  inset: 0;
  overflow: hidden;
}

/* Center stack: sender pill + animated art + brush headline */
.emote-center {
  position: relative;
  z-index: 2;
  display: grid;
  justify-items: center;
  align-items: center;
  gap: clamp(8px, 1.8dvh, 18px);
  padding-inline: 16px;
  max-width: 96vw;
}

.emote-sender {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(88vw, 340px);
  padding: 6px 16px 6px 8px;
  border-radius: 999px;
  background: #042520ec;
  border: 1.5px solid #f7d588;
  box-shadow: 0 6px 20px #00120f9e, inset 0 1px 0 #fff1c066;
  color: #fff6dc;
  font-size: clamp(14px, 2.4vw, 18px);
  font-weight: 700;
  animation: em-sender-in var(--em-dur, 2500ms) cubic-bezier(.18, .92, .3, 1.1) forwards;
}
.emote-sender .portrait {
  width: clamp(26px, 4.4dvh, 36px);
}
.spec-badge {
  flex: none;
  padding: 2px 8px;
  border-radius: 999px;
  background: linear-gradient(135deg, #f7d588, #d89b3c);
  color: #10322b;
  font-size: .78em;
  font-weight: 800;
  letter-spacing: .04em;
  white-space: nowrap;
}
.emote-sender:has(.spec-badge) {
  padding-left: 10px;
}

.emote-art {
  width: clamp(150px, min(48vw, 38dvh), 280px);
  height: auto;
  overflow: visible;
  filter: drop-shadow(0 14px 28px #00120fb0);
  animation: em-art-pop var(--em-dur, 2500ms) cubic-bezier(.18, .92, .3, 1.08) forwards;
}

.emote-plaque {
  position: relative;
  overflow: hidden;
  padding: clamp(6px, 1.4dvh, 12px) clamp(24px, 5vw, 48px);
  border-radius: 999px;
  border: 2px solid #ffe496;
  background: linear-gradient(145deg, #cf3c24f5, #8c1b12f7 62%, #61100af7);
  box-shadow:
    0 12px 30px #001410b5,
    0 0 0 3px #0c352dd1,
    0 0 0 5px #ecc37299,
    inset 0 1px 0 #fff4c699;
  animation: em-plaque-pop var(--em-dur, 2500ms) cubic-bezier(.18, .94, .28, 1.1) forwards;
}
.emote-tea .emote-plaque {
  background: linear-gradient(145deg, #166a56f5, #0a4236f7 62%, #062b23f7);
}
.emote-chill .emote-plaque {
  background: linear-gradient(145deg, #1a4d54f5, #0c2b32f7 62%, #061c22f7);
  border-color: #a9d9cf;
}
.emote-shimmer {
  position: absolute;
  inset: 0;
  background: linear-gradient(110deg, transparent 22%, #fff5cb70 48%, transparent 72%);
  transform: translateX(-135%);
  animation: em-shimmer var(--em-dur, 2500ms) ease-out forwards;
}
.emote-headline {
  position: relative;
  display: block;
  white-space: nowrap;
  font: 700 clamp(32px, min(9.5vw, 8.6dvh), 64px)/1.12 var(--brush);
  letter-spacing: .09em;
  color: #fff6d1;
  text-shadow: 0 3px 10px #3f0904cc, 0 0 18px #ffd87577;
}

/* ==================== EMOTE-SPECIFIC CHOREOGRAPHY ==================== */

/* 1. TEA (慢品好茶) */
.steam-ribbon {
  position: absolute;
  bottom: -10vh;
  width: clamp(46px, 8vw, 90px);
  height: clamp(190px, 46dvh, 360px);
  opacity: 0;
  animation: em-steam-rise var(--em-dur, 2500ms) ease-out var(--delay, 0ms) both;
}
.tea-leaf {
  position: absolute;
  top: -8vh;
  left: var(--x);
  width: var(--size);
  height: calc(var(--size) * .58);
  border-radius: 80% 10% 80% 10%;
  background: linear-gradient(135deg, #86e3b8, #1c7d5e);
  box-shadow: 0 2px 8px #021c1666;
  animation: em-fall-sway var(--dur) ease-in-out var(--delay) both;
}
.tea-leaf.petal {
  background: linear-gradient(135deg, #ff8668, #c52e1d);
}
.tea-lid {
  transform-origin: 120px 88px;
  animation: em-tea-lid var(--em-dur, 2500ms) ease-in-out forwards;
}
.tea-steam {
  animation: em-tea-wisp var(--em-dur, 2500ms) ease-out forwards;
}

/* 2. FORTUNE (招财进宝) */
.sunburst-rays {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 150vmax;
  height: 150vmax;
  transform: translate(-50%, -50%);
  background: repeating-conic-gradient(from 0deg, #ffe79940 0deg 10deg, transparent 10deg 24deg);
  -webkit-mask-image: radial-gradient(circle, #000 16%, transparent 66%);
  mask-image: radial-gradient(circle, #000 16%, transparent 66%);
  animation: em-rays-spin var(--em-dur, 2600ms) linear forwards;
}
.auspicious-cloud {
  position: absolute;
  top: 16%;
  width: clamp(110px, 24vw, 240px);
  opacity: 0;
  filter: drop-shadow(0 4px 12px #290e0477);
}
.auspicious-cloud.left {
  left: 4%;
  animation: em-cloud-l var(--em-dur, 2600ms) ease-out forwards;
}
.auspicious-cloud.right {
  right: 4%;
  animation: em-cloud-r var(--em-dur, 2600ms) ease-out forwards;
}
.coin-drop {
  position: absolute;
  top: -10vh;
  left: var(--x);
  width: var(--size);
  height: var(--size);
  border-radius: 50%;
  background: radial-gradient(circle at 32% 30%, #fff8c9, #f5c044 58%, #b2640c 100%);
  border: 2px solid #ffeaa0;
  box-shadow: 0 3px 10px #3c160477, inset 0 0 0 2px #c27816;
  animation: em-coin-fall var(--dur) cubic-bezier(.25, .6, .4, 1) var(--delay) both;
}
.coin-drop::after {
  content: '';
  position: absolute;
  inset: 31%;
  border-radius: 1.5px;
  background: #5c2707;
  box-shadow: 0 0 0 1px #ffdf88;
}
.coin-drop.glint {
  border-radius: 2px;
  transform: rotate(45deg);
  background: linear-gradient(135deg, #fffce0, #ffd463);
  border: 0;
  box-shadow: 0 0 12px #ffe48f;
}
.coin-drop.glint::after {
  display: none;
}
.fortune-bell {
  transform-origin: 120px 58px;
  animation: em-bell-ring var(--em-dur, 2600ms) ease-in-out forwards;
}
.fortune-stars {
  animation: em-twinkle var(--em-dur, 2600ms) ease-in-out forwards;
}

/* 3. HURRY (快出牌) */
.hurry-ring {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 24vmin;
  height: 24vmin;
  margin: -12vmin 0 0 -12vmin;
  border-radius: 50%;
  border: 4px solid #ffe490;
  box-shadow: 0 0 24px #ff7b47aa, inset 0 0 16px #ffe89e77;
  opacity: 0;
}
.hurry-ring.r1 { animation: em-shockwave 920ms cubic-bezier(.14, .82, .24, 1) 130ms both; }
.hurry-ring.r2 { border-color: #ff9a68; animation: em-shockwave 980ms cubic-bezier(.14, .82, .24, 1) 410ms both; }
.hurry-ring.r3 { border-color: #fff3bf; animation: em-shockwave 900ms cubic-bezier(.14, .82, .24, 1) 520ms both; }
.hurry-streak {
  position: absolute;
  left: 50%;
  top: 50%;
  width: var(--len);
  height: 4px;
  border-radius: 99px;
  transform-origin: 0 50%;
  background: linear-gradient(90deg, transparent, #ffe89e 55%, #ff6c3f);
  opacity: 0;
  animation: em-streak-blast 640ms ease-out var(--delay) both;
}
.gavel-block {
  transform-origin: 120px 140px;
  animation: em-gavel-slam var(--em-dur, 2350ms) cubic-bezier(.22, .9, .3, 1) forwards;
}
.gavel-flash {
  opacity: 0;
  transform-origin: 120px 146px;
  animation: em-gavel-flash var(--em-dur, 2350ms) ease-out forwards;
}

/* 4. ADMIRE (妙啊) */
.silk-sweep {
  position: absolute;
  inset: -20%;
  background: linear-gradient(125deg, transparent 28%, #ffe59b44 48%, #ff7a5233 56%, transparent 72%);
  animation: em-silk-sweep var(--em-dur, 2450ms) ease-out forwards;
}
.camellia-petal {
  position: absolute;
  left: -8vw;
  top: var(--y);
  width: var(--size);
  height: calc(var(--size) * .82);
  border-radius: 75% 15% 75% 15%;
  background: linear-gradient(135deg, #ff7f62, #bf2618);
  box-shadow: 0 2px 8px #33090466;
  animation: em-breeze-fly var(--dur) cubic-bezier(.2, .65, .35, 1) var(--delay) both;
}
.camellia-petal.gold {
  border-radius: 50%;
  background: radial-gradient(circle, #fff8d6, #f2bc49 65%, transparent);
  box-shadow: 0 0 10px #ffd978;
}
.folding-fan {
  transform-origin: 120px 176px;
  animation: em-fan-open var(--em-dur, 2450ms) cubic-bezier(.16, .92, .28, 1.06) forwards;
}

/* 5. CHEER (满堂彩) */
.firework-burst {
  position: absolute;
  width: 1px;
  height: 1px;
  transform: scale(var(--scale, 1));
}
.fw-ray {
  position: absolute;
  left: 0;
  top: -2px;
  width: clamp(56px, 14vw, 130px);
  height: 4px;
  border-radius: 99px;
  transform-origin: 0 50%;
  background: linear-gradient(90deg, transparent, #fff3b5 50%, #ff643b);
  box-shadow: 0 0 10px #ffd266;
  opacity: 0;
  animation: em-fw-burst 1120ms cubic-bezier(.14, .82, .25, 1) var(--delay) both;
}
.confetti-bit {
  position: absolute;
  top: -10vh;
  left: var(--x);
  width: calc(var(--size) * .62);
  height: calc(var(--size) * .36);
  border-radius: 2px;
  animation: em-fall-sway var(--dur) ease-out var(--delay) both;
}
.confetti-bit.red { background: linear-gradient(135deg, #ff6c49, #c42416); }
.confetti-bit.gold { background: linear-gradient(135deg, #fff6bf, #ebb13a); box-shadow: 0 0 6px #ffd46a88; }
.cheer-cracker {
  transform-origin: 120px 44px;
  animation: em-cracker-hop var(--em-dur, 2600ms) ease-in-out forwards;
}
.cheer-sparks {
  animation: em-sparks-pop var(--em-dur, 2600ms) steps(1, end) forwards;
}

/* 6. CHILL (茶凉了) */
.storm-cloud {
  position: absolute;
  top: 8%;
  width: clamp(130px, 28vw, 270px);
  opacity: 0;
}
.storm-cloud.left { left: 2%; animation: em-cloud-l var(--em-dur, 2500ms) ease-out forwards; }
.storm-cloud.right { right: 2%; animation: em-cloud-r var(--em-dur, 2500ms) ease-out forwards; }
.ink-ripple {
  position: absolute;
  left: 50%;
  top: 56%;
  width: 32vmin;
  height: 16vmin;
  margin: -8vmin 0 0 -16vmin;
  border-radius: 50%;
  border: 2px solid #8ad2c477;
  opacity: 0;
}
.ink-ripple.r1 { animation: em-ink-ripple 1600ms ease-out 220ms both; }
.ink-ripple.r2 { animation: em-ink-ripple 1600ms ease-out 620ms both; }
.chill-drop {
  position: absolute;
  top: -8vh;
  left: var(--x);
  width: calc(var(--size) * .42);
  height: calc(var(--size) * .82);
  border-radius: 50% 50% 50% 50% / 65% 65% 35% 35%;
  background: linear-gradient(180deg, #98e0d6, #1b6562);
  animation: em-fall-sway var(--dur) ease-in var(--delay) both;
}
.chill-drop.leaf {
  width: var(--size);
  height: calc(var(--size) * .52);
  border-radius: 75% 15% 75% 15%;
  background: linear-gradient(135deg, #d7b269, #87632d);
}
.chill-cup {
  transform-origin: 116px 136px;
  animation: em-cup-tip var(--em-dur, 2500ms) cubic-bezier(.22, .85, .32, 1.05) forwards;
}
.tea-spill {
  transform-origin: 116px 170px;
  animation: em-tea-spill var(--em-dur, 2500ms) ease-out forwards;
}
.dizzy-swirl {
  transform-origin: 176px 46px;
  animation: em-dizzy-spin var(--em-dur, 2500ms) ease-in-out forwards;
}

/* ==================== KEYFRAMES ==================== */
@keyframes em-stage-fade {
  0% { opacity: 0; }
  7% { opacity: 1; }
  85% { opacity: 1; }
  100% { opacity: 0; }
}
@keyframes em-corner-in {
  0% { opacity: 0; transform: scale(.85); }
  14% { opacity: 1; transform: scale(1); }
  85% { opacity: 1; }
  100% { opacity: 0; }
}
@keyframes em-sender-in {
  0% { transform: translate3d(0, -18px, 0) scale(.86); opacity: 0; }
  13% { transform: translate3d(0, 0, 0) scale(1.03); opacity: 1; }
  20%, 86% { transform: translate3d(0, 0, 0) scale(1); opacity: 1; }
  100% { transform: translate3d(0, -10px, 0) scale(.96); opacity: 0; }
}
@keyframes em-art-pop {
  0% { transform: scale(.58) translate3d(0, 22px, 0); opacity: 0; }
  12% { transform: scale(1.06) translate3d(0, -4px, 0); opacity: 1; }
  20%, 84% { transform: scale(1) translate3d(0, 0, 0); opacity: 1; }
  100% { transform: scale(.94) translate3d(0, -12px, 0); opacity: 0; }
}
@keyframes em-plaque-pop {
  0% { transform: scale(.65) translate3d(0, 18px, 0); opacity: 0; }
  13% { transform: scale(1.07) translate3d(0, -2px, 0); opacity: 1; }
  20%, 85% { transform: scale(1) translate3d(0, 0, 0); opacity: 1; }
  100% { transform: scale(.94) translate3d(0, -8px, 0); opacity: 0; }
}
@keyframes em-shimmer {
  0% { transform: translateX(-135%); }
  32% { transform: translateX(135%); }
  58% { transform: translateX(-135%); }
  84% { transform: translateX(135%); }
  100% { transform: translateX(135%); }
}
@keyframes em-steam-rise {
  0% { transform: translate3d(0, 18px, 0) scale(var(--scale, 1)); opacity: 0; }
  22% { opacity: .8; }
  78% { opacity: .55; }
  100% { transform: translate3d(18px, -74dvh, 0) scale(calc(var(--scale, 1) * 1.18)); opacity: 0; }
}
@keyframes em-tea-lid {
  0%, 4% { transform: translate3d(0, 0, 0) rotate(0deg); }
  10% { transform: translate3d(0, -15px, 0) rotate(-7deg); }
  18% { transform: translate3d(0, -7px, 0) rotate(5deg); }
  28% { transform: translate3d(0, -12px, 0) rotate(-3deg); }
  42%, 100% { transform: translate3d(0, -5px, 0) rotate(0deg); }
}
@keyframes em-tea-wisp {
  0%, 5% { opacity: 0; transform: translateY(14px); }
  20% { opacity: 1; transform: translateY(-4px); }
  80% { opacity: .85; transform: translateY(-16px); }
  100% { opacity: 0; transform: translateY(-24px); }
}
@keyframes em-rays-spin {
  0% { transform: translate(-50%, -50%) scale(.75) rotate(0deg); opacity: 0; }
  14% { opacity: .95; }
  85% { opacity: .85; }
  100% { transform: translate(-50%, -50%) scale(1.08) rotate(58deg); opacity: 0; }
}
@keyframes em-cloud-l {
  0% { transform: translate3d(-44px, 8px, 0) scale(.85); opacity: 0; }
  16% { transform: translate3d(0, 0, 0) scale(1); opacity: .9; }
  84% { transform: translate3d(24px, -4px, 0) scale(1.03); opacity: .8; }
  100% { transform: translate3d(40px, -6px, 0); opacity: 0; }
}
@keyframes em-cloud-r {
  0% { transform: scaleX(-1) translate3d(-44px, 8px, 0) scale(.85); opacity: 0; }
  16% { transform: scaleX(-1) translate3d(0, 0, 0) scale(1); opacity: .9; }
  84% { transform: scaleX(-1) translate3d(24px, -4px, 0) scale(1.03); opacity: .8; }
  100% { transform: scaleX(-1) translate3d(40px, -6px, 0); opacity: 0; }
}
@keyframes em-coin-fall {
  0% { transform: translate3d(0, 0, 0) rotate(0deg) scale(.6); opacity: 0; }
  12% { opacity: 1; }
  82% { opacity: .95; }
  100% { transform: translate3d(var(--drift), 116dvh, 0) rotate(var(--rot)) scale(.95); opacity: 0; }
}
@keyframes em-fall-sway {
  0% { transform: translate3d(0, 0, 0) rotate(0deg) scale(.65); opacity: 0; }
  15% { opacity: .95; }
  82% { opacity: .85; }
  100% { transform: translate3d(var(--drift), 114dvh, 0) rotate(var(--rot)) scale(.9); opacity: 0; }
}
@keyframes em-bell-ring {
  0%, 3% { transform: rotate(0deg); }
  8% { transform: rotate(-16deg); }
  14% { transform: rotate(16deg); }
  20% { transform: rotate(-12deg); }
  26% { transform: rotate(10deg); }
  34% { transform: rotate(-5deg); }
  44%, 100% { transform: rotate(0deg); }
}
@keyframes em-twinkle {
  0%, 100% { opacity: .35; }
  20%, 55%, 80% { opacity: 1; }
  38%, 68% { opacity: .4; }
}
@keyframes em-shockwave {
  0% { transform: scale(.35); opacity: .95; }
  65% { opacity: .6; }
  100% { transform: scale(6.2); opacity: 0; }
}
@keyframes em-streak-blast {
  0% { transform: rotate(var(--ang)) translateX(8vmin) scaleX(.35); opacity: 0; }
  25% { opacity: 1; }
  100% { transform: rotate(var(--ang)) translateX(48vmax) scaleX(1.25); opacity: 0; }
}
@keyframes em-gavel-slam {
  0% { transform: translate3d(0, -42px, 0) rotate(-14deg); }
  6% { transform: translate3d(0, 6px, 0) rotate(0deg) scale(1.04, .95); }
  12% { transform: translate3d(0, -34px, 0) rotate(-11deg); }
  18% { transform: translate3d(0, 6px, 0) rotate(0deg) scale(1.05, .94); }
  25% { transform: translate3d(0, -4px, 0) rotate(-2deg); }
  32%, 100% { transform: translate3d(0, 0, 0) rotate(0deg); }
}
@keyframes em-gavel-flash {
  0%, 4% { opacity: 0; transform: scale(.6); }
  7% { opacity: 1; transform: scale(1.08); }
  13% { opacity: 0; transform: scale(1.2); }
  16% { opacity: 0; transform: scale(.6); }
  19% { opacity: 1; transform: scale(1.12); }
  28%, 100% { opacity: 0; transform: scale(1.25); }
}
@keyframes em-silk-sweep {
  0% { transform: translate3d(-45%, 0, 0); opacity: 0; }
  22% { opacity: 1; }
  100% { transform: translate3d(45%, 0, 0); opacity: 0; }
}
@keyframes em-breeze-fly {
  0% { transform: translate3d(0, 0, 0) rotate(0deg) scale(.6); opacity: 0; }
  16% { opacity: .95; }
  84% { opacity: .9; }
  100% { transform: translate3d(114vw, var(--dy), 0) rotate(var(--rot)) scale(1.05); opacity: 0; }
}
@keyframes em-fan-open {
  0%, 3% { transform: scaleX(.12) rotate(-22deg); opacity: .2; }
  15% { transform: scaleX(1.06) rotate(4deg); opacity: 1; }
  24% { transform: scaleX(1) rotate(-3deg); }
  48% { transform: scaleX(1) rotate(4deg); }
  72% { transform: scaleX(1) rotate(-2deg); }
  100% { transform: scaleX(1) rotate(0deg); }
}
@keyframes em-fw-burst {
  0% { transform: rotate(var(--ang)) translateX(4px) scaleX(.2); opacity: 0; }
  18% { opacity: 1; }
  65% { opacity: .9; }
  100% { transform: rotate(var(--ang)) translateX(clamp(46px, 11vw, 110px)) scaleX(1.1); opacity: 0; }
}
@keyframes em-cracker-hop {
  0%, 8% { transform: rotate(0deg) scale(.92); }
  15% { transform: rotate(-6deg) scale(1.04); }
  22% { transform: rotate(6deg) scale(1.02); }
  30% { transform: rotate(-7deg) scale(1.08); }
  38% { transform: rotate(5deg) scale(1.03); }
  50% { transform: rotate(-3deg) scale(1); }
  100% { transform: rotate(0deg) scale(1); }
}
@keyframes em-sparks-pop {
  0%, 8% { opacity: 0; }
  10%, 18%, 26%, 34% { opacity: 1; }
  14%, 22%, 30%, 42%, 100% { opacity: 0; }
}
@keyframes em-ink-ripple {
  0% { transform: scale(.35); opacity: .85; }
  100% { transform: scale(3.4); opacity: 0; }
}
@keyframes em-cup-tip {
  0%, 5% { transform: rotate(0deg) translate3d(0, 0, 0); }
  15% { transform: rotate(-66deg) translate3d(-12px, 14px, 0); }
  23% { transform: rotate(-58deg) translate3d(-10px, 11px, 0); }
  32%, 100% { transform: rotate(-63deg) translate3d(-12px, 14px, 0); }
}
@keyframes em-tea-spill {
  0%, 9% { transform: scaleX(.15) scaleY(.4); opacity: 0; }
  22% { transform: scaleX(1.06) scaleY(1); opacity: .95; }
  85% { transform: scaleX(1.12) scaleY(1); opacity: .85; }
  100% { transform: scaleX(1.16) scaleY(1); opacity: 0; }
}
@keyframes em-dizzy-spin {
  0%, 10% { opacity: 0; transform: scale(.5) rotate(-35deg); }
  22% { opacity: 1; transform: scale(1.05) rotate(12deg); }
  55% { opacity: 1; transform: scale(1) rotate(-14deg); }
  85% { opacity: .9; transform: scale(1.04) rotate(10deg); }
  100% { opacity: 0; transform: scale(.9) rotate(24deg); }
}

@media (max-height: 440px) and (orientation: landscape) {
  .emote-menu {
    width: 244px;
    padding: 5px 7px 7px;
    gap: 4px;
  }
  .emote-option {
    padding: 4px 2px;
    font-size: 11.5px;
  }
  .emote-thumb {
    width: 28px;
    height: 28px;
  }
  .emote-center {
    gap: 4px;
  }
  .emote-art {
    width: clamp(110px, 34dvh, 170px);
  }
  .emote-plaque {
    padding: 4px 20px;
  }
  .emote-headline {
    font-size: clamp(24px, 8dvh, 38px);
  }
}
</style>
