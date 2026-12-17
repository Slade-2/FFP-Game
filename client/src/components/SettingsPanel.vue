<script setup lang="ts">
import { BookOpen, ChevronRight, Music, Sparkles, Volume2 } from '@lucide/vue';
import { audioEngine } from '../audio';
import { usePreferences } from '../preferences';

defineEmits<{ rules: [] }>();
const { prefs, reducedMotion, setPreference } = usePreferences();
const bgmStatus = audioEngine.bgmStatus;

function toggleAnimations() {
  audioEngine.unlockFromGesture();
  setPreference('animations', !prefs.animations);
  audioEngine.play('uiTap');
}

function toggleSfx() {
  audioEngine.unlockFromGesture();
  const next = !prefs.sfx;
  setPreference('sfx', next);
  audioEngine.setPreferences(prefs);
  if (next) audioEngine.play('myTurn');
}

function toggleBgm() {
  audioEngine.unlockFromGesture();
  const next = !prefs.bgm;
  setPreference('bgm', next);
  audioEngine.setPreferences(prefs);
  if (prefs.sfx) audioEngine.play('uiTap');
}
</script>

<template>
  <div class="settings-list">
    <div class="setting-row">
      <div class="setting-icon"><Sparkles :size="20" /></div>
      <div class="setting-copy">
        <strong>对局与出牌动画</strong>
        <small v-if="reducedMotion">系统已开启减少动态效果，动画已自动停用</small>
        <small v-else>出牌、聊天弹幕、筹码与结算动效</small>
      </div>
      <button
        type="button"
        role="switch"
        class="toggle-switch"
        :aria-checked="prefs.animations"
        aria-label="对局与出牌动画"
        data-no-tap-sfx
        @click="toggleAnimations"
      >
        <span />
      </button>
    </div>

    <div class="setting-row">
      <div class="setting-icon"><Volume2 :size="20" /></div>
      <div class="setting-copy">
        <strong>对局音效</strong>
        <small>出牌、过牌、行动提醒、下注与结算提示音</small>
      </div>
      <button
        type="button"
        role="switch"
        class="toggle-switch"
        :aria-checked="prefs.sfx"
        aria-label="对局音效"
        data-no-tap-sfx
        @click="toggleSfx"
      >
        <span />
      </button>
    </div>

    <div class="setting-row">
      <div class="setting-icon"><Music :size="20" /></div>
      <div class="setting-copy">
        <strong>背景音乐</strong>
        <small v-if="prefs.bgm && bgmStatus === 'loading'">正在加载牌桌伴奏…</small>
        <small v-else-if="prefs.bgm && bgmStatus === 'error'">伴奏加载失败，请稍后重试</small>
        <small v-else>轻柔国风循环伴奏，开启时按需加载</small>
      </div>
      <button
        type="button"
        role="switch"
        class="toggle-switch"
        :aria-checked="prefs.bgm"
        aria-label="背景音乐"
        data-no-tap-sfx
        @click="toggleBgm"
      >
        <span />
      </button>
    </div>
    <button type="button" class="setting-row rules-link" @click="$emit('rules')">
      <span class="setting-icon"><BookOpen :size="20" /></span>
      <strong>玩法说明</strong>
      <ChevronRight :size="19" />
    </button>
  </div>
</template>

<style scoped>
.settings-list {
  display: grid;
  gap: 2px;
}

.setting-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 4px;
}

.setting-row + .setting-row {
  border-top: 1px solid #e1d0b0;
}

.rules-link strong { margin-right: auto; font-weight: 650; }
.rules-link > svg { color: var(--muted); margin-right: 14px; }

.setting-icon {
  flex: none;
  width: 38px;
  height: 38px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  background: #f2e4c2;
  color: #9e421d;
  border: 1px solid #d5ba86;
}

.setting-copy {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 2px;
}

.setting-copy strong {
  font-size: 16px;
  font-weight: 650;
  color: var(--ink);
}

.setting-copy small {
  font-size: 12.5px;
  line-height: 1.4;
  color: var(--muted);
}

.toggle-switch {
  flex: none;
  position: relative;
  width: 50px;
  height: 30px;
  border-radius: 999px;
  background: #cbbba0;
  border: 1px solid #b5a17f;
  padding: 2px;
  justify-content: flex-start;
  transition: background-color .18s, border-color .18s;
}

.toggle-switch span {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: #fffdf6;
  box-shadow: 0 2px 4px #1f190e38;
  transition: transform .18s cubic-bezier(.22, .85, .3, 1.1);
}

.toggle-switch[aria-checked="true"] {
  background: linear-gradient(135deg, #d3462c, #ae2b1c);
  border-color: #8b2014;
}

.toggle-switch[aria-checked="true"] span {
  transform: translateX(20px);
}

.toggle-switch:not(:disabled):active {
  transform: none;
}
</style>
