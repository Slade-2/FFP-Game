<script setup lang="ts">
import { computed, inject, onUnmounted, ref, shallowRef, watch } from 'vue';
import { CHAT_HISTORY, type ChatMessage } from '../../../server/chat';
import { chatFlight, findChatLane } from '../danmaku';
import { usePreferences } from '../preferences';
import type { LiveGameEvent } from '../types';
import { chatKey } from '../useGame';

const props = defineProps<{
  seat: number | null;
  subscribeLive: (listener: (event: LiveGameEvent) => void) => () => void;
}>();
const { animationsActive } = usePreferences();
const chat = inject(chatKey)!;
const messages = shallowRef<ChatMessage[]>([]);
const waiting: ChatMessage[] = [];
const track = ref<HTMLElement>();
const moving = computed(() => animationsActive.value && typeof Element.prototype.animate === 'function');
let dismissTimer = 0;

function showStatic(message: ChatMessage) {
  messages.value = [message];
  window.clearTimeout(dismissTimer);
  dismissTimer = window.setTimeout(() => { messages.value = []; }, 3800);
}

const unsubscribe = props.subscribeLive(event => {
  if (event.kind !== 'chat') return;
  if (!moving.value) return showStatic(event.message);
  // 只为队首先后进场的几条创建动画。即使刷屏也不截断已经在读的消息。
  if (messages.value.length < 6) messages.value = [...messages.value, event.message];
  else {
    waiting.push(event.message);
    if (waiting.length > CHAT_HISTORY) waiting.shift();
  }
});

watch(moving, enabled => {
  window.clearTimeout(dismissTimer);
  const latest = waiting.at(-1) ?? messages.value.at(-1);
  waiting.length = 0;
  if (!enabled && latest) showStatic(latest);
  else messages.value = [];
});

// 使用当前视角里的实际位置。换屏、打开聊天、切换玩法阶段都不重播已读的文字。
const avoid = [
  '[data-chat-stop]', '[data-chat-avoid]', '.chat-panel', '.notice', 'dialog[open]',
  '.game-header', '.holdem-header', '.player-seat', '.trick', '.played small', '.hand-zone',
  '.final-play', '.announcement', '.fx-plaque', '.ledger', '.holdem-seat', '.board-cards', '.pot-total', '.pot-list', '.pot-banner',
  '.lobby-header nav', '.room-top', '.room-top button', '.room-panel h1', '.copy', '.share', '.guests', '.room-panel p',
  '.results header', '.scores li', '.next-round', '.tournament-results header', '.tournament-results p', '.standings li',
].join(',');

function layout() {
  const el = track.value;
  if (!el) return;
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0;
  const left = viewport?.offsetLeft ?? 0;
  const width = viewport?.width ?? innerWidth;
  const bounds = { top, left, right: left + width, bottom: top + (viewport?.height ?? innerHeight) };
  const blocked = [];
  for (const node of document.querySelectorAll(avoid)) {
    const r = node.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(node).visibility === 'hidden') continue;
    blocked.push({ left: r.left - 3, top: r.top - 2, right: r.right + 3, bottom: r.bottom + 2 });
  }
  const height = el.offsetHeight;
  let lane = findChatLane(bounds, blocked, height);
  const slot = document.querySelector('.chat-lane-slot')?.getBoundingClientRect();
  if (slot && slot.height >= height && (!lane || slot.width > width * .5)) {
    lane = { left: slot.left, top: slot.top + (slot.height - height) / 2, width: slot.width };
  }
  if (!lane || document.hidden || document.querySelector('dialog[open]')) {
    el.style.visibility = 'hidden';
    el.getAnimations?.({ subtree: true }).forEach(a => a.pause());
    return;
  }
  const previous = el.getBoundingClientRect();
  const nodes = !moving.value ? [] : Array.from(el.children, (child, i) => ({
    child, message: messages.value[i], rect: child.getBoundingClientRect(), animation: child.getAnimations()[0],
  }));
  Object.assign(el.style, {
    left: lane.left + 'px', top: lane.top + 'px', width: lane.width + 'px', visibility: 'visible',
  });
  if (!moving.value) return;

  let tail: number | undefined;
  const resized = Math.abs(previous.width - lane.width) >= .1;
  for (const { child, message, rect, animation } of nodes) {
    const x = rect.left - previous.left;
    if (animation && !resized && (tail === undefined || x >= tail + 12)) {
      // 面板刚打开时，前一条可能还在新轨道的右侧。按实际尾部排队。
      tail = x + rect.width;
      if (animation.playState === 'paused') animation.play();
      continue;
    }
    const currentX = animation && x < previous.width ? Math.min(x, lane.width) : undefined;
    const { start, duration } = chatFlight(lane.width, rect.width, tail, currentX);
    tail = start + rect.width;
    animation?.cancel();
    const run = child.animate([
      { transform: 'translate3d(' + start + 'px,0,0)' },
      { transform: 'translate3d(-' + rect.width + 'px,0,0)' },
    ], { duration, fill: 'both' });
    run.onfinish = () => {
      if (!child.isConnected) return;
      const rest = messages.value.filter(m => m !== message);
      const next = waiting.shift();
      if (next) rest.push(next);
      messages.value = rest;
    };
  }
}

