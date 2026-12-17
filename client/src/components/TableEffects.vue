<script setup lang="ts">
import { computed } from 'vue';
import type { TableEffectEvent } from '../experience';
import { usePreferences } from '../preferences';
import CardView from './CardView.vue';

const props = defineProps<{ effect: TableEffectEvent | null; ambient?: boolean }>();
const { animationsActive } = usePreferences();

const SUIT_SYMBOLS = ['♦', '♣', '♥', '♠'];

interface ParticleSpec {
  id: number;
  kind: 'spark' | 'petal' | 'diamond';
  tx: string;
  ty: string;
  rot: string;
  delay: string;
  size: string;
}

const particles = computed<ParticleSpec[]>(() => {
  const fx = props.effect;
  if (!fx || !animationsActive.value || fx.particles <= 0) return [];
  const count = fx.particles;
  const list: ParticleSpec[] = [];
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2 + (i % 2 === 0 ? 0.14 : -0.1);
    const spread = 68 + (fx.tier * 11) + ((i * 37) % 44);
    const tx = Math.cos(angle) * spread;
    const ty = Math.sin(angle) * spread * 0.68 - 6;
    const kind = i % 3 === 0 ? 'petal' : i % 3 === 1 ? 'spark' : 'diamond';
    const rot = Math.round(((i * 67) % 240) - 120);
    const delay = (i % 5) * 26;
    const size = kind === 'petal' ? 10 + (i % 4) * 2 : 7 + (i % 3) * 2;
    list.push({
      id: i,
      kind,
      tx: `${tx.toFixed(1)}px`,
      ty: `${ty.toFixed(1)}px`,
      rot: `${rot}deg`,
      delay: `${delay}ms`,
      size: `${size}px`,
    });
  }
  return list;
});

const suitSymbol = computed(() => {
  const s = props.effect?.suit;
  return typeof s === 'number' && s >= 0 && s <= 3 ? SUIT_SYMBOLS[s] : '';
});

const suitRed = computed(() => props.effect?.suit === 0 || props.effect?.suit === 2);
</script>

<template>
  <div v-if="effect && animationsActive" class="table-fx-layer" :class="{ ambient }" aria-hidden="true">
    <div
      :key="effect.id"
      class="fx-stage"
      :class="[
        'fx-kind-' + effect.kind,
        'fx-tier-' + effect.tier,
        { 'fx-suit-red': suitRed, 'fx-grand': effect.tier >= 7 },
      ]"
      :style="{ '--fx-dur': effect.durationMs + 'ms' }"
    >
      <div class="fx-halo" />
      <div v-if="effect.rays" class="fx-rays" />
      <div class="fx-ring" />
      <div v-if="effect.tier >= 6" class="fx-ring fx-ring-2" />

      <svg v-if="effect.clouds" class="fx-cloud fx-cloud-left" viewBox="0 0 120 44" fill="none">
        <path
          d="M112 30H24c-9 0-16-6-16-13 0-6 5-11 12-11 4 0 8 2 10 5 3-5 10-8 17-8 10 0 18 6 20 14 3-2 7-3 11-3 8 0 15 5 16 12h18"
          stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"
        />
        <path
          d="M96 37H38c-6 0-11-3-12-7"
          stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity=".7"
        />
      </svg>
      <svg v-if="effect.clouds" class="fx-cloud fx-cloud-right" viewBox="0 0 120 44" fill="none">
        <path
          d="M112 30H24c-9 0-16-6-16-13 0-6 5-11 12-11 4 0 8 2 10 5 3-5 10-8 17-8 10 0 18 6 20 14 3-2 7-3 11-3 8 0 15 5 16 12h18"
          stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"
        />
        <path
          d="M96 37H38c-6 0-11-3-12-7"
          stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity=".7"
        />
      </svg>

      <div v-if="effect.kind === 'deal'" class="fx-deal-crest">
        <img src="/mark.svg" alt="" />
      </div>

      <div v-else-if="!ambient" class="fx-plaque">
        <span class="fx-shimmer" />
        <img v-if="effect.tier >= 5 || effect.kind === 'champion'" class="fx-crest" src="/mark.svg" alt="" />
        <div v-if="effect.card" class="fx-card-preview">
          <CardView :card="effect.card" />
        </div>
        <div class="fx-copy">
          <span class="fx-title">
            <i v-if="suitSymbol" class="fx-suit">{{ suitSymbol }}</i>
            {{ effect.title }}
          </span>
          <small v-if="effect.subtitle" class="fx-sub">{{ effect.subtitle }}</small>
        </div>
      </div>

      <span
        v-for="p in particles"
        :key="p.id"
        class="fx-particle"
        :class="'fx-p-' + p.kind"
        :style="{
          '--tx': p.tx,
          '--ty': p.ty,
          '--rot': p.rot,
          '--delay': p.delay,
          '--size': p.size,
        }"
      />
    </div>
  </div>
