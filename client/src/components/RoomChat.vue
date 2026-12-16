<script setup lang="ts">
import { computed, inject, nextTick, onUnmounted, ref, watch } from 'vue';
import { MessageCircle, SendHorizontal, X } from '@lucide/vue';
import { CHAT_LENGTH } from '../../../server/chat';
import { chatKey } from '../useGame';

defineProps<{ seat: number | null }>();
const chat = inject(chatKey)!;
const phrases = ['好牌！', '漂亮！', '快点儿呀', '让我想想', '这也能赢？', '我服了', '手下留情', '再来一局！'];
const emojis = ['😂', '👍', '👏', '😎', '🤔', '😭', '😅', '🤝'];
const trigger = ref<HTMLButtonElement>();
const panel = ref<HTMLElement>();
const log = ref<HTMLElement>();
const draft = ref('');
const length = computed(() => Array.from(draft.value).length);
const sending = ref(false);

async function send(text: string) {
  if (sending.value || !text.trim()) return;
  sending.value = true;
  const ok = await chat.send(text);
  if (ok && text === draft.value) draft.value = '';
  sending.value = false;
}

function scrollLatest() {
  if (log.value) log.value.scrollTop = log.value.scrollHeight;
}

function outside(event: MouseEvent) {
  const element = event.target as Node;
  if (!panel.value?.contains(element) && !trigger.value?.contains(element)) chat.open = false;
}

// 只调整浮层，保留原牌桌的布局视口。键盘弹起时跟随可视视口的上边缘和高度。
function layout() {
  if (!panel.value) return;
  const viewport = window.visualViewport;
  const offset = viewport?.offsetTop ?? 0;
  let top = offset + 6;
  let bottom = offset + (viewport?.height ?? innerHeight) - 6;
  const stop = document.querySelector('[data-chat-stop]')?.getBoundingClientRect();
  if (stop && stop.top > top) bottom = Math.min(bottom, stop.top - 6);
  const avoid = document.querySelector('[data-chat-avoid]')?.getBoundingClientRect();
  const style = panel.value.style;
  style.removeProperty('--chat-width');
  style.removeProperty('--chat-left');
  if (avoid) {
    // 叫牌和轮选的操作区可能在桌面中间，优先用旁边的空位，竖屏则用上下空位。
    if (innerWidth - avoid.right >= 214) {
      style.setProperty('--chat-width', innerWidth - avoid.right - 14 + 'px');
    } else if (avoid.left >= 214) {
      style.setProperty('--chat-left', 'max(6px, var(--left))');
      style.setProperty('--chat-width', avoid.left - 14 + 'px');
    } else if (bottom - avoid.bottom > avoid.top - top) {
      top = avoid.bottom + 6;
    } else {
      bottom = Math.min(bottom, avoid.top - 6);
    }
  }
  style.setProperty('--chat-top', top + 'px');
  style.setProperty('--chat-bottom', bottom + 'px');
}

watch(() => chat.messages, scrollLatest, { flush: 'post' });
watch(() => chat.open, (open, _, cleanup) => {
  if (!open) return;
  chat.preview = null;
  chat.unread = 0;
  const observer = new ResizeObserver(layout);
  document.querySelectorAll('main, [data-chat-stop], [data-chat-avoid]').forEach(el => observer.observe(el));
  window.visualViewport?.addEventListener('resize', layout);
  window.visualViewport?.addEventListener('scroll', layout);
  window.addEventListener('resize', layout);
  document.addEventListener('click', outside);
  layout();
  void nextTick(scrollLatest);
  cleanup(() => {
    observer.disconnect();
    window.visualViewport?.removeEventListener('resize', layout);
    window.visualViewport?.removeEventListener('scroll', layout);
    window.removeEventListener('resize', layout);
    document.removeEventListener('click', outside);
  });
}, { flush: 'post' });
onUnmounted(() => { chat.open = false; });
</script>

<template>
  <button ref="trigger" class="chat-toggle" aria-label="房间聊天" :aria-expanded="chat.open" @click="chat.open = !chat.open">
    <MessageCircle :size="20" />
    <b v-if="chat.unread">{{ chat.unread > 99 ? '99+' : chat.unread }}</b>
  </button>
  <Teleport to=".app-shell">
    <div v-if="chat.preview && !chat.open" :key="chat.preview.id" class="chat-preview" role="status">
      <strong class="truncate">{{ chat.preview.nickname }}</strong>
      <span class="truncate">{{ chat.preview.text }}</span>
    </div>
    <aside v-if="chat.open" ref="panel" class="chat-panel" aria-label="房间聊天" @keydown.esc="chat.open = false">
      <header><strong>房间聊天</strong><button aria-label="关闭聊天" @click="chat.open = false"><X :size="20" /></button></header>
      <ol ref="log" aria-live="polite" aria-label="聊天记录">
        <li v-for="message in chat.messages" :key="message.id" :class="{ mine: message.seat === seat }">
          <bdi>{{ message.nickname }}</bdi><span>{{ message.text }}</span>
        </li>
        <li v-if="!chat.messages.length" class="quiet">向同桌好友打个招呼吧</li>
      </ol>
      <section class="chat-quick" aria-label="快捷消息">
        <div>
          <button v-for="item in emojis" :key="item" :disabled="sending" @click="send(item)">{{ item }}</button>
        </div>
        <div>
          <button v-for="item in phrases" :key="item" :disabled="sending" @click="send(item)">{{ item }}</button>
        </div>
      </section>
      <form @submit.prevent="send(draft)">
        <input
          v-model="draft" aria-label="聊天内容" placeholder="说点什么…" autocomplete="off" enterkeyhint="send"
          :maxlength="CHAT_LENGTH * 2" @keydown.enter="($event.isComposing || length > CHAT_LENGTH) && $event.preventDefault()"
        />
        <small v-if="length >= CHAT_LENGTH - 10" :class="{ excess: length > CHAT_LENGTH }">{{ length }}/{{ CHAT_LENGTH }}</small>
        <button aria-label="发送消息" :disabled="sending || !draft.trim() || length > CHAT_LENGTH"><SendHorizontal :size="19" /></button>
        <button type="button" aria-label="收起聊天" @click="chat.open = false"><X :size="18" /></button>
      </form>
    </aside>
  </Teleport>
