<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ArrowLeft, ArrowRight, Bot, Check, Copy, Hash, Plus, UserRound } from '@lucide/vue';
import { modeNames } from '../cards';
import { entry } from '../socket';
import type { GameMode, RoomState } from '../types';

const props = defineProps<{
  invite: string;
  room: RoomState | null;
  seat: number | null;
  busy: boolean;
  connected: boolean;
}>();
const nickname = defineModel<string>('nickname', { required: true });
const emit = defineEmits<{
  enter: [data: { mode: GameMode; withBots: boolean } | { roomId: string }];
  act: [event: string, data?: object];
  leave: [];
  notify: [message: string];
}>();
const modes = [
  { key: 'dahua', title: '打花', subtitle: '个人战', suits: ['♠'] },
  { key: 'dapengyou', title: '积分', subtitle: '打朋友', suits: ['♣', '♥'] },
  { key: 'tribute', title: '贡牌', subtitle: '打朋友', suits: ['♠', '♦'] },
] as const;
const mode = ref<GameMode>('dahua');
const withBots = ref(false);
const code = ref(props.invite);
const nameInput = ref<HTMLInputElement>();
const codeInput = ref<HTMLInputElement>();
const fallback = ref('');
const seats = computed(() => [0, 1, 2, 3].map(i => props.room?.players.find(p => p.seat === i)));
const ready = computed(() => props.seat !== null && seats.value[props.seat]?.ready);
const practice = computed(() => entry === 'test' || seats.value.some(p => p?.isBot));

watch(() => props.room?.roomId, () => {
  code.value = '';
  fallback.value = '';
});

function submit(join: boolean) {
  if (props.busy) return;
  if (!nickname.value.trim()) {
    nameInput.value?.focus();
    return emit('notify', '请先输入昵称');
  }
  if (join && !/^\d{4}$/.test(code.value)) {
    codeInput.value?.focus();
    return emit('notify', '请输入 4 位房号');
  }
  emit('enter', join ? { roomId: code.value } : { mode: mode.value, withBots: withBots.value });
}

async function copyLink() {
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set('room', props.room!.roomId);
  try {
    await navigator.clipboard.writeText(url.href);
    emit('notify', '房间链接已复制');
  } catch {
    fallback.value = url.href;
  }
}
</script>

<template>
  <main class="lobby" :class="{ waiting: room }">
    <picture class="artwork" aria-hidden="true">
      <source media="(max-width: 700px), (max-height: 550px)" srcset="../art/lucky-cat-small.webp" />
      <img src="../art/lucky-cat.webp" alt="" fetchpriority="high" />
    </picture>
    <div class="desk">
      <section v-if="!room" class="paper entry-panel">
        <div class="headline">
          <i aria-hidden="true">♠</i>
          <h1>好友牌局</h1>
          <i aria-hidden="true">♥</i>
        </div>
        <div class="field">
          <label for="nickname">我的昵称</label>
          <div class="input-wrap">
            <UserRound />
            <input
              id="nickname" ref="nameInput" v-model="nickname" maxlength="12" autocomplete="nickname"
              aria-label="我的昵称" placeholder="输入你的昵称" @keydown.enter="!$event.isComposing && submit(Boolean(code))"
            />
          </div>
        </div>
        <fieldset class="modes">
          <legend>选择玩法</legend>
          <div class="mode-picker">
            <button
              v-for="item in modes" :key="item.key" :aria-label="item.key === 'dahua' ? undefined : modeNames[item.key]" :aria-pressed="mode === item.key"
              :class="{ chosen: mode === item.key }" @click="mode = item.key"
            >
              <span class="mini-deck" aria-hidden="true">
                <i v-for="suit in item.suits" :key="suit">{{ suit }}</i>
              </span>
              <span><strong>{{ item.title }}</strong><small>{{ item.subtitle }}</small></span>
              <Check v-if="mode === item.key" class="picked" :size="16" :stroke-width="3" />
            </button>
          </div>
        </fieldset>
        <label v-if="entry === 'test'" class="test-toggle">
          <input v-model="withBots" type="checkbox" /> 加入 3 个机器人
        </label>
        <button class="primary create" :disabled="busy" @click="submit(false)">
          <Plus :size="21" />创建房间
        </button>
        <div class="divider">或加入好友房间</div>
        <form class="join" @submit.prevent="submit(true)">
          <div class="input-wrap">
            <Hash />
            <input
              ref="codeInput" v-model="code" aria-label="房号" inputmode="numeric" maxlength="4"
              placeholder="输入 4 位房号" autocomplete="off" enterkeyhint="go"
            />
          </div>
          <button class="secondary" :disabled="busy">加入<ArrowRight :size="18" /></button>
        </form>
      </section>

      <section v-else class="paper room-panel">
        <div class="room-top">
          <button class="back" aria-label="返回大厅" @click="emit('leave')"><ArrowLeft /></button>
          <span>{{ modeNames[room.mode] }} · {{ room.players.length }}/4 人</span>
        </div>
        <h1>房间 <b>{{ room.roomId }}</b></h1>
        <button class="copy" @click="copyLink"><Copy :size="16" />复制邀请链接</button>
        <input
          v-if="fallback" class="share" readonly aria-label="长按复制邀请链接" :value="fallback"
          @focus="($event.target as HTMLInputElement).select()"
        />
        <ul class="guests">
          <li v-for="(player, i) in seats" :key="i">
            <template v-if="player">
              <i class="portrait" :class="'cat-' + i" />
              <strong class="truncate">{{ player.nickname }}</strong>
              <small v-if="i === seat" class="me">我</small>
              <span :class="{ ready: player.connected && player.ready }">
                {{ !player.connected ? '离线' : player.ready ? '已准备' : '未准备' }}
              </span>
            </template>
            <template v-else>
              <i class="unoccupied"><UserRound :size="18" /></i>
              <span>等待入座</span>
              <button :disabled="busy" @click="emit('act', 'room:add-bot')"><Bot :size="17" />添加机器人</button>
            </template>
          </li>
        </ul>
        <button class="primary" :class="{ prepared: ready }" :disabled="busy" @click="emit('act', 'room:ready', { ready: !ready })">
          <Check v-if="!ready" :size="20" />{{ ready ? '取消准备' : '准备' }}
        </button>
        <p>{{ practice ? '四人准备后开局 · 本局不计入总分' : '四人全部准备后自动开局' }}</p>
      </section>
      <small class="connection" :class="{ online: connected }">
        {{ entry === 'test' ? '测试房 · ' : '' }}{{ connected ? '已连接' : '连接中' }}
      </small>
    </div>
  </main>
</template>