</template>

<style scoped>
.table-fx-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  z-index: 12;
  display: grid;
  place-items: center;
}
.table-fx-layer.ambient { z-index: 0; }

.fx-stage {
  position: relative;
  display: grid;
  place-items: center;
  will-change: transform, opacity;
  animation: fx-fade var(--fx-dur, 800ms) ease-out forwards;
}

.fx-halo {
  position: absolute;
  width: clamp(150px, 34cqw, 300px);
  height: clamp(86px, 20cqh, 170px);
  border-radius: 50%;
  background: radial-gradient(ellipse, #ffd87570 0%, #d84c3035 48%, transparent 72%);
  will-change: transform, opacity;
  animation: fx-halo-pop var(--fx-dur, 800ms) cubic-bezier(.16, .84, .32, 1) forwards;
}

.fx-tier-3 .fx-halo { width: clamp(120px, 24cqw, 210px); height: clamp(64px, 14cqh, 110px); opacity: .7; }
.fx-tier-8 .fx-halo {
  width: clamp(220px, 52cqw, 460px);
  height: clamp(120px, 30cqh, 250px);
  background: radial-gradient(ellipse, #ffe89c9e 0%, #e0462859 45%, transparent 74%);
}
.fx-kind-eliminate .fx-halo, .fx-kind-lose .fx-halo {
  background: radial-gradient(ellipse, #0c2b2699 0%, #8b281c3a 48%, transparent 72%);
}

.fx-rays {
  position: absolute;
  width: clamp(180px, 42cqw, 380px);
  aspect-ratio: 1;
  border-radius: 50%;
  background: repeating-conic-gradient(
    from 0deg,
    #ffe59b3a 0deg 10deg,
    transparent 10deg 25deg
  );
  -webkit-mask-image: radial-gradient(circle, #000 18%, transparent 70%);
  mask-image: radial-gradient(circle, #000 18%, transparent 70%);
  will-change: transform, opacity;
  animation: fx-rays-spin var(--fx-dur, 850ms) ease-out forwards;
}

.fx-tier-8 .fx-rays {
  width: clamp(230px, 54cqw, 480px);
  background: repeating-conic-gradient(
    from 0deg,
    #ffe79955 0deg 9deg,
    #f05a3822 9deg 16deg,
    transparent 16deg 24deg
  );
}

.fx-ring {
  position: absolute;
  width: clamp(72px, 14cqw, 124px);
  aspect-ratio: 1;
  border-radius: 50%;
  border: 2px solid #ffe49b;
  box-shadow: 0 0 14px #f5c05880, inset 0 0 10px #ffe49b55;
  will-change: transform, opacity;
  animation: fx-ring-burst var(--fx-dur, 800ms) cubic-bezier(.14, .82, .24, 1) forwards;
}

.fx-ring-2 {
  border-color: #f36c4f;
  box-shadow: 0 0 14px #d84c3075;
  animation-delay: 85ms;
}

.fx-cloud {
  position: absolute;
  width: clamp(56px, 12cqw, 112px);
  color: #f8d486;
  filter: drop-shadow(0 2px 6px #07261f99);
  will-change: transform, opacity;
}

.fx-cloud-left {
  right: calc(100% - 14px);
  animation: fx-cloud-left var(--fx-dur, 880ms) cubic-bezier(.18, .85, .32, 1) forwards;
}

.fx-cloud-right {
  left: calc(100% - 14px);
  animation: fx-cloud-right var(--fx-dur, 880ms) cubic-bezier(.18, .85, .32, 1) forwards;
}

.fx-deal-crest {
  width: clamp(46px, 10cqw, 78px);
  aspect-ratio: 1;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: 1.5px solid #ffe09388;
  background: radial-gradient(circle, #186452cc, #063129cc);
  box-shadow: 0 0 20px #f6d18b44;
  animation: fx-deal-pop var(--fx-dur, 560ms) cubic-bezier(.18, .86, .28, 1) forwards;
}

.fx-deal-crest img {
  width: 68%;
  height: 68%;
}

.fx-plaque {
  position: relative;
  display: flex;
  align-items: center;
  gap: clamp(6px, 1.2cqw, 12px);
  padding: clamp(7px, 1.5cqh, 13px) clamp(16px, 3.2cqw, 30px);
  border-radius: 999px;
  border: 1.5px solid #ffdf8c;
  background: linear-gradient(155deg, #c73b24f2, #8e1e14f5 62%, #68140df5);
  box-shadow:
    0 10px 26px #0016139c,
    0 0 0 3px #123c33b3,
    0 0 0 4px #e5bd6f88,
    inset 0 1px 0 #fff1c080;
  color: #fff6db;
  overflow: hidden;
  will-change: transform, opacity;
  animation: fx-plaque-in var(--fx-dur, 800ms) cubic-bezier(.18, .92, .28, 1.08) forwards;
}

.fx-tier-3 .fx-plaque {
  padding: clamp(5px, 1.1cqh, 9px) clamp(13px, 2.4cqw, 22px);
  background: linear-gradient(155deg, #b83722eb, #851d13ef);
}

.fx-tier-4 .fx-plaque {
  border-radius: 14px;
  padding-inline: clamp(20px, 4.4cqw, 40px);
  background: linear-gradient(95deg, #7e1911eb, #c93d24f5 50%, #7e1911eb);
  animation-name: fx-ribbon-sweep;
}

.fx-tier-5 .fx-plaque {
  background: linear-gradient(145deg, #165e4ff2, #0b3930f5 55%, #072923f7);
  border-color: #ffe394;
}

.fx-tier-5.fx-suit-red .fx-plaque {
  background: linear-gradient(145deg, #cf3c25f2, #8e1c14f5 55%, #65120cf7);
}

.fx-tier-6 .fx-plaque {
  border-radius: 16px;
  border-width: 2px;
  padding: clamp(8px, 1.7cqh, 14px) clamp(20px, 3.8cqw, 36px);
}

.fx-tier-7 .fx-plaque {
  border-radius: 16px;
  border-width: 2px;
  padding: clamp(9px, 1.9cqh, 16px) clamp(22px, 4.2cqw, 40px);
  box-shadow:
    0 12px 30px #001411b8,
    0 0 24px #ffbe4d66,
    0 0 0 3px #5c120bcc,
    0 0 0 4.5px #ffd778aa,
    inset 0 1px 0 #fff5cc99;
  animation-name: fx-slam-in;
}

.fx-tier-8 .fx-plaque {
  border-radius: 18px;
  border: 2px solid #fff0b3;
  padding: clamp(10px, 2.2cqh, 18px) clamp(24px, 4.8cqw, 46px);
  background: linear-gradient(135deg, #de4826f7, #a81e14f7 48%, #73110af7);
  box-shadow:
    0 14px 36px #001411c9,
    0 0 34px #ffcf6688,
    0 0 0 3px #124438d9,
    0 0 0 5px #ffe38fcc,
    inset 0 1px 0 #fff6c9bb;
  animation-name: fx-slam-in;
}

.fx-kind-team-reveal .fx-plaque {
  background: linear-gradient(145deg, #166a56f5, #0a4236f7);
  border-color: #ffe394;
}

.fx-kind-tribute .fx-plaque {
  background: linear-gradient(145deg, #a75c1cf2, #763a0ef5);
  border-color: #ffe299;
}

.fx-kind-eliminate .fx-plaque, .fx-kind-lose .fx-plaque {
  background: linear-gradient(145deg, #1a3d36f2, #0c2621f5);
  border-color: #d79c6d;
  box-shadow: 0 8px 22px #001411aa, 0 0 0 2px #52231bb8;
}

.fx-shimmer {
  position: absolute;
  inset: 0;
  background: linear-gradient(110deg, transparent 22%, #fff3c466 48%, transparent 72%);
  transform: translateX(-130%);
  animation: fx-shimmer var(--fx-dur, 800ms) ease-out forwards;
}

.fx-crest {
  width: clamp(22px, 4.2cqw, 36px);
  height: clamp(22px, 4.2cqw, 36px);
  flex: none;
  filter: drop-shadow(0 1px 4px #3c0c0688);
  animation: fx-crest-spin var(--fx-dur, 850ms) ease-out forwards;
}

.fx-card-preview {
  --w: clamp(26px, 4.8cqw, 38px);
  flex: none;
  filter: drop-shadow(0 3px 6px #00131088);
}

.fx-copy {
  display: grid;
  justify-items: center;
  line-height: 1.1;
}

.fx-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  font: 700 clamp(22px, min(5.4cqw, 8.2cqh), 42px)/1.12 var(--brush);
  letter-spacing: .06em;
  color: #fff3c7;
  text-shadow: 0 2px 6px #460e08cc, 0 0 12px #ffd87555;
}

.fx-tier-3 .fx-title { font-size: clamp(19px, min(4.2cqw, 6.8cqh), 32px); }
.fx-tier-8 .fx-title {
  font-size: clamp(26px, min(6.4cqw, 9.6cqh), 50px);
  color: #fff8d6;
  text-shadow: 0 2px 8px #500c05e6, 0 0 18px #ffd97299;
}

.fx-suit {
  font-style: normal;
  font-family: Georgia, serif;
  font-size: .82em;
  color: #ffe395;
}

.fx-sub {
  margin-top: 2px;
  font-size: clamp(11px, min(2cqw, 3.2cqh), 14px);
  font-weight: 600;
  color: #ffefc4;
  letter-spacing: .04em;
  white-space: nowrap;
  max-width: 52cqw;
  overflow: hidden;
  text-overflow: ellipsis;
}

.fx-kind-call .fx-sub {
  white-space: normal;
  word-break: keep-all;
  overflow-wrap: anywhere;
  overflow: visible;
  text-align: center;
  line-height: 1.4;
}

.fx-particle {
  position: absolute;
  width: var(--size, 8px);
  height: var(--size, 8px);
  will-change: transform, opacity;
  animation: fx-particle-fly var(--fx-dur, 820ms) cubic-bezier(.16, .82, .26, 1) var(--delay, 0ms) backwards;
}

.fx-p-spark {
  border-radius: 50%;
  background: radial-gradient(circle, #fff8d6, #f5c058 65%, transparent 100%);
  box-shadow: 0 0 8px #ffd778cc;
}

.fx-p-diamond {
  background: linear-gradient(135deg, #fff5c4, #e5a942);
  transform: rotate(45deg);
  border-radius: 1.5px;
  box-shadow: 0 0 6px #ffcf6699;
}

.fx-p-petal {
  border-radius: 75% 15% 75% 15%;
  background: linear-gradient(135deg, #f87454, #bf2b1c);
  box-shadow: 0 1px 4px #3c0a0466;
}

@keyframes fx-fade {
  0% { opacity: 0; }
  12% { opacity: 1; }
  78% { opacity: 1; }
  100% { opacity: 0; }
}

@keyframes fx-halo-pop {
  0% { transform: scale(.4); opacity: 0; }
  25% { transform: scale(1.06); opacity: 1; }
  100% { transform: scale(1.22); opacity: 0; }
}

@keyframes fx-rays-spin {
  0% { transform: scale(.55) rotate(-18deg); opacity: 0; }
  22% { transform: scale(1) rotate(0deg); opacity: .95; }
  100% { transform: scale(1.16) rotate(32deg); opacity: 0; }
}

@keyframes fx-ring-burst {
  0% { transform: scale(.35); opacity: .95; }
  60% { opacity: .65; }
  100% { transform: scale(2.5); opacity: 0; }
}

@keyframes fx-cloud-left {
  0% { transform: translate3d(26px, 6px, 0) scale(.7); opacity: 0; }
  24% { transform: translate3d(-4px, 0, 0) scale(1); opacity: .95; }
  100% { transform: translate3d(-26px, -3px, 0) scale(1.04); opacity: 0; }
}

@keyframes fx-cloud-right {
  0% { transform: scaleX(-1) translate3d(26px, 6px, 0) scale(.7); opacity: 0; }
  24% { transform: scaleX(-1) translate3d(-4px, 0, 0) scale(1); opacity: .95; }
  100% { transform: scaleX(-1) translate3d(-26px, -3px, 0) scale(1.04); opacity: 0; }
}

@keyframes fx-deal-pop {
  0% { transform: scale(.5) rotate(-25deg); opacity: 0; }
  32% { transform: scale(1.08) rotate(8deg); opacity: 1; }
  100% { transform: scale(1.45) rotate(22deg); opacity: 0; }
}

@keyframes fx-plaque-in {
  0% { transform: scale(.62) translate3d(0, 12px, 0); opacity: 0; }
  22% { transform: scale(1.06) translate3d(0, -2px, 0); opacity: 1; }
  36% { transform: scale(1) translate3d(0, 0, 0); opacity: 1; }
  82% { transform: scale(1) translate3d(0, -2px, 0); opacity: 1; }
  100% { transform: scale(.96) translate3d(0, -8px, 0); opacity: 0; }
}

@keyframes fx-ribbon-sweep {
  0% { transform: translate3d(-42px, 0, 0) scaleX(.76); opacity: 0; }
  22% { transform: translate3d(4px, 0, 0) scaleX(1.04); opacity: 1; }
  38% { transform: translate3d(0, 0, 0) scaleX(1); opacity: 1; }
  82% { transform: translate3d(0, 0, 0) scaleX(1); opacity: 1; }
  100% { transform: translate3d(24px, 0, 0) scaleX(.95); opacity: 0; }
}

@keyframes fx-slam-in {
  0% { transform: scale(1.42) translate3d(0, -10px, 0); opacity: 0; }
  18% { transform: scale(.95) translate3d(0, 2px, 0); opacity: 1; }
  30% { transform: scale(1.04) translate3d(0, 0, 0); opacity: 1; }
  44% { transform: scale(1) translate3d(0, 0, 0); opacity: 1; }
  82% { transform: scale(1) translate3d(0, 0, 0); opacity: 1; }
  100% { transform: scale(.94) translate3d(0, -10px, 0); opacity: 0; }
}

@keyframes fx-shimmer {
  0% { transform: translateX(-130%); }
  45% { transform: translateX(130%); }
  100% { transform: translateX(130%); }
}

@keyframes fx-crest-spin {
  0% { transform: rotate(-45deg) scale(.6); }
  35% { transform: rotate(10deg) scale(1.08); }
  100% { transform: rotate(28deg) scale(1); }
}

@keyframes fx-particle-fly {
  0% { transform: translate3d(0, 0, 0) scale(.3) rotate(0deg); opacity: 0; }
  18% { opacity: 1; }
  72% { opacity: .9; }
  100% { transform: translate3d(var(--tx), var(--ty), 0) scale(.25) rotate(var(--rot)); opacity: 0; }
}

/* 大牌特效延长至 2 秒左右：入场干脆、居中清晰停留便于辨认牌型名称、结尾柔和淡出 */
.fx-kind-big-play {
  animation-name: fx-big-fade;
}
.fx-kind-big-play .fx-halo {
  animation-name: fx-big-halo;
}
.fx-kind-big-play .fx-rays {
  animation-name: fx-big-rays;
}
.fx-kind-big-play .fx-ring {
  animation-duration: 1120ms;
}
.fx-kind-big-play .fx-cloud-left {
  animation-name: fx-big-cloud-left;
}
.fx-kind-big-play .fx-cloud-right {
  animation-name: fx-big-cloud-right;
}
.fx-kind-big-play .fx-plaque {
  animation-name: fx-big-plaque-in;
}
.fx-kind-big-play.fx-tier-4 .fx-plaque {
  animation-name: fx-big-ribbon-sweep;
}
.fx-kind-big-play.fx-tier-7 .fx-plaque,
.fx-kind-big-play.fx-tier-8 .fx-plaque {
  animation-name: fx-big-slam-in;
}
.fx-kind-big-play .fx-shimmer {
  animation-name: fx-big-shimmer;
}
.fx-kind-big-play .fx-particle {
  animation: fx-particle-fly 1350ms cubic-bezier(.16, .82, .26, 1) var(--delay, 0ms) both;
}

@keyframes fx-big-fade {
  0% { opacity: 0; }
  7% { opacity: 1; }
  86% { opacity: 1; }
  100% { opacity: 0; }
}

@keyframes fx-big-halo {
  0% { transform: scale(.42); opacity: 0; }
  13% { transform: scale(1.06); opacity: 1; }
  84% { transform: scale(1.14); opacity: .92; }
  100% { transform: scale(1.24); opacity: 0; }
}

@keyframes fx-big-rays {
  0% { transform: scale(.55) rotate(-18deg); opacity: 0; }
  12% { transform: scale(1) rotate(0deg); opacity: .95; }
  85% { transform: scale(1.1) rotate(42deg); opacity: .82; }
  100% { transform: scale(1.18) rotate(56deg); opacity: 0; }
}

@keyframes fx-big-cloud-left {
  0% { transform: translate3d(26px, 6px, 0) scale(.7); opacity: 0; }
  14% { transform: translate3d(-4px, 0, 0) scale(1); opacity: .95; }
  84% { transform: translate3d(-18px, -2px, 0) scale(1.03); opacity: .88; }
  100% { transform: translate3d(-28px, -4px, 0) scale(1.05); opacity: 0; }
}

@keyframes fx-big-cloud-right {
  0% { transform: scaleX(-1) translate3d(26px, 6px, 0) scale(.7); opacity: 0; }
  14% { transform: scaleX(-1) translate3d(-4px, 0, 0) scale(1); opacity: .95; }
  84% { transform: scaleX(-1) translate3d(-18px, -2px, 0) scale(1.03); opacity: .88; }
  100% { transform: scaleX(-1) translate3d(-28px, -4px, 0) scale(1.05); opacity: 0; }
}

@keyframes fx-big-plaque-in {
  0% { transform: scale(.62) translate3d(0, 12px, 0); opacity: 0; }
  11% { transform: scale(1.06) translate3d(0, -2px, 0); opacity: 1; }
  17% { transform: scale(1) translate3d(0, 0, 0); opacity: 1; }
  86% { transform: scale(1) translate3d(0, -2px, 0); opacity: 1; }
  100% { transform: scale(.96) translate3d(0, -8px, 0); opacity: 0; }
}

@keyframes fx-big-ribbon-sweep {
  0% { transform: translate3d(-42px, 0, 0) scaleX(.76); opacity: 0; }
  11% { transform: translate3d(4px, 0, 0) scaleX(1.04); opacity: 1; }
  18% { transform: translate3d(0, 0, 0) scaleX(1); opacity: 1; }
  86% { transform: translate3d(0, 0, 0) scaleX(1); opacity: 1; }
  100% { transform: translate3d(24px, 0, 0) scaleX(.95); opacity: 0; }
}

@keyframes fx-big-slam-in {
  0% { transform: scale(1.42) translate3d(0, -10px, 0); opacity: 0; }
  9% { transform: scale(.95) translate3d(0, 2px, 0); opacity: 1; }
  15% { transform: scale(1.04) translate3d(0, 0, 0); opacity: 1; }
  21% { transform: scale(1) translate3d(0, 0, 0); opacity: 1; }
  86% { transform: scale(1) translate3d(0, 0, 0); opacity: 1; }
  100% { transform: scale(.94) translate3d(0, -10px, 0); opacity: 0; }
}

@keyframes fx-big-shimmer {
  0% { transform: translateX(-130%); }
  26% { transform: translateX(130%); }
  54% { transform: translateX(-130%); }
  80% { transform: translateX(130%); }
  100% { transform: translateX(130%); }
}

@media (max-height: 460px) and (orientation: landscape) {
  .fx-plaque {
    padding: 5px 15px;
    gap: 6px;
  }
  .fx-title { font-size: clamp(17px, 5.5cqh, 28px); }
  .fx-tier-8 .fx-title { font-size: clamp(20px, 7cqh, 34px); }
  .fx-sub { font-size: 11px; }
  .fx-cloud { width: clamp(40px, 10cqw, 72px); }
}
</style>