</template>

<style scoped>
.chat-toggle {
  position: relative;
  color: inherit;
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: 50%;
}
.chat-toggle b {
  position: absolute;
  right: -5px;
  top: -3px;
  min-width: 17px;
  padding: 0 4px;
  border-radius: 12px;
  color: white;
  background: #b52719;
  font: 700 11px/17px system-ui;
  box-shadow: 0 0 0 1px #ffefbb;
}
.chat-preview {
  position: fixed;
  top: calc(var(--top) + 5px);
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  gap: 9px;
  align-items: center;
  padding: 8px 15px;
  max-width: min(72vw, 490px);
  border: 1px solid #e2bb77a1;
  background: #042e29f5;
  box-shadow: 0 4px 12px #0017134d;
  color: #fffdf4;
  font-size: 14px;
  border-radius: 18px;
  pointer-events: none;
  z-index: 16;
  animation: reveal .12s;
}
.chat-preview strong { color: var(--gold); flex: none; max-width: 9em; }
.chat-panel {
  --y: max(var(--chat-top, 8px), var(--top));
  position: fixed;
  top: var(--y);
  right: max(var(--right), 8px);
  left: var(--chat-left, auto);
  width: min(var(--chat-width, 350px), 350px, 100vw - var(--left) - var(--right) - 16px);
  height: min(482px, var(--chat-bottom, 60dvh) - var(--y));
  z-index: 20;
  border-radius: 17px;
  color: var(--ink);
  background: #fff9e9;
  border: 1px solid #dbbd81;
  box-shadow: 0 12px 50px #00181491;
  display: grid;
  grid-template: auto minmax(0, 1fr) auto auto / minmax(0, 1fr);
  overflow: hidden;
  container-type: size;
}
.chat-panel header, form, .chat-quick div { display: flex; align-items: center; }
header { padding-left: 15px; justify-content: space-between; background: #135549; color: #ffedbe; }
header button, form button { width: 40px; height: 38px; flex: none; }
ol, .chat-quick div { overflow: auto; overscroll-behavior: contain; }
ol { padding: 8px 13px; font-size: 14px; line-height: 1.55; }
li { overflow-wrap: anywhere; }
li + li { margin-top: 6px; }
li bdi { color: #865019; font-weight: 700; margin-right: .65em; }
li.mine bdi { color: #11735e; }
li span { unicode-bidi: isolate; }
.quiet { color: var(--muted); text-align: center; font-size: 13px; }
.chat-quick { grid-row: 3; border-top: 1px solid #dfcca6; padding: 3px 8px 0; }
.chat-quick div { gap: 3px; }
.chat-quick div:first-child button { font-size: 21px; flex: 1 0 34px; }
.chat-quick div + div { flex-wrap: wrap; gap: 5px; }
.chat-quick button { height: 36px; border-radius: 8px; }
.chat-quick div + div button {
  background: #f2e6c9;
  font-size: 13px;
  font-weight: 550;
  flex: 1 0 22%;
  white-space: nowrap;
}
form { grid-row: 4; padding: 7px; gap: 5px; }
input { width: 100%; height: 38px; border: 1px solid #d2be98; background: #fff; border-radius: 9px; padding: 0 9px; font-size: 16px; }
form button { border-radius: 9px; color: #fff7db; background: #12634f; }
form button:disabled { background: #788f83; }
form button[type=button] { display: none; color: var(--ink); background: none; width: 30px; }
.excess { color: var(--red); }
@container (max-height: 333px) or (max-width: 330px) {
  .chat-quick div + div { flex-wrap: nowrap; }
  .chat-quick div + div button { flex: none; padding-inline: 10px; }
}
@container (max-height: 242px) {
  .chat-panel header { display: none; }
  ol { grid-row: 2; padding: 4px 10px; }
  form button[type=button] { display: flex; }
  .chat-quick { display: flex; overflow: auto; gap: 5px; }
  .chat-quick div { overflow: visible; }
  .chat-quick div + div button { padding: 0 8px; }
}
@container (max-height: 132px) {
  .chat-quick { display: none; }
  form { padding: 3px; }
}
</style>
