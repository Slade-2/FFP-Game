<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Card } from '../types';
import { cardKey, RANK_LABELS, SUIT_LABELS, SUIT_NAMES } from '../cards';
import Countdown from './Countdown.vue';
import CardView from './CardView.vue';

const props = defineProps<{ hand: Card[]; deadline: number | null; busy: boolean }>();
defineEmits<{ call: [card: Card] }>();
const choice = ref({ r: 0, s: 1 });
const solo = computed(() => props.hand.some(card => cardKey(card) === cardKey(choice.value)));

function selectRank(rank: number) {
  choice.value.r = rank;
  if (rank === 0 && choice.value.s === 0) choice.value.s = 1;
}
</script>

<template>
  <section class="call-panel paper" aria-label="叫牌">
    <div class="call-heading">
      <h2>叫一张牌</h2><small>不能叫 ♦4</small>
      <Countdown v-if="deadline" :deadline="deadline" />
    </div>
    <div class="rank-picker">
      <button
        v-for="(_, i) in 7" :key="i" :aria-pressed="choice.r === i" @click="selectRank(i)"
      >{{ RANK_LABELS[i] }}</button>
    </div>
    <div class="suit-picker">
      <button
        v-for="(suit, i) in SUIT_LABELS" :key="i" :class="{ red: i % 2 === 0 }"
        :disabled="choice.r === 0 && i === 0"
        :aria-label="SUIT_NAMES[i]" :aria-pressed="choice.s === i" @click="choice.s = i"
      >{{ suit }}</button>
    </div>
    <div class="call-submit">
      <CardView :card="choice" />
      <span aria-live="polite">{{ solo ? '持有此牌，将独打' : '持牌者是你的队友' }}</span>
      <button class="primary" :disabled="busy" @click="$emit('call', { ...choice })">确认叫牌</button>
    </div>
  </section>
</template>
