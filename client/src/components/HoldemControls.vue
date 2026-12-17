<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Check, Minus, Plus } from '@lucide/vue';
import type { HoldemState } from '../../../server/holdem';
import type { HoldemAction } from '../../../server/holdemHand';

const props = defineProps<{ state: HoldemState; seat: number; busy: boolean; pot: number }>();
const emit = defineEmits<{ act: [event: string, data: object]; notify: [message: string] }>();
const mine = computed(() => props.state.actor === props.seat);
const player = computed(() => props.state.players.find(p => p.seat === props.seat)!);
const options = computed(() => props.state.options);
const raising = ref(false);
const amount = ref<number | string>(0);
const valid = computed(() => {
  const o = options.value;
  return o?.canRaise && typeof amount.value === 'number' && Number.isSafeInteger(amount.value)
    && amount.value >= o.minRaise && amount.value <= o.maxRaise;
});

function act(action: HoldemAction) {
  if (props.busy || !mine.value || (action === 'raise' && !valid.value)) return;
  emit('act', 'holdem:action', {
    turnId: props.state.turnId, action, amount: action === 'raise' ? amount.value : undefined,
  });
}

function adjust(value: number) {
  const o = options.value!;
  amount.value = Math.min(o.maxRaise, Math.max(o.minRaise, value));
}

function potRaise(ratio: number) {
  const call = options.value!.call;
  adjust(player.value.bet + call + Math.floor((props.pot + call) * ratio));
}

// 预选只针对这一轮与眼前的跟注价。不能在网络恢复后补发，也不能跨轮带入。
const preselect = ref<{ action: 'fold' | 'check' | 'call'; call: number } | null>(null);
function choose(action: 'fold' | 'check' | 'call') {
  preselect.value = preselect.value?.action === action ? null : { action, call: options.value!.call };
}

watch(() => props.busy, busy => { if (busy) preselect.value = null; });
watch(() => props.state, (state, before) => {
  raising.value = false;
  const selected = preselect.value;
  if (!selected) return;
  if (!state.options || state.street !== before.street || state.handNumber !== before.handNumber) {
    preselect.value = null;
  } else if (selected.action !== 'fold' && selected.call !== state.options.call) {
    preselect.value = null;
    emit('notify', '跟注金额已变，已取消预选');
  } else if (mine.value) {
    preselect.value = null;
    act(selected.action);
  }
});
</script>

<template>
  <p v-if="!options" class="watching" role="status">
    {{ player.rank ? '已淘汰 · 第 ' + player.rank + ' 名 · 观战中' : player.folded ? '已弃牌，等待下一手' : '已全下，等待摊牌' }}
  </p>
  <div v-else-if="!mine" class="preselect">
    <span>预选操作</span>
    <button :disabled="busy" :aria-pressed="preselect?.action === 'fold'" @click="choose('fold')">
      <Check :size="15" />弃牌
    </button>
    <button :disabled="busy" :aria-pressed="!!preselect && preselect.action !== 'fold'" @click="choose(options.call ? 'call' : 'check')">
      <Check :size="15" />{{ options.call ? '跟注 ' + options.call : '过牌' }}
    </button>
  </div>
  <form v-else-if="raising" class="raise-controls" @submit.prevent="act('raise')">
    <div class="raise-value">
      <label for="raise-amount">加注到</label>
      <button type="button" aria-label="减少一筹码" :disabled="Number(amount) <= options.minRaise" @click="adjust(Number(amount) - 1)"><Minus :size="17" /></button>
      <input
        id="raise-amount" v-model="amount" type="number" inputmode="numeric" :min="options.minRaise"
        :max="options.maxRaise" step="1" :aria-invalid="!valid" required
      />
      <button type="button" aria-label="增加一筹码" :disabled="Number(amount) >= options.maxRaise" @click="adjust(Number(amount) + 1)"><Plus :size="17" /></button>
      <input v-model.number="amount" type="range" aria-label="加注滑杆" :min="options.minRaise" :max="options.maxRaise" step="1" />
    </div>
    <div class="raise-steps">
      <button type="button" @click="amount = options.minRaise">最小 {{ options.minRaise }}</button>
      <button type="button" @click="potRaise(.5)">半池</button>
      <button type="button" @click="potRaise(1)">一池</button>
      <button type="button" @click="amount = options.maxRaise">全下 {{ options.maxRaise }}</button>
    </div>
    <div class="raise-submit">
      <button type="button" @click="raising = false">取消</button>
      <button class="gold" data-no-tap-sfx :disabled="busy || !valid">{{ valid ? '确认加到 ' + amount : options.minRaise + ' – ' + options.maxRaise }}</button>
    </div>
  </form>
  <div v-else class="holdem-actions">
    <button data-no-tap-sfx :disabled="busy" @click="act('fold')">弃牌</button>
    <button class="gold" data-no-tap-sfx :disabled="busy" @click="act(options.call ? 'call' : 'check')">
      {{ options.call ? '跟注 ' + options.call : '过牌' }}
    </button>
    <button :disabled="busy || !options.canRaise" @click="amount = options.minRaise; raising = true">加注</button>
    <button class="all-in" data-no-tap-sfx :disabled="busy || !options.canAllIn" @click="act('allin')">全下</button>
  </div>
