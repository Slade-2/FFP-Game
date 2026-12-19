<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { History, Settings, Trophy, WifiOff } from '@lucide/vue';
import Lobby from './components/Lobby.vue';
import TributeTable from './components/TributeTable.vue';
import GameTable from './components/GameTable.vue';
import HoldemTable from './components/HoldemTable.vue';
import HoldemResults from './components/HoldemResults.vue';
import PanelDialog from './components/PanelDialog.vue';
import ReplayViewer from './components/ReplayViewer.vue';
import Results from './components/Results.vue';
import ChatDanmaku from './components/ChatDanmaku.vue';
import EmoteLayer from './components/EmoteLayer.vue';
import InteractionLayer from './components/InteractionLayer.vue';
import { audioEngine } from './audio';
import { classifyGameOutcome, getPlayEffect } from './experience';
import { usePreferences } from './preferences';
import { useGame } from './useGame';
import type { Panel } from './types';

const { prefs } = usePreferences();
const {
  room, game, holdem, standings, seat, token, nickname, invite, connected, pending, toast,
  emoteCooldownUntil, liveHoldem, holdemFinishedAt, replayStatus, replayStatusWaiting, liveGameStartSeq,
  clearReplayStatus, subscribeLive, enter, sit, act, interact, sendEmote, leave, notify, reconnect,
} = useGame();
const panel = ref<Panel | null>(null);
const activeReplayId = ref<string | null>(null);
const replayRefreshKey = ref(0);
let replayReturnFocus: HTMLElement | null = null;
const interactions = ref<InstanceType<typeof InteractionLayer>>();
const emotes = ref<InstanceType<typeof EmoteLayer>>();
const playing = computed(() => room.value && (room.value.phase !== 'waiting' || !!standings.value) && seat.value !== null);
const busy = computed(() => !connected.value || pending.value);
const finishing = ref(false);
const dealStamp = ref(0);
const tributeFreshStamp = ref(0);
let outcomeTimer = 0;

function openReplay(replayId: string) {
  if (!token.value) {
    notify('请先完成身份验证后再查看回放');
    return;
  }
  replayReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  activeReplayId.value = replayId;
}

function closeReplay() {
  activeReplayId.value = null;
  const target = replayReturnFocus;
  replayReturnFocus = null;
  void nextTick(() => {
    if (target && target.isConnected) target.focus();
  });
}

function onReplayUnauthorized() {
  closeReplay();
  notify('登录身份已变更或失效，已退出回放');
}

function onReplayNotFound(replayId: string) {
  replayRefreshKey.value++;
  if (replayStatus.value?.replayId === replayId) {
    replayStatus.value = { ...replayStatus.value, replayId: null };
  }
}

function onShellClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  const button = target?.closest('button');
  if (button?.hasAttribute('data-self-avatar')) {
    interactions.value?.close();
    void emotes.value?.pick(button);
    return;
  }
  if (button?.hasAttribute('data-avatar')) {
    emotes.value?.close();
    void interactions.value?.pick(button);
    return;
  }
  if (!button || button.disabled || button.hasAttribute('data-no-tap-sfx')) return;
  audioEngine.unlockFromGesture();
  audioEngine.play('uiTap');
}

watch(
  () => [prefs.sfx, prefs.bgm] as const,
  ([sfx, bgm]) => audioEngine.setPreferences({ sfx, bgm }),
);

let unsubscribeLive: (() => void) | null = null;
onMounted(() => {
  audioEngine.init(prefs);
  unsubscribeLive = subscribeLive(event => {
    switch (event.kind) {
      case 'deal':
        dealStamp.value = Date.now();
        audioEngine.play('deal');
        break;
      case 'play':
        audioEngine.playForType(event.play.type);
        break;
      case 'pass':
        audioEngine.play('pass');
        break;
      case 'call-request':
        audioEngine.play('myTurn');
        break;
      case 'call-result':
        audioEngine.play('callCard');
        break;
      case 'team-reveal':
        audioEngine.play('teamReveal');
        break;
      case 'my-turn':
        audioEngine.play('myTurn');
        break;
      case 'tribute':
        if (event.fresh && event.state.stage === 'give') {
          tributeFreshStamp.value = Date.now();
          audioEngine.play('tributeExchange');
        }
        break;
      case 'game-over': {
        window.clearTimeout(outcomeTimer);
        const mySeat = seat.value;
        if (mySeat !== null && mySeat >= 0) {
          const outcome = classifyGameOutcome(event.result, mySeat);
          const delay = getPlayEffect(event.result.lastPlay?.type).isBig ? 520 : 280;
          outcomeTimer = window.setTimeout(() => {
            if (outcome === 'win') audioEngine.play('win');
            else if (outcome === 'lose') audioEngine.play('lose');
          }, delay);
        }
        break;
      }
      case 'holdem-over':
        if (event.isChampion) audioEngine.play('champion');
        else audioEngine.play(event.won ? 'win' : 'lose');
        break;
    }
  });
});

onUnmounted(() => {
  window.clearTimeout(outcomeTimer);
  unsubscribeLive?.();
  audioEngine.dispose();
});

