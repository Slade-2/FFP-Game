<script setup lang="ts">
import { computed } from 'vue';
import { WifiOff } from '@lucide/vue';
import type { PublicPlayer, Team } from '../types';
import PlayerAvatar from './PlayerAvatar.vue';

const props = defineProps<{
  player: PublicPlayer;
  count: number;
  current: boolean;
  rank: number;
  team: Team | null;
  ownSeat: number;
  readonly?: boolean;
}>();
const role = computed(() => {
  const team = props.team;
  if (!team) return '';
  const callerSide = (i: number) => i === team.callerSeat || i === team.teammateSeat;
  if (props.ownSeat < 0) return callerSide(props.player.seat) ? '甲' : '乙';
  return callerSide(props.player.seat) === callerSide(props.ownSeat) ? '友' : '敌';
});
</script>

<template>
  <div class="player-seat" :class="{ current, offline: !player.connected }">
    <div class="headshot">
      <PlayerAvatar :seat="player.seat" :viewer="ownSeat" :name="player.nickname" :readonly="readonly" />
      <b v-if="role" class="team" :class="{ enemy: role === '敌' }">{{ role }}</b>
      <WifiOff v-if="!player.connected" aria-label="离线" :size="18" />
    </div>
    <div class="seat-copy">
      <strong class="truncate" :title="player.nickname">{{ player.nickname }}</strong>
      <span><em v-if="rank">第{{ rank }}名</em><b v-else>{{ count }} 张</b><small>总分 {{ player.score }}</small></span>
    </div>
  </div>
</template>
