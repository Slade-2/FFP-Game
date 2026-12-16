<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { BookOpen, History, Trophy, WifiOff } from '@lucide/vue';
import Lobby from './components/Lobby.vue';
import TributeTable from './components/TributeTable.vue';
import GameTable from './components/GameTable.vue';
import HoldemTable from './components/HoldemTable.vue';
import HoldemResults from './components/HoldemResults.vue';
import PanelDialog from './components/PanelDialog.vue';
import Results from './components/Results.vue';
import { useGame } from './useGame';
import type { Panel } from './types';

const {
  room, game, holdem, standings, seat, token, nickname, invite, connected, pending, toast,
  enter, act, leave, notify, reconnect,
} = useGame();
const panel = ref<Panel | null>(null);
const playing = computed(() => room.value && (room.value.phase !== 'waiting' || !!standings.value) && seat.value !== null);
const busy = computed(() => !connected.value || pending.value);
const finishing = ref(false);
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
</script>

<template>
  <div class="app-shell" :class="{ playing }">
    <template v-if="playing && room && seat !== null">
      <template v-if="room.mode === 'holdem'">
        <HoldemResults
          v-if="standings" :result="standings" :room="room" :seat="seat" :busy="busy"
          @again="standings = null" @leave="leave" @records="panel = 'records'"
        />
        <HoldemTable
          v-else-if="holdem" :state="holdem" :room="room" :seat="seat" :busy="busy"
          @act="act" @panel="panel = $event" @notify="notify"
        />
      </template>
      <TributeTable
        v-else-if="room.phase === 'tribute' && game.tribute" :room="room" :seat="seat" :hand="game.hand"
        :state="game.tribute" :deadline="game.deadline" :busy="busy" @act="act" @panel="panel = $event"
      />
      <GameTable
        v-else-if="!game.result || finishing" :room="room" :seat="seat" :game="game" :busy="busy"
        @act="act" @panel="panel = $event" @notify="notify" @settle="finishing = false"
      />
      <Results
        v-else :room="room" :seat="seat" :result="game.result" :rematch="game.rematch"
        :busy="busy" :has-review="game.tribute?.stage === 'done'" @review="panel = 'review'"
        @vote="act('game:rematch', { vote: $event })" @leave="leave" @records="panel = 'records'"
      />
    </template>
    <template v-else>
      <header class="lobby-header">
        <div class="brand"><img src="/mark.svg" width="45" height="45" alt="" />
          <span>打花</span><small>FIND FRIENDS<br />POKER</small>
        </div>
        <nav aria-label="牌局菜单">
          <button @click="panel = 'leaderboard'"><Trophy />积分榜</button>
          <button @click="panel = 'records'"><History />对局记录</button>
          <button @click="panel = 'rules'"><BookOpen />玩法说明</button>
        </nav>
      </header>
      <Lobby
        v-model:nickname="nickname" :invite="invite" :room="room" :seat="seat" :busy="busy"
        :connected="connected" @enter="enter" @leave="leave" @act="act" @notify="notify"
      />
    </template>
    <PanelDialog
      v-if="panel" :panel="panel" :token="token" :seat="seat" :tribute="game.tribute" :mode="room?.mode"
      :players="game.result?.totals ?? room?.players ?? []" @close="panel = null" @leave="panel = null; leave()"
    />
    <div v-if="!connected" class="notice reconnect" role="status">
      <WifiOff :size="18" />正在连接牌桌…<button @click="reconnect">重试</button>
    </div>
    <Transition name="fade">
      <div v-if="toast && connected" class="notice" role="status">{{ toast }}</div>
    </Transition>
  </div>
</template>
