<script setup lang="ts">
import { inject, ref, watch } from 'vue';
import { BookOpen, ChevronRight, Copy, Music, Smartphone, Sparkles, Volume2 } from '@lucide/vue';
import { audioEngine } from '../audio';
import { usePreferences } from '../preferences';
import { identityKey } from '../useGame';

const props = defineProps<{ token: string; inRoom: boolean }>();
defineEmits<{ rules: [] }>();
const { prefs, reducedMotion, setPreference } = usePreferences();
const bgmStatus = audioEngine.bgmStatus;
const identity = inject(identityKey)!;
const issued = ref('');
const expiry = ref('');
const code = ref('');
const message = ref('');
const failed = ref(false);
const working = ref(false);
let recovering = false;
watch(() => props.token, token => {
  issued.value = '';
  if (token && recovering) {
    recovering = false;
    code.value = '';
    failed.value = false;
    message.value = '已在重连后确认接管成功，积分和战绩已恢复';
  }
});

async function transfer(receive: boolean) {
  if (working.value) return;
  working.value = true;
  recovering = false;
  message.value = '';
  failed.value = false;
  try {
    const reply = await (receive ? identity.bind(code.value) : identity.issue());
    if (!reply.ok) {
      recovering = receive && !!reply.transient;
      failed.value = true;
      message.value = reply.error;
    } else if (reply.code && reply.expiresAt) {
      issued.value = reply.code;
      expiry.value = new Date(reply.expiresAt).toLocaleTimeString('zh-CN', { hour12: false });
    } else {
      code.value = issued.value = '';
      message.value = '已接管「' + reply.nickname + '」的身份、积分和战绩';
    }
  } catch {
    failed.value = true;
    message.value = '浏览器未能保存凭证，请检查存储权限';
  } finally {
    working.value = false;
  }
}

async function copyCode() {
  failed.value = false;
  try {
    await navigator.clipboard.writeText(issued.value);
    message.value = '迁移码已复制';
  } catch {
    message.value = '请长按迁移码复制';
  }
}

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
        <small v-else>出牌、头像互动与全屏表情、聊天弹幕、筹码与结算动效</small>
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
        <small>出牌、过牌、头像互动与表情、行动提醒、下注与结算提示音</small>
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
    <details class="migration">
      <summary class="setting-row"><span class="setting-icon"><Smartphone :size="20" /></span>身份迁移</summary>
      <p>迁移码 10 分钟内可用一次，重新生成会让上个码失效。仅在自己的新设备上输入，请勿转发。</p>
      <button v-if="token" class="secondary" :disabled="working" @click="transfer(false)">
        {{ issued ? '重新生成' : '生成迁移码' }}
      </button>
      <p v-else>首次入座后可生成本机迁移码。</p>
      <div v-if="issued" class="issued">
        <strong>{{ issued }}</strong>
        <button aria-label="复制迁移码" @click="copyCode"><Copy :size="18" /></button>
        <small>{{ expiry }} 前有效</small>
      </div>
      <p v-if="inRoom">如要接管其他设备的身份，请先返回大厅。</p>
      <form v-else @submit.prevent="transfer(true)">
        <label for="migration-code">在这台设备接管身份</label>
        <p>成功后旧设备将退出。{{ token ? '本机身份会被替换，若需保留，请先另存本机迁移码。' : '' }}</p>
        <div class="input-wrap">
          <input id="migration-code" v-model="code" autocomplete="off" autocapitalize="characters"
            :spellcheck="false" maxlength="32" placeholder="输入原设备的迁移码" />
        </div>
        <button class="primary" :disabled="working || !code.trim()">接管身份</button>
      </form>
      <p v-if="message" role="status" :class="{ failed }">{{ message }}</p>
    </details>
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
.migration { border-top: 1px solid #e1d0b0; }
.migration summary, .migration label { cursor: pointer; font-weight: 650; }
.migration summary::-webkit-details-marker { display: none; }
.migration summary::after { content: '＋'; margin-left: auto; margin-right: 14px; color: var(--muted); }
.migration[open] summary::after { content: '−'; }
.migration p { font-size: 13px; line-height: 1.6; margin: 0 0 8px; }
.migration form { margin-top: 18px; }
.migration .primary, .migration .secondary { width: 100%; margin: 6px 0; min-height: 40px; }
.migration [role=status] { font-weight: 650; color: #17614c; margin-top: 10px; }
.migration [role=status].failed { color: #a13221; }
.issued { display: flex; flex-wrap: wrap; gap: 6px; justify-content: center; padding-block: 8px; }
.issued strong { font: 700 clamp(14px, 4vw, 19px) monospace; user-select: all; -webkit-user-select: all; }
.issued small { flex: 1 0 100%; text-align: center; }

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
