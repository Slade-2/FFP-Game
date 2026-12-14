<script setup lang="ts">
import { cardName, isRed, RANK_LABELS } from '../cards';
import type { Card } from '../types';

defineProps<{ card: Card }>();

const paths = [
  'M12 0 22 12 12 24 2 12Z',
  'M9 10A5.5 5.5 0 1 1 15 10A5.6 5.6 0 1 1 13 18Q13 21 17 24H7Q11 21 11 18A5.6 5.6 0 1 1 9 10Z',
  'M12 23C10 20 1 14 1 7.5C1 1 9 -1 12 5C15 -1 23 1 23 7.5C23 14 14 20 12 23Z',
  'M12 0C10 4 1 9 1 14Q2 23 11 18Q11 21 7 24H17Q13 21 13 18Q22 23 23 14C23 9 14 4 12 0Z',
];
</script>
<template>
  <span class="face" :class="{ red: isRed(card), ten: card.r === 6 }" role="img" :aria-label="cardName(card)">
    <span class="index">
      <b>{{ RANK_LABELS[card.r] }}</b>
      <svg viewBox="0 0 24 24"><path :d="paths[card.s]" /></svg>
    </span>
    <svg class="pip" viewBox="0 0 24 24"><path :d="paths[card.s]" /></svg>
  </span>
</template>