watch(messages, layout, { flush: 'post' });
watch(() => !!messages.value.length, (active, _, cleanup) => {
  if (!active) return;
  // 一帧内的牌桌变更合并测量，飞行中的单枚筹码不会改变可用位置。
  let frame = 0;
  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      layout();
    });
  }
  const observer = new MutationObserver(changes => {
    if (changes.some(({ target }) => target instanceof Element && !target.matches('.chip-layer, .danmaku'))) schedule();
  });
  observer.observe(document.querySelector('.app-shell')!, { childList: true, subtree: true });
  window.addEventListener('resize', schedule);
  window.addEventListener('scroll', schedule);
  document.addEventListener('animationend', schedule);
  window.visualViewport?.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('scroll', schedule);
  document.addEventListener('visibilitychange', layout);
  cleanup(() => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    window.removeEventListener('resize', schedule);
    window.removeEventListener('scroll', schedule);
    document.removeEventListener('animationend', schedule);
    window.visualViewport?.removeEventListener('resize', schedule);
    window.visualViewport?.removeEventListener('scroll', schedule);
    document.removeEventListener('visibilitychange', layout);
  });
});
onUnmounted(() => {
  unsubscribe();
  window.clearTimeout(dismissTimer);
});
</script>

<template>
  <div
    v-if="messages.length" :key="String(moving)" ref="track" class="danmaku"
    :class="{ still: !moving }" :aria-live="chat.open ? 'off' : 'polite'"
  >
    <div v-for="m in messages" :key="m.id" class="danmaku-message" :class="{ mine: m.seat === seat }">
      <bdi>{{ m.spectator ? '观战 · ' : '' }}{{ m.nickname }}</bdi><span>{{ m.text }}</span>
    </div>
  </div>
</template>

<style scoped>
.danmaku {
  position: fixed;
  height: 30px;
  visibility: hidden;
  overflow: hidden;
  pointer-events: none;
  user-select: none;
  z-index: 21;
  font-size: 16px;
}
.danmaku-message {
  position: absolute;
  display: flex;
  gap: 9px;
  align-items: center;
  height: 100%;
  width: max-content;
  padding: 0 13px;
  white-space: nowrap;
  border-radius: 999px;
  border: 1px solid #ffdf90ad;
  background: #042722eb;
  color: #fff;
  font-weight: 550;
}
bdi { color: var(--gold); font-weight: 700; }
span { unicode-bidi: isolate; }
.mine { border-color: #9ff2d0; background: #104940f5; }
.mine bdi { color: #9ff2d0; }
.still { display: flex; justify-content: center; }
.still .danmaku-message { position: static; max-width: 100%; }
.still span, .still bdi { overflow: hidden; text-overflow: ellipsis; }
.still bdi { flex: none; max-width: 45%; }
@media (max-width: 740px), (max-height: 620px) {
  .danmaku { height: 26px; font-size: 14px; }
  .danmaku-message { gap: 7px; padding-inline: 10px; }
}
</style>