watch(() => game.result, (result, _, onCleanup) => {
  panel.value = null;
  // 只有现场收官才停留在牌桌，重连已结算的牌局直接显示结果。
  finishing.value = Boolean(result?.lastPlay && game.turn);
  if (finishing.value) {
    const timer = window.setTimeout(() => { finishing.value = false; }, 2400);
    onCleanup(() => window.clearTimeout(timer));
  }
});
watch([playing, standings], () => { panel.value = null; });
watch(liveGameStartSeq, () => {
  if (activeReplayId.value) {
    activeReplayId.value = null;
    replayReturnFocus = null;
    panel.value = null;
    notify('原房间已开始新局，已切回牌桌');
  }
});
watch(token, value => {
  if (activeReplayId.value) {
    activeReplayId.value = null;
    replayReturnFocus = null;
  }
  if (!value || panel.value === 'records') panel.value = null;
});
</script>

<template>
  <div class="app-shell" :class="{ playing }" @click="onShellClick">
    <template v-if="playing && room && seat !== null">
      <template v-if="room.mode === 'holdem'">
        <HoldemResults
          v-if="standings" :result="standings" :room="room" :seat="seat" :busy="busy"
          :finished-at="holdemFinishedAt" :replay-status="replayStatus" :replay-waiting="replayStatusWaiting"
          @again="standings = null; clearReplayStatus()" @sit="sit"
          @leave="leave" @records="panel = 'records'" @panel="panel = $event" @replay="openReplay"
        />
        <HoldemTable
          v-else-if="holdem" :state="holdem" :room="room" :seat="seat" :busy="busy" :live="liveHoldem"
          @act="act" @panel="panel = $event" @notify="notify"
        />
      </template>
      <TributeTable
        v-else-if="room.phase === 'tribute' && game.tribute" :room="room" :seat="seat" :hand="game.hand"
        :state="game.tribute" :deadline="game.deadline" :busy="busy" :fresh-stamp="tributeFreshStamp"
        @act="act" @panel="panel = $event"
      />
      <GameTable
        v-else-if="!game.result || finishing" :room="room" :seat="seat" :game="game" :busy="busy"
        :deal-stamp="dealStamp" :subscribe-live="subscribeLive"
        @act="act" @panel="panel = $event" @notify="notify" @settle="finishing = false"
      />
      <Results
        v-else :room="room" :seat="seat" :result="game.result" :rematch="game.rematch" :call="game.call"
        :busy="busy" :has-review="seat >= 0 && game.tribute?.stage === 'done'"
        :replay-status="replayStatus" :replay-waiting="replayStatusWaiting"
        @review="panel = 'review'" @replay="openReplay"
        @vote="act('game:rematch', { vote: $event })" @sit="sit" @leave="leave" @records="panel = 'records'"
        @panel="panel = $event"
      />
    </template>
    <template v-else>
      <header class="lobby-header">
        <div class="brand"><img src="/mark.svg" width="45" height="45" alt="" />
          <span>打花</span><small>FIND FRIENDS<br />POKER</small>
        </div>
        <nav aria-label="牌局菜单">
          <button @click="panel = 'leaderboard'"><Trophy />积分榜</button>
          <button @click="panel = 'records'"><History />我的战绩</button>
          <button @click="panel = 'settings'"><Settings />设置</button>
        </nav>
      </header>
      <Lobby
        v-model:nickname="nickname" :invite="invite" :room="room" :seat="seat" :busy="busy"
        :connected="connected" @enter="enter" @sit="sit" @leave="leave" @act="act" @notify="notify"
      />
    </template>
    <ChatDanmaku v-if="room" :key="room.roomId" :seat="seat" :subscribe-live="subscribeLive" />
    <InteractionLayer v-if="room && room.phase !== 'waiting' && room.phase !== 'over'" ref="interactions"
      :key="room.roomId" :room="room" :subscribe-live="subscribeLive" @toss="interact" />
    <EmoteLayer v-if="room && room.phase !== 'waiting' && room.phase !== 'over' && seat !== null" ref="emotes"
      :key="room.roomId" :room="room" :seat="seat" :cooldown-until="emoteCooldownUntil"
      :subscribe-live="subscribeLive" @send="sendEmote" />
    <PanelDialog
      v-if="panel" :panel="panel" :token="token" :seat="seat" :tribute="seat !== null && seat < 0 ? null : game.tribute" :mode="room?.mode"
      :replay-refresh-key="replayRefreshKey"
      @panel="panel = $event" @open-replay="openReplay"
      :players="game.result?.totals ?? room?.players ?? []" @close="panel = null" @leave="panel = null; leave()"
    />
    <ReplayViewer
      v-if="activeReplayId"
      :replay-id="activeReplayId"
      :token="token"
      @close="closeReplay"
      @unauthorized="onReplayUnauthorized"
      @not-found="onReplayNotFound"
    />
    <div v-if="!connected" class="notice reconnect" role="status">
      <WifiOff :size="18" />正在连接牌桌…<button @click="reconnect">重试</button>
    </div>
    <Transition name="fade">
      <div v-if="toast && connected" class="notice" role="status">{{ toast }}</div>
    </Transition>
  </div>
</template>
