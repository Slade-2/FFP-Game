<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ArrowLeft, ArrowRight, Bot, Check, Copy, Eye, Hash, MinusCircle, Plus, UserRound } from '@lucide/vue';
import { modeNames } from '../cards';
import { entry } from '../socket';
import type { GameMode, RoomState } from '../types';
import RoomChat from './RoomChat.vue';

const props = defineProps<{
  invite: string;
  room: RoomState | null;
  seat: number | null;
  busy: boolean;
  connected: boolean;
}>();
const nickname = defineModel<string>('nickname', { required: true });
const emit = defineEmits<{
  enter: [data: { mode: GameMode; withBots: boolean } | { roomId: string; spectator?: boolean }];
  sit: [];
  act: [event: string, data?: object];
  leave: [];
  notify: [message: string];
}>();
const modes = [
  { key: 'dahua', title: '打花', subtitle: '个人战', suits: ['♠'] },
  { key: 'dapengyou', title: '积分', subtitle: '打朋友', suits: ['♣', '♥'] },
  { key: 'tribute', title: '贡牌', subtitle: '打朋友', suits: ['♠', '♦'] },
  { key: 'holdem', title: '德州扑克', subtitle: '锦标赛', suits: ['♠', '♥'] },
] as const;
const mode = ref<GameMode>('dahua');
const withBots = ref(false);
const code = ref(props.invite);
const nameInput = ref<HTMLInputElement>();
const codeInput = ref<HTMLInputElement>();
const fallback = ref('');
const holdem = computed(() => props.room?.mode === 'holdem');
const seats = computed(() => Array.from({ length: holdem.value ? 6 : 4 }, (_, i) => props.room?.players.find(p => p.seat === i)));
const online = computed(() => seats.value.filter(p => p?.connected).length);
const watching = computed(() => props.seat !== null && props.seat < 0);
const hosting = computed(() => !watching.value && props.seat === props.room?.hostSeat);
const ready = computed(() => props.seat !== null && seats.value[props.seat]?.ready);
const practice = computed(() => entry === 'test' || (holdem.value
  ? seats.value.filter(p => p?.connected && !p.isBot).length < 2 : seats.value.some(p => p?.isBot)));

watch(() => props.room?.roomId, () => {
  code.value = '';
  fallback.value = '';
});

function submit(join: boolean, spectator = false) {
  if (props.busy) return;
  if (!nickname.value.trim()) {
    nameInput.value?.focus();
    return emit('notify', '请先输入昵称');
  }
  if (join && !/^\d{4}$/.test(code.value)) {
    codeInput.value?.focus();
    return emit('notify', '请输入 4 位房号');
  }
  emit('enter', join ? { roomId: code.value, spectator } : { mode: mode.value, withBots: mode.value !== 'holdem' && withBots.value });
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
              v-for="item in modes" :key="item.key" :aria-pressed="mode === item.key"
              :aria-label="item.key === 'dapengyou' || item.key === 'tribute' ? modeNames[item.key] : undefined"
              :class="{ chosen: mode === item.key, poker: item.key === 'holdem' }" @click="mode = item.key"
            >
              <span class="mini-deck" aria-hidden="true">
                <i v-for="suit in item.suits" :key="suit">{{ suit }}</i>
              </span>
              <span><strong>{{ item.title }}</strong><small>{{ item.subtitle }}</small></span>
              <Check v-if="mode === item.key" class="picked" :size="16" :stroke-width="3" />
            </button>
          </div>
        </fieldset>
        <label v-if="entry === 'test' && mode !== 'holdem'" class="test-toggle">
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
          <button type="button" class="watch-button" :disabled="busy" @click="submit(true, true)"><Eye :size="17" />观战</button>
        </form>
      </section>

      <section v-else class="paper room-panel" :class="{ tournament: holdem }">
        <div class="room-top">
          <button class="back" aria-label="返回大厅" @click="emit('leave')"><ArrowLeft /></button>
          <span>{{ modeNames[room.mode] }} · {{ room.players.length }}/{{ seats.length }} 人</span>
          <RoomChat :seat="seat" />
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
              <template v-if="holdem && player.isBot">
                <span class="bot-label"><Bot :size="16" />机器人</span>
                <button v-if="hosting" class="remove-bot" :aria-label="'移除机器人' + player.nickname"
                  :disabled="busy" @click="emit('act', 'holdem:remove-bot', { seat: i })"><MinusCircle :size="18" /></button>
              </template>
              <span v-else-if="holdem" :class="{ ready: player.connected }">
                {{ !player.connected ? '离线' : i === room.hostSeat ? '房主' : '已入座' }}
              </span>
              <span v-else :class="{ ready: player.connected && player.ready }">
                {{ !player.connected ? '离线' : player.ready ? '已准备' : '未准备' }}
              </span>
            </template>
            <template v-else>
              <i class="unoccupied"><UserRound :size="18" /></i>
              <span>等待入座</span>
              <button v-if="!watching && (!holdem || hosting)" :disabled="busy" @click="emit('act', holdem ? 'holdem:add-bot' : 'room:add-bot')">
                <Bot :size="17" />添加机器人
              </button>
            </template>
          </li>
        </ul>
        <template v-if="watching">
          <button class="primary" data-chat-stop :disabled="busy || room.players.length >= seats.length" @click="emit('sit')">
            {{ room.players.length >= seats.length ? '观战中 · 暂无空位' : '入座参加下一局' }}
          </button>
          <p>观战中 · 可聊天，不占座位</p>
        </template>
        <template v-else-if="holdem">
          <button class="primary" data-chat-stop :disabled="busy || seat !== room.hostSeat || online < 2" @click="emit('act', 'holdem:start')">
            {{ seat === room.hostSeat ? '开始比赛' : '等待房主开赛' }} · {{ online }} 人在线
          </button>
          <p>2–6 人 · 每人 1500 筹码 · {{ practice ? '本局不计入总分' : '仅按真人名次计分' }}</p>
        </template>
        <template v-else>
          <button class="primary" data-chat-stop :class="{ prepared: ready }" :disabled="busy" @click="emit('act', 'room:ready', { ready: !ready })">
            <Check v-if="!ready" :size="20" />{{ ready ? '取消准备' : '准备' }}
          </button>
          <p>{{ practice ? '四人准备后开局 · 本局不计入总分' : '四人全部准备后自动开局' }}</p>
        </template>
      </section>
      <small class="connection" :class="{ online: connected }">
        {{ entry === 'test' ? '测试房 · ' : '' }}{{ connected ? '已连接' : '连接中' }}
      </small>
    </div>
  </main>
</template>

<style scoped>
.join { grid-template-columns: minmax(0, 1fr) 23% 22%; gap: 8px; }
.watch-button { gap: 4px; border-radius: 12px; color: #145e4d; border: 1px solid #a4bda7; font-weight: 650; }
.guests .bot-label { margin-left: auto; color: #884811; display: inline-flex; gap: 3px; align-items: center; flex: none; }
.guests li .remove-bot { min-width: 32px; margin-left: 0; color: var(--red); }
@media (max-width: 390px), (max-height: 635px) and (orientation: landscape) {
  .join .input-wrap { padding-inline: 8px; gap: 3px; }
  .join { gap: 5px; }
  .join svg { display: none; }
  .join input { font-size: 14px; }
  .tournament .guests li { gap: 5px; }
  .tournament .guests button { font-size: 12px; gap: 3px; }
}
@media (max-height: 635px) and (orientation: landscape) {
  .tournament .guests :is(.unoccupied + span, .bot-label svg) { display: none; }
  .tournament .guests .remove-bot { min-width: 24px; }
}
</style>
