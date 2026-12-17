<script setup lang="ts">
defineProps<{ seat: number; viewer: number; name: string }>();
</script>

<template>
  <component
    :is="viewer === seat ? 'i' : 'button'" :data-avatar="seat" class="portrait" :class="'cat-' + seat"
    :aria-label="viewer === seat ? undefined : '与' + name + '互动'" :title="name"
    data-no-tap-sfx
  />
</template>
