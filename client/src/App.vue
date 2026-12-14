<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { BookOpen, History, Trophy, WifiOff } from '@lucide/vue';
import Lobby from './components/Lobby.vue';
import GameTable from './components/GameTable.vue';
import PanelDialog from './components/PanelDialog.vue';
import Results from './components/Results.vue';
import { useGame } from './useGame';
import type { Panel } from './types';

const {
  room, game, seat, token, nickname, invite, connected, pending, toast,
  enter, act, leave, notify, reconnect,
} = useGame();
const panel = ref<Panel | null>(null);
const playing = computed(() => room.value && room.value.phase !== 'waiting' && seat.value !== null);
const busy = computed(() => !connected.value || pending.value);
watch(() => game.result, () => { panel.value = null; });
watch(playing, () => { panel.value = null; });
</script>

<template>
  <div class="app-shell" :class="{ playing }">
    <template v-if="playing && room && seat !== null">
      <GameTable
        v-if="!game.result" :room="room" :seat="seat" :game="game" :busy="busy"
        @act="act" @panel="panel = $event" @notify="notify"
      />
      <Results
        v-else :room="room" :seat="seat" :result="game.result" :rematch="game.rematch"
        :busy="busy" @vote="act('game:rematch', { vote: $event })" @leave="leave" @records="panel = 'records'"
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
      v-if="panel" :panel="panel" :token="token" @close="panel = null"
      @leave="panel = null; leave()"
    />
    <div v-if="!connected" class="notice reconnect" role="status">
      <WifiOff :size="18" />正在连接牌桌…<button @click="reconnect">重试</button>
    </div>
    <Transition name="fade">
      <div v-if="toast && connected" class="notice" role="status">{{ toast }}</div>
    </Transition>
  </div>
</template>