</template>

<style scoped>
.holdem-actions, .raise-controls, .raise-steps, .raise-submit { display: grid; gap: 8px; }
.holdem-actions, .raise-steps { grid-template-columns: 1fr 1.45fr 1fr 1fr; }
.raise-steps { grid-template-columns: 1.35fr 1fr 1fr 1.35fr; }
.raise-controls { grid-template-columns: minmax(0, 1fr) minmax(185px, 30%); column-gap: 14px; }
.raise-submit { grid-row: 1 / 3; grid-column: 2; align-items: center; grid-template-columns: 1fr 1.75fr; }
button {
  min-height: 45px;
  border: 1px solid #d9c08291;
  border-radius: 12px;
  background: linear-gradient(#17584f, #0f443c);
  font-size: 17px;
  color: #ffefcb;
  font-weight: 650;
  white-space: nowrap;
}
button:disabled { opacity: .48; }
.gold { background: linear-gradient(#ffe4a5, #e9b965); color: #2c3525; box-shadow: inset 0 1px #fffbcd, 0 2px #996d2a; }
.all-in { background: linear-gradient(#ce432e, #a82a1b); border-color: #fba267ab; }
.preselect, .raise-value { display: flex; align-items: center; justify-content: center; gap: 9px; }
.preselect, .watching { font-size: 15px; text-align: center; color: #e1ebd8; }
.preselect span { margin-right: 8px; }
.preselect button { width: min(33%, 185px); font-size: 15px; font-weight: 550; background: #0d3b36; }
.preselect svg { border: 1px solid #f4dcad99; color: transparent; border-radius: 4px; }
.preselect [aria-pressed=true] { background: #efd18f; color: #103b35; }
.preselect [aria-pressed=true] svg { background: #0c5a46; color: white; }
.raise-steps button, .raise-value button { min-height: 36px; font-size: 14px; border-radius: 9px; }
.raise-value button { flex: none; width: 36px; }
.raise-value label { white-space: nowrap; font-size: 14px; color: var(--gold); }
.raise-value input[type=number] {
  width: 78px;
  appearance: textfield;
  padding: 0 4px;
  height: 36px;
  border-radius: 8px;
  color: var(--ink);
  background: #fff6dc;
  font-size: 17px;
  font-weight: 700;
  text-align: center;
}
.raise-value input[aria-invalid=true] { box-shadow: inset 0 0 0 2px #f85b4d; }
input::-webkit-inner-spin-button, input::-webkit-outer-spin-button { appearance: none; }
input[type=range] { flex: 1; width: 100%; margin: 0; accent-color: #efc675; height: 36px; cursor: pointer; }
@media (max-width: 740px), (max-height: 580px) {
  .holdem-actions, .raise-controls, .raise-steps, .raise-value, .preselect { gap: 6px; }
  button { font-size: 15px; min-height: 40px; }
  .preselect button, .preselect span, .raise-submit button { font-size: 13px; }
  .preselect span { margin-right: 0; }
  .raise-steps button { font-size: 12px; min-height: 32px; }
  .raise-value input[type=number] { width: 60px; }
  .raise-value button, .raise-value input[type=number] { min-height: 33px; height: 33px; }
  .raise-value button { width: 33px; }
}
@media (max-width: 554px) and (orientation: portrait), (max-aspect-ratio: 4/5) {
  .raise-controls { grid-template-columns: minmax(0, 1fr); }
  .raise-submit { grid-area: auto; }
}
@media (max-width: 360px) {
  button { font-size: 13px; }
  .preselect button { gap: 4px; }
  .raise-value { gap: 4px; }
}
</style>
