<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue';

const props = defineProps<{ deadline: number }>();
const seconds = ref(0);
let timer: number;
function update() {
  window.clearTimeout(timer);
  const remaining = props.deadline - Date.now();
  seconds.value = Math.max(0, Math.ceil(remaining / 1000));
  if (seconds.value) timer = window.setTimeout(update, remaining - (seconds.value - 1) * 1000 + 1);
}
watch(() => props.deadline, update, { immediate: true });
onUnmounted(() => window.clearTimeout(timer));
</script>

<template>
  <span class="countdown" :class="{ urgent: seconds <= 5 }">{{ seconds }}s</span>
</template>
