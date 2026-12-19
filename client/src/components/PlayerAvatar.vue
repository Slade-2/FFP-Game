<script setup lang="ts">
defineProps<{ seat: number; viewer: number; name: string; readonly?: boolean }>();
</script>

<template>
  <i
    v-if="readonly"
    class="portrait"
    :class="['cat-' + seat, { 'self-avatar': viewer === seat }]"
    aria-hidden="true"
  />
  <button
    v-else
    type="button"
    :data-avatar="seat"
    :data-self-avatar="viewer === seat ? '' : undefined"
    class="portrait"
    :class="['cat-' + seat, { 'self-avatar': viewer === seat }]"
    :aria-label="viewer === seat ? '发送全屏表情' : '与' + name + '互动'"
    :title="viewer === seat ? '点击发送全屏表情' : name"
    data-no-tap-sfx
  />
</template>
