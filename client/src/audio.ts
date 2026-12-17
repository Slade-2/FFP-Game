import { ref } from 'vue';
import { getPlayEffect, type SfxCue } from './experience';
import type { ExperiencePreferences } from './preferences';

export type BgmStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

export const BGM_URL = '/audio/bgm-parlor.mp3';
const BGM_LOOP_DURATION_SEC = 40.0;
const SFX_MASTER_GAIN = 0.36;
const BGM_MASTER_GAIN = 0.26;

interface WindowWithWebAudio extends Window {
  webkitAudioContext?: typeof AudioContext;
  WeixinJSBridge?: {
    invoke: (name: string, params: object, cb: () => void) => void;
  };
}

/**
 * Find the exact start offset (seconds) of audio in a decoded MP3 buffer
 * so encoder padding (~25ms) is skipped for gapless WebAudio looping.
 */
export function findAudioStartOffset(buffer: AudioBuffer, threshold = 0.0008): number {
  const ch = buffer.getChannelData(0);
  const maxScan = Math.min(ch.length, Math.floor(buffer.sampleRate * 0.15));
  for (let i = 0; i < maxScan; i++) {
    if (Math.abs(ch[i]) >= threshold) {
      return i / buffer.sampleRate;
    }
  }
  return 0;
}

export class AudioEngine {
  readonly bgmStatus = ref<BgmStatus>('idle');

  private ctx: AudioContext | null = null;
  private sfxBus: GainNode | null = null;
  private bgmBus: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private sfxEnabled = true;
  private bgmEnabled = false;
  private hasInteracted = false;
  private needsGestureResume = false;
  private pageVisible = true;
  private mounted = false;

  // Singleton BGM state (WebAudio primary + HTMLAudioElement fallback)
  private bgmBuffer: AudioBuffer | null = null;
  private bgmLoopStart = 0;
  private bgmLoopEnd = BGM_LOOP_DURATION_SEC;
  private bgmSource: AudioBufferSourceNode | null = null;
  private bgmStartedAtCtxTime = 0;
  private bgmOffset = 0;
  private bgmLoadingPromise: Promise<void> | null = null;
  private bgmFallbackEl: HTMLAudioElement | null = null;
  private bgmSession = 0;

  private readonly lastCueTime = new Map<string, number>();

  private readonly gestureEvents = ['pointerdown', 'touchstart', 'touchend', 'click', 'keydown'] as const;

  init(prefs: Pick<ExperiencePreferences, 'sfx' | 'bgm'>) {
    this.sfxEnabled = prefs.sfx;
    this.bgmEnabled = prefs.bgm;
    if (this.mounted || typeof window === 'undefined') return;
    this.mounted = true;
    this.pageVisible = typeof document === 'undefined' ? true : !document.hidden;

    for (const evt of this.gestureEvents) {
      window.addEventListener(evt, this.handleUserGesture, { capture: true, passive: true });
    }
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    window.addEventListener('pagehide', this.handlePageLeave);
    window.addEventListener('beforeunload', this.handlePageLeave);
    window.addEventListener('pageshow', this.handlePageReturn);
    window.addEventListener('focus', this.handlePageReturn);
    document.addEventListener('WeixinJSBridgeReady', this.handleWeixinBridgeReady);
  }

  dispose() {
    if (!this.mounted || typeof window === 'undefined') return;
    this.mounted = false;
    for (const evt of this.gestureEvents) {
      window.removeEventListener(evt, this.handleUserGesture, { capture: true });
    }
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    window.removeEventListener('pagehide', this.handlePageLeave);
    window.removeEventListener('beforeunload', this.handlePageLeave);
    window.removeEventListener('pageshow', this.handlePageReturn);
    window.removeEventListener('focus', this.handlePageReturn);
    document.removeEventListener('WeixinJSBridgeReady', this.handleWeixinBridgeReady);
    this.stopBgm(false);
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => undefined);
    }
    this.ctx = null;
    this.sfxBus = null;
    this.bgmBus = null;
    this.noiseBuffer = null;
  }

  setPreferences(prefs: Pick<ExperiencePreferences, 'sfx' | 'bgm'>) {
    this.sfxEnabled = prefs.sfx;
    const bgmChanged = this.bgmEnabled !== prefs.bgm;
    this.bgmEnabled = prefs.bgm;
    if (bgmChanged) {
      if (this.bgmEnabled) {
        this.syncBgm();
      } else {
        this.stopBgm(true);
      }
    }
  }

  /**
   * Call directly inside a user click handler (e.g. toggling BGM switch)
   * so unlock and BGM start happen synchronously inside the gesture stack.
   */
  unlockFromGesture() {
    this.handleUserGesture();
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (this.ctx && this.ctx.state !== 'closed') return this.ctx;
    const AudioCtor = window.AudioContext || (window as WindowWithWebAudio).webkitAudioContext;
    if (!AudioCtor) return null;
    try {
      const ctx = new AudioCtor();
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -12;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.12;
      compressor.connect(ctx.destination);

      const sfxBus = ctx.createGain();
      sfxBus.gain.value = SFX_MASTER_GAIN;
      sfxBus.connect(compressor);

      const bgmBus = ctx.createGain();
      bgmBus.gain.value = 0;
      bgmBus.connect(compressor);

      ctx.onstatechange = () => {
        const state = ctx.state as string;
        if (state === 'interrupted' || (state === 'suspended' && this.pageVisible)) {
          this.needsGestureResume = true;
        } else if (state === 'running') {
          this.needsGestureResume = false;
          if (this.bgmEnabled && this.pageVisible) this.syncBgm();
        }
      };

      this.ctx = ctx;
      this.sfxBus = sfxBus;
      this.bgmBus = bgmBus;
      this.noiseBuffer = this.buildNoiseBuffer(ctx);
      return ctx;
    } catch {
      return null;
    }
  }

  private buildNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * 0.85));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Warm pink-tinted noise for organic paper snaps & wind swooshes
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.950 * b2 + white * 0.048;
      data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.18) * 1.4));
    }
    return buffer;
  }

  private unlockIosAudio(ctx: AudioContext) {
    try {
      const silent = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // Ignore if context is not yet ready
    }
  }

  private readonly handleUserGesture = () => {
    const first = !this.hasInteracted;
    this.hasInteracted = true;
    const ctx = this.ensureContext();
    if (ctx) {
      if (first || this.needsGestureResume || (ctx.state as string) !== 'running') {
        this.unlockIosAudio(ctx);
        void ctx.resume().then(() => {
          this.needsGestureResume = false;
          if (this.bgmEnabled && this.pageVisible) this.syncBgm();
        }).catch(() => {
          this.needsGestureResume = true;
        });
      }
    }
    if (this.bgmEnabled && this.pageVisible) {
      this.syncBgm();
    }
  };

  private readonly handleWeixinBridgeReady = () => {
    // Only assist audio resume after the user has interacted (strict autoplay compliance).
    if (!this.hasInteracted || !this.pageVisible) return;
    this.resumeAfterBackground();
  };

  private readonly handleVisibilityChange = () => {
    this.pageVisible = !document.hidden;
    if (!this.pageVisible) {
      this.pauseForBackground();
    } else {
      this.resumeAfterBackground();
    }
  };

  private readonly handlePageLeave = () => {
    this.pageVisible = false;
    this.pauseForBackground();
  };

  private readonly handlePageReturn = () => {
    if (typeof document !== 'undefined' && document.hidden) return;
    this.pageVisible = true;
    this.resumeAfterBackground();
  };

  private pauseForBackground() {
    this.pauseBgmKeepPosition();
    if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend().catch(() => undefined);
    }
  }

  private resumeAfterBackground() {
    if (!this.hasInteracted || !this.pageVisible) return;
    const wake = () => {
      if (this.ctx && (this.ctx.state as string) !== 'running') {
        void this.ctx.resume().then(() => {
          this.needsGestureResume = false;
          if (this.bgmEnabled && this.pageVisible) this.syncBgm();
        }).catch(() => {
          this.needsGestureResume = true;
        });
      } else if (this.bgmEnabled && this.pageVisible) {
        this.syncBgm();
      }
    };
    const wx = (window as WindowWithWebAudio).WeixinJSBridge;
    if (wx && typeof wx.invoke === 'function') {
      try {
        wx.invoke('getNetworkType', {}, wake);
        return;
      } catch {
        // Fallback to direct resume
      }
    }
    wake();
  }

  // ==================== BGM ENGINE (Lazy, Gapless, Singleton) ====================

  syncBgm() {
    if (!this.bgmEnabled || !this.hasInteracted || !this.pageVisible) return;
    if (this.bgmSource || (this.bgmFallbackEl && !this.bgmFallbackEl.paused)) {
      // Already playing — never overlap, never restart!
      this.bgmStatus.value = 'playing';
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx) {
      this.startFallbackAudio();
      return;
    }

    if (this.bgmBuffer) {
      this.startBgmSource(ctx);
      return;
    }

    if (this.bgmLoadingPromise) return;
    const session = ++this.bgmSession;
    this.bgmStatus.value = 'loading';
    this.bgmLoadingPromise = fetch(BGM_URL)
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then(data => ctx.decodeAudioData(data))
      .then(decoded => {
        this.bgmBuffer = decoded;
        this.bgmLoopStart = findAudioStartOffset(decoded);
        this.bgmLoopEnd = Math.min(decoded.duration, this.bgmLoopStart + BGM_LOOP_DURATION_SEC);
        this.bgmLoadingPromise = null;
        if (session === this.bgmSession && this.bgmEnabled && this.pageVisible) {
          this.startBgmSource(ctx);
        } else {
          this.bgmStatus.value = 'paused';
        }
      })
      .catch(() => {
        this.bgmLoadingPromise = null;
        if (session === this.bgmSession && this.bgmEnabled && this.pageVisible) {
          this.startFallbackAudio();
        } else {
          this.bgmStatus.value = 'error';
        }
      });
  }

  private startBgmSource(ctx: AudioContext) {
    if (!this.bgmBuffer || !this.bgmBus || this.bgmSource) return;
    if ((ctx.state as string) !== 'running') {
      this.needsGestureResume = true;
      void ctx.resume().then(() => {
        if (this.bgmEnabled && this.pageVisible && !this.bgmSource) {
          this.startBgmSource(ctx);
        }
      }).catch(() => undefined);
      return;
    }

    const source = ctx.createBufferSource();
    source.buffer = this.bgmBuffer;
    source.loop = true;
    source.loopStart = this.bgmLoopStart;
    source.loopEnd = this.bgmLoopEnd;
    source.connect(this.bgmBus);

    const loopSpan = Math.max(1, this.bgmLoopEnd - this.bgmLoopStart);
    const startOffset = this.bgmLoopStart + (this.bgmOffset % loopSpan);
    const now = ctx.currentTime;
    this.bgmBus.gain.cancelScheduledValues(now);
    this.bgmBus.gain.setValueAtTime(Math.max(0.0001, this.bgmBus.gain.value), now);
    this.bgmBus.gain.linearRampToValueAtTime(BGM_MASTER_GAIN, now + 0.4);

    source.start(now, startOffset);
    this.bgmSource = source;
    this.bgmStartedAtCtxTime = now - (startOffset - this.bgmLoopStart);
    this.bgmStatus.value = 'playing';

    source.onended = () => {
      if (this.bgmSource === source) {
        this.bgmSource = null;
      }
    };
  }

  private pauseBgmKeepPosition() {
    this.bgmSession++;
    if (this.bgmSource && this.ctx && this.bgmBus) {
      const loopSpan = Math.max(1, this.bgmLoopEnd - this.bgmLoopStart);
      this.bgmOffset = Math.max(0, (this.ctx.currentTime - this.bgmStartedAtCtxTime) % loopSpan);
      const source = this.bgmSource;
      this.bgmSource = null;
      try {
        source.stop();
        source.disconnect();
      } catch {
        // Already stopped
      }
      this.bgmBus.gain.cancelScheduledValues(this.ctx.currentTime);
      this.bgmBus.gain.setValueAtTime(0, this.ctx.currentTime);
    }
    if (this.bgmFallbackEl && !this.bgmFallbackEl.paused) {
      this.bgmFallbackEl.pause();
    }
    if (this.bgmStatus.value === 'playing' || this.bgmStatus.value === 'loading') {
      this.bgmStatus.value = 'paused';
    }
  }

  private stopBgm(fadeOut: boolean) {
    this.bgmSession++;
    if (this.bgmSource && this.ctx && this.bgmBus) {
      const source = this.bgmSource;
      this.bgmSource = null;
      const loopSpan = Math.max(1, this.bgmLoopEnd - this.bgmLoopStart);
      this.bgmOffset = Math.max(0, (this.ctx.currentTime - this.bgmStartedAtCtxTime) % loopSpan);
      const now = this.ctx.currentTime;
      if (fadeOut && this.ctx.state === 'running') {
        this.bgmBus.gain.cancelScheduledValues(now);
        this.bgmBus.gain.setValueAtTime(this.bgmBus.gain.value, now);
        this.bgmBus.gain.linearRampToValueAtTime(0.0001, now + 0.22);
        window.setTimeout(() => {
          try {
            source.stop();
            source.disconnect();
          } catch {
            // Already stopped
          }
        }, 250);
      } else {
        try {
          source.stop();
          source.disconnect();
        } catch {
          // Already stopped
        }
        this.bgmBus.gain.setValueAtTime(0, now);
      }
    }
    if (this.bgmFallbackEl) {
      this.bgmFallbackEl.pause();
    }
    this.bgmStatus.value = 'idle';
  }

  private startFallbackAudio() {
    if (typeof Audio === 'undefined') {
      this.bgmStatus.value = 'error';
      return;
    }
    if (!this.bgmFallbackEl) {
      const el = new Audio();
      el.preload = 'none';
      el.loop = true;
      el.volume = BGM_MASTER_GAIN;
      el.src = BGM_URL;
      this.bgmFallbackEl = el;
    }
    this.bgmStatus.value = 'loading';
    void this.bgmFallbackEl.play()
      .then(() => {
        if (this.bgmEnabled && this.pageVisible) this.bgmStatus.value = 'playing';
        else this.bgmFallbackEl?.pause();
      })
      .catch(() => {
        this.needsGestureResume = true;
        this.bgmStatus.value = 'paused';
      });
  }

  // ==================== PROCEDURAL WEB AUDIO SFX ENGINE ====================

  play(cue: SfxCue) {
    if (!this.sfxEnabled || !this.hasInteracted || !this.pageVisible) return;
    const nowMs = Date.now();
    const cooldown = cue === 'uiTap' || cue === 'cardSelect' ? 35 : cue === 'myTurn' ? 260 : 25;
    if (nowMs - (this.lastCueTime.get(cue) ?? 0) < cooldown) return;
    this.lastCueTime.set(cue, nowMs);

    const ctx = this.ensureContext();
    if (!ctx || !this.sfxBus) return;
    if ((ctx.state as string) !== 'running') {
      void ctx.resume().then(() => {
        if (this.sfxEnabled && this.pageVisible && this.ctx === ctx && (ctx.state as string) === 'running') {
          this.triggerCue(ctx, cue);
        }
      }).catch(() => undefined);
      return;
    }

    this.triggerCue(ctx, cue);
  }

  private triggerCue(ctx: AudioContext, cue: SfxCue) {
    const t = ctx.currentTime + 0.004;
    switch (cue) {
      case 'throw':
        this.noise(ctx, t, 0.32, { filterType: 'bandpass', freq: 560, endFreq: 3000, q: 1.4, gain: 0.23, attack: 0.12 });
        break;
      case 'water':
        this.noise(ctx, t, 0.48, { filterType: 'bandpass', freq: 4100, endFreq: 760, q: 0.64, gain: 0.5 });
        [490, 735, 550, 880, 1100].forEach((f, i) => this.tone(ctx, t + i * 0.061, 0.1, f,
          { type: 'sine', endFreq: f * 1.65, gain: 0.17 - i * 0.022 }));
        break;
      case 'tomato':
        this.tone(ctx, t, 0.23, 220, { type: 'sine', endFreq: 48, gain: 0.62 });
        this.noise(ctx, t, 0.22, { filterType: 'lowpass', freq: 2600, endFreq: 380, gain: 0.57 });
        this.tone(ctx, t + 0.07, 0.14, 355, { type: 'triangle', endFreq: 116, gain: 0.2 });
        break;
      case 'egg':
        for (const delay of [0, 0.028, 0.06]) {
          this.noise(ctx, t + delay, 0.045, { filterType: 'highpass', freq: 2800, gain: 0.55 });
        }
        this.tone(ctx, t + 0.05, 0.22, 310, { type: 'triangle', endFreq: 75, gain: 0.35 });
        break;
      case 'uiTap': this.sfxUiTap(ctx, t); break;
      case 'cardSelect': this.sfxCardSelect(ctx, t); break;
      case 'deal': this.sfxDeal(ctx, t); break;
      case 'playSingle': this.sfxCardSnap(ctx, t, 1.0, 0); break;
      case 'playPair':
        this.sfxCardSnap(ctx, t, 0.92, -0.05);
        this.sfxCardSnap(ctx, t + 0.055, 1.05, 0.06);
        break;
      case 'playFour': this.sfxPlayFour(ctx, t); break;
      case 'playTriple': this.sfxPlayTriple(ctx, t); break;
      case 'playStraight': this.sfxPlayStraight(ctx, t); break;
      case 'playFlush': this.sfxPlayFlush(ctx, t); break;
      case 'playFullHouse': this.sfxPlayFullHouse(ctx, t); break;
      case 'playFourWithOne': this.sfxPlayFourWithOne(ctx, t); break;
      case 'playStraightFlush': this.sfxPlayStraightFlush(ctx, t); break;
      case 'pass': this.sfxPass(ctx, t); break;
      case 'myTurn': this.sfxMyTurn(ctx, t); break;
      case 'callCard': this.sfxCallCard(ctx, t); break;
      case 'teamReveal': this.sfxTeamReveal(ctx, t); break;
      case 'tributeExchange': this.sfxTributeExchange(ctx, t); break;
      case 'boardFlip': this.sfxBoardFlip(ctx, t); break;
      case 'bet': this.sfxBet(ctx, t); break;
      case 'fold': this.sfxFold(ctx, t); break;
      case 'allIn': this.sfxAllIn(ctx, t); break;
      case 'eliminate': this.sfxEliminate(ctx, t); break;
      case 'win': this.sfxWin(ctx, t); break;
      case 'lose': this.sfxLose(ctx, t); break;
      case 'champion': this.sfxChampion(ctx, t); break;
      case 'emoteTea': this.sfxEmoteTea(ctx, t); break;
      case 'emoteFortune': this.sfxEmoteFortune(ctx, t); break;
      case 'emoteHurry': this.sfxEmoteHurry(ctx, t); break;
      case 'emoteAdmire': this.sfxEmoteAdmire(ctx, t); break;
      case 'emoteCheer': this.sfxEmoteCheer(ctx, t); break;
      case 'emoteChill': this.sfxEmoteChill(ctx, t); break;
    }
  }

  playForType(playType: string | null | undefined) {
    this.play(getPlayEffect(playType).sfx);
  }

  playBoardFlips(count: number) {
    if (!this.sfxEnabled || !this.hasInteracted || !this.pageVisible || count <= 0) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.sfxBus || (ctx.state as string) !== 'running') return;
    const base = ctx.currentTime + 0.04;
    const n = Math.min(count, 5);
    for (let i = 0; i < n; i++) {
      this.sfxBoardFlip(ctx, base + i * 0.105, i);
    }
  }

  // --- Low-level warm acoustic synthesis primitives ---

  private tone(
    ctx: AudioContext,
    start: number,
    dur: number,
    freq: number,
    {
      type = 'sine',
      gain = 0.25,
      endFreq,
      attack = 0.008,
      lpFreq = 4800,
    }: {
      type?: OscillatorType;
      gain?: number;
      endFreq?: number;
      attack?: number;
      lpFreq?: number;
    } = {},
  ) {
    if (!this.sfxBus) return;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const amp = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), start + dur);
    }

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(lpFreq, start);

    amp.gain.setValueAtTime(0.0001, start);
    amp.gain.linearRampToValueAtTime(gain, start + Math.min(attack, dur * 0.35));
    amp.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    osc.connect(filter);
    filter.connect(amp);
    amp.connect(this.sfxBus);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }

  private noise(
    ctx: AudioContext,
    start: number,
    dur: number,
    {
      filterType = 'bandpass',
      freq = 1800,
      endFreq,
      q = 1.6,
      gain = 0.25,
      attack = 0.004,
    }: {
      filterType?: BiquadFilterType;
      freq?: number;
      endFreq?: number;
      q?: number;
      gain?: number;
      attack?: number;
    } = {},
  ) {
    if (!this.sfxBus || !this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(freq, start);
    if (endFreq !== undefined) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(80, endFreq), start + dur);
    }

    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.0001, start);
    amp.gain.linearRampToValueAtTime(gain, start + Math.min(attack, dur * 0.3));
    amp.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    src.connect(filter);
    filter.connect(amp);
    amp.connect(this.sfxBus);
    src.start(start, Math.random() * 0.25, dur + 0.02);
  }

  private pluck(ctx: AudioContext, start: number, freq: number, gain = 0.22, dur = 0.34) {
    this.tone(ctx, start, dur, freq, { type: 'triangle', gain, attack: 0.004, lpFreq: freq * 3.8 });
    this.tone(ctx, start, dur * 0.45, freq * 2, { type: 'sine', gain: gain * 0.28, attack: 0.003, lpFreq: 4500 });
  }

  private bell(ctx: AudioContext, start: number, freq: number, gain = 0.16, dur = 0.42) {
    this.tone(ctx, start, dur, freq, { type: 'sine', gain, attack: 0.003 });
    this.tone(ctx, start, dur * 0.55, freq * 2.756, { type: 'sine', gain: gain * 0.28, attack: 0.002 });
  }

  private drum(ctx: AudioContext, start: number, baseHz = 128, gain = 0.42, dur = 0.22) {
    this.tone(ctx, start, dur, baseHz * 1.45, { type: 'sine', endFreq: baseHz * 0.55, gain, attack: 0.003 });
    this.noise(ctx, start, 0.06, { filterType: 'bandpass', freq: 520, q: 1.2, gain: gain * 0.32 });
  }

  // --- Specific Musical / Tactile Cue Recipes ---

  private sfxUiTap(ctx: AudioContext, t: number) {
    this.tone(ctx, t, 0.042, 680, { type: 'sine', endFreq: 490, gain: 0.12, attack: 0.002 });
    this.noise(ctx, t, 0.024, { filterType: 'bandpass', freq: 2100, q: 2.2, gain: 0.08 });
  }

  private sfxCardSelect(ctx: AudioContext, t: number) {
    this.noise(ctx, t, 0.042, { filterType: 'bandpass', freq: 2400, endFreq: 1400, q: 1.5, gain: 0.20 });
    this.tone(ctx, t, 0.032, 520, { type: 'triangle', endFreq: 760, gain: 0.09, attack: 0.002 });
  }

  private sfxDeal(ctx: AudioContext, t: number) {
    for (let i = 0; i < 4; i++) {
      const at = t + i * 0.052;
      this.noise(ctx, at, 0.055, {
        filterType: 'bandpass',
        freq: 1700 + i * 240,
        endFreq: 900,
        q: 1.4,
        gain: 0.24 - i * 0.02,
      });
      this.tone(ctx, at, 0.04, 340 + i * 55, { type: 'sine', endFreq: 220, gain: 0.09 });
    }
  }

  private sfxCardSnap(ctx: AudioContext, t: number, scale = 1, pitchShift = 0) {
    const f = 1 + pitchShift;
    this.tone(ctx, t, 0.085, 195 * f, { type: 'sine', endFreq: 95 * f, gain: 0.28 * scale, attack: 0.002 });
    this.noise(ctx, t, 0.065, {
      filterType: 'bandpass',
      freq: 1950 * f,
      endFreq: 880,
      q: 1.3,
      gain: 0.34 * scale,
    });
  }

  private sfxPlayFour(ctx: AudioContext, t: number) {
    this.drum(ctx, t, 138, 0.36, 0.20);
    this.sfxCardSnap(ctx, t + 0.015, 1.05, 0.05);
    this.pluck(ctx, t + 0.04, 440, 0.16, 0.24);
    this.pluck(ctx, t + 0.09, 587.33, 0.18, 0.28);
  }

  private sfxPlayTriple(ctx: AudioContext, t: number) {
    this.sfxCardSnap(ctx, t, 1.05, 0.04);
    const notes = [587.33, 739.99, 880.0]; // D5 F#5 A5
    notes.forEach((f, i) => this.pluck(ctx, t + 0.03 + i * 0.055, f, 0.18, 0.28));
  }

  private sfxPlayStraight(ctx: AudioContext, t: number) {
    this.sfxCardSnap(ctx, t, 0.95, 0);
    // Flowing pentatonic guzheng sweep: D4 E4 F#4 A4 B4 D5
    const notes = [293.66, 329.63, 369.99, 440.0, 493.88, 587.33];
    notes.forEach((f, i) => {
      this.pluck(ctx, t + i * 0.052, f, 0.16 + i * 0.015, 0.32);
    });
  }

  private sfxPlayFlush(ctx: AudioContext, t: number) {
    this.sfxCardSnap(ctx, t, 1.0, 0.05);
    // Shimmering D-major pentatonic chord bloom with silk swoosh
    this.noise(ctx, t, 0.18, { filterType: 'bandpass', freq: 1200, endFreq: 3400, q: 1.8, gain: 0.18 });
    const notes = [587.33, 739.99, 880.0, 1174.66]; // D5 F#5 A5 D6
    notes.forEach((f, i) => {
      this.pluck(ctx, t + 0.02 + i * 0.055, f, 0.19, 0.38);
      this.bell(ctx, t + 0.05 + i * 0.055, f * 2, 0.075, 0.36);
    });
  }

  private sfxPlayFullHouse(ctx: AudioContext, t: number) {
    // 3+2 rhythmic ceremonial double drum + resonant pentatonic fifth
    this.drum(ctx, t, 132, 0.40, 0.20);
    this.drum(ctx, t + 0.12, 152, 0.44, 0.26);
    this.sfxCardSnap(ctx, t + 0.01, 1.0, 0);
    const notes = [440.0, 587.33, 739.99, 880.0]; // A4 D5 F#5 A5
    notes.forEach((f, i) => this.pluck(ctx, t + 0.04 + i * 0.055, f, 0.20, 0.40));
    this.bell(ctx, t + 0.16, 1174.66, 0.14, 0.48);
  }

  private sfxPlayFourWithOne(ctx: AudioContext, t: number) {
    // Heavy festive drum slam + bold brass-bell fifth + bright guzheng flourish
    this.drum(ctx, t, 112, 0.52, 0.30);
    this.drum(ctx, t + 0.11, 146, 0.42, 0.24);
    this.noise(ctx, t + 0.02, 0.22, { filterType: 'highpass', freq: 2600, q: 0.9, gain: 0.14 });
    const notes = [293.66, 440.0, 587.33, 739.99, 880.0, 1174.66];
    notes.forEach((f, i) => this.pluck(ctx, t + 0.03 + i * 0.048, f, 0.21, 0.44));
    this.bell(ctx, t + 0.14, 880.0, 0.15, 0.55);
    this.bell(ctx, t + 0.22, 1174.66, 0.16, 0.58);
  }

  private sfxPlayStraightFlush(ctx: AudioContext, t: number) {
    // Grandest celebration: resonant festive drum + shimmering gong + full guzheng sweep + royal bell chord
    this.drum(ctx, t, 98, 0.56, 0.38);
    this.drum(ctx, t + 0.13, 146, 0.46, 0.30);
    // Warm festive gong shimmer (inharmonic low-mid partials, low-passed so never harsh)
    this.tone(ctx, t + 0.02, 0.78, 220, { type: 'triangle', gain: 0.20, lpFreq: 1800 });
    this.tone(ctx, t + 0.02, 0.65, 311, { type: 'sine', gain: 0.14 });
    this.noise(ctx, t + 0.02, 0.36, { filterType: 'bandpass', freq: 2400, endFreq: 3800, q: 1.2, gain: 0.16 });

    const sweep = [293.66, 369.99, 440.0, 493.88, 587.33, 739.99, 880.0, 1174.66];
    sweep.forEach((f, i) => this.pluck(ctx, t + 0.03 + i * 0.044, f, 0.21, 0.50));
    this.bell(ctx, t + 0.28, 1174.66, 0.18, 0.68);
    this.bell(ctx, t + 0.36, 1479.98, 0.16, 0.68);
  }

  private sfxPass(ctx: AudioContext, t: number) {
    // Gentle double wooden table knock
    this.tone(ctx, t, 0.055, 290, { type: 'sine', endFreq: 210, gain: 0.20, attack: 0.002 });
    this.tone(ctx, t + 0.075, 0.055, 250, { type: 'sine', endFreq: 185, gain: 0.16, attack: 0.002 });
  }

  private sfxMyTurn(ctx: AudioContext, t: number) {
    // Gentle Lucky-Cat bell chime: A5 -> D6
    this.bell(ctx, t, 880.0, 0.13, 0.24);
    this.bell(ctx, t + 0.09, 1174.66, 0.14, 0.30);
  }

  private sfxCallCard(ctx: AudioContext, t: number) {
    // Ceremonial stamp + clear pentatonic call chime
    this.drum(ctx, t, 155, 0.30, 0.16);
    this.pluck(ctx, t + 0.03, 659.25, 0.19, 0.30); // E5
    this.pluck(ctx, t + 0.11, 880.0, 0.22, 0.36);  // A5
    this.bell(ctx, t + 0.12, 1318.5, 0.10, 0.36);
  }

  private sfxTeamReveal(ctx: AudioContext, t: number) {
    const notes = [739.99, 987.77, 1174.66]; // F#5 B5 D6
    notes.forEach((f, i) => {
      this.pluck(ctx, t + i * 0.065, f, 0.18, 0.34);
      this.bell(ctx, t + i * 0.065, f, 0.09, 0.38);
    });
  }

  private sfxTributeExchange(ctx: AudioContext, t: number) {
    this.noise(ctx, t, 0.10, { filterType: 'bandpass', freq: 1500, endFreq: 2600, q: 1.5, gain: 0.20 });
    this.pluck(ctx, t + 0.04, 587.33, 0.16, 0.26);
    this.bell(ctx, t + 0.10, 880.0, 0.12, 0.30);
  }

  private sfxBoardFlip(ctx: AudioContext, t: number, index = 0) {
    const shift = 1 + index * 0.07;
    this.noise(ctx, t, 0.068, {
      filterType: 'bandpass',
      freq: 2200 * shift,
      endFreq: 1100 * shift,
      q: 1.5,
      gain: 0.26,
    });
    this.tone(ctx, t + 0.015, 0.065, 380 * shift, { type: 'triangle', endFreq: 210, gain: 0.14, attack: 0.002 });
  }

  private sfxBet(ctx: AudioContext, t: number) {
    // Crisp ceramic/jade poker chip clinks
    const pings = [
      { dt: 0, f: 2450, g: 0.13 },
      { dt: 0.036, f: 3120, g: 0.11 },
      { dt: 0.072, f: 2740, g: 0.09 },
    ];
    for (const p of pings) {
      this.tone(ctx, t + p.dt, 0.055, p.f, { type: 'sine', gain: p.g, attack: 0.0015 });
      this.tone(ctx, t + p.dt, 0.038, p.f * 1.48, { type: 'sine', gain: p.g * 0.45, attack: 0.001 });
    }
    this.noise(ctx, t, 0.04, { filterType: 'bandpass', freq: 3400, q: 2.0, gain: 0.12 });
  }

  private sfxFold(ctx: AudioContext, t: number) {
    this.noise(ctx, t, 0.12, { filterType: 'lowpass', freq: 1400, endFreq: 420, q: 1.0, gain: 0.22 });
    this.tone(ctx, t, 0.10, 260, { type: 'sine', endFreq: 150, gain: 0.10 });
  }

  private sfxAllIn(ctx: AudioContext, t: number) {
    // Dramatic chip-stack cascade + ceremonial drum thud + rising fifth tension
    this.drum(ctx, t, 118, 0.48, 0.30);
    for (let i = 0; i < 5; i++) {
      this.tone(ctx, t + 0.02 + i * 0.032, 0.06, 2300 + i * 240, { type: 'sine', gain: 0.11, attack: 0.0015 });
    }
    this.pluck(ctx, t + 0.08, 440.0, 0.20, 0.40);
    this.pluck(ctx, t + 0.15, 659.25, 0.22, 0.44);
    this.bell(ctx, t + 0.20, 880.0, 0.15, 0.48);
  }

  private sfxEliminate(ctx: AudioContext, t: number) {
    // Solemn resonant wooden gong + descending minor-feel pentatonic cadence
    this.drum(ctx, t, 102, 0.38, 0.34);
    const notes = [440.0, 369.99, 293.66]; // A4 F#4 D4
    notes.forEach((f, i) => this.pluck(ctx, t + 0.04 + i * 0.11, f, 0.18, 0.36));
  }

  private sfxWin(ctx: AudioContext, t: number) {
    // Joyful Chinese pentatonic victory cadence: D5 F#5 A5 B5 D6
    const notes = [587.33, 739.99, 880.0, 987.77, 1174.66];
    notes.forEach((f, i) => {
      const at = t + i * 0.072;
      this.pluck(ctx, at, f, 0.20, 0.42);
      if (i >= 3) this.bell(ctx, at, f, 0.12, 0.50);
    });
  }

  private sfxLose(ctx: AudioContext, t: number) {
    // Warm, gentle, non-harsh descending cadence: A4 F#4 E4 D4
    const notes = [440.0, 369.99, 329.63, 293.66];
    notes.forEach((f, i) => {
      this.pluck(ctx, t + i * 0.105, f, 0.15, 0.38);
    });
  }

  private sfxChampion(ctx: AudioContext, t: number) {
    // Festive celebratory champion fanfare
    this.drum(ctx, t, 110, 0.48, 0.34);
    this.drum(ctx, t + 0.16, 146, 0.40, 0.28);
    const notes = [587.33, 739.99, 880.0, 1174.66, 987.77, 1174.66, 1479.98];
    notes.forEach((f, i) => {
      const at = t + 0.03 + i * 0.078;
      this.pluck(ctx, at, f, 0.21, 0.48);
      if (i === 3 || i >= 5) this.bell(ctx, at, f, 0.14, 0.62);
    });
  }

  // --- Tea-Parlor Fullscreen Emote Synced Cues ---

  private sfxEmoteTea(ctx: AudioContext, t: number) {
    // Porcelain gaiwan lid clink -> gentle warm tea pour/steam -> serene pentatonic chime
    this.bell(ctx, t + 0.11, 1760.0, 0.13, 0.28);
    this.bell(ctx, t + 0.17, 2349.32, 0.09, 0.24);
    this.noise(ctx, t + 0.22, 0.46, { filterType: 'bandpass', freq: 920, endFreq: 2150, q: 1.5, gain: 0.17, attack: 0.08 });
    const notes = [587.33, 739.99, 880.0]; // D5 F#5 A5
    notes.forEach((f, i) => {
      this.pluck(ctx, t + 0.54 + i * 0.13, f, 0.17, 0.52);
    });
    this.bell(ctx, t + 0.80, 1174.66, 0.10, 0.56);
  }

  private sfxEmoteFortune(ctx: AudioContext, t: number) {
    // Lucky-cat collar bell double ring -> cascading copper coin jingles -> celebratory flourish
    this.bell(ctx, t + 0.06, 1174.66, 0.18, 0.36);
    this.bell(ctx, t + 0.19, 1567.98, 0.19, 0.40);
    const coins = [2580, 3180, 2860, 3520, 2940, 3760, 3340];
    coins.forEach((f, i) => {
      const at = t + 0.24 + i * 0.082;
      this.tone(ctx, at, 0.11, f, { type: 'sine', gain: 0.10, attack: 0.002 });
      this.tone(ctx, at, 0.08, f * 1.47, { type: 'sine', gain: 0.055, attack: 0.002 });
    });
    const notes = [587.33, 739.99, 880.0, 1174.66, 1479.98];
    notes.forEach((f, i) => this.pluck(ctx, t + 0.36 + i * 0.095, f, 0.19, 0.44));
  }

  private sfxEmoteHurry(ctx: AudioContext, t: number) {
    // Teahouse storyteller gavel double slam -> brisk bamboo clapper nudge
    const slam = (at: number, pitch: number, gain: number) => {
      this.drum(ctx, at, pitch, gain, 0.22);
      this.tone(ctx, at, 0.11, pitch * 3.5, { type: 'triangle', endFreq: pitch * 1.6, gain: 0.30, attack: 0.002 });
      this.noise(ctx, at, 0.075, { filterType: 'bandpass', freq: 1700, endFreq: 950, q: 1.8, gain: 0.40 });
    };
    slam(t + 0.13, 165, 0.50);
    slam(t + 0.41, 185, 0.54);
    for (const [dt, f] of [[0.68, 920], [0.80, 1080]] as const) {
      this.tone(ctx, t + dt, 0.055, f, { type: 'triangle', endFreq: f * 0.65, gain: 0.20, attack: 0.002 });
      this.noise(ctx, t + dt, 0.04, { filterType: 'bandpass', freq: 2400, q: 2.2, gain: 0.24 });
    }
  }

  private sfxEmoteAdmire(ctx: AudioContext, t: number) {
    // Silk folding fan crisp snap open -> graceful ascending pipa/guzheng arpeggio -> warm jade chime
    this.noise(ctx, t + 0.12, 0.19, { filterType: 'bandpass', freq: 720, endFreq: 3300, q: 1.3, gain: 0.34, attack: 0.015 });
    this.tone(ctx, t + 0.12, 0.07, 420, { type: 'triangle', endFreq: 860, gain: 0.12, attack: 0.004 });
    const notes = [659.25, 739.99, 880.0, 987.77, 1174.66]; // E5 F#5 A5 B5 D6
    notes.forEach((f, i) => this.pluck(ctx, t + 0.24 + i * 0.088, f, 0.19, 0.44));
    this.bell(ctx, t + 0.64, 1174.66, 0.15, 0.58);
  }

  private sfxEmoteCheer(ctx: AudioContext, t: number) {
    // Sizzling fuse -> staggered festive firecracker crackles -> ceremonial drum + warm gong
    this.noise(ctx, t + 0.04, 0.19, { filterType: 'highpass', freq: 3300, q: 1.0, gain: 0.14 });
    const pops = [0.22, 0.30, 0.37, 0.46, 0.53, 0.61, 0.69];
    pops.forEach((dt, i) => {
      const at = t + dt;
      this.noise(ctx, at, 0.055, { filterType: 'bandpass', freq: 1950 + (i % 3) * 420, q: 1.4, gain: 0.36 });
      this.tone(ctx, at, 0.06, 220 + (i % 2) * 55, { type: 'sine', endFreq: 75, gain: 0.24, attack: 0.002 });
    });
    this.drum(ctx, t + 0.76, 108, 0.52, 0.36);
    this.drum(ctx, t + 0.90, 146, 0.42, 0.28);
    this.tone(ctx, t + 0.78, 0.85, 220, { type: 'triangle', gain: 0.18, lpFreq: 1700 });
    this.tone(ctx, t + 0.78, 0.72, 311, { type: 'sine', gain: 0.13 });
    this.bell(ctx, t + 0.88, 1174.66, 0.16, 0.62);
    this.bell(ctx, t + 0.98, 1479.98, 0.14, 0.60);
  }

  private sfxEmoteChill(ctx: AudioContext, t: number) {
    // Tipped teacup knock & tea splash -> comic descending string slide -> autumn wind sigh
    this.tone(ctx, t + 0.16, 0.10, 540, { type: 'sine', endFreq: 260, gain: 0.20, attack: 0.003 });
    this.noise(ctx, t + 0.19, 0.28, { filterType: 'lowpass', freq: 1850, endFreq: 420, q: 0.9, gain: 0.30 });
    this.tone(ctx, t + 0.30, 0.48, 493.88, { type: 'triangle', endFreq: 220.0, gain: 0.22, lpFreq: 1900 });
    const sigh = [440.0, 369.99, 293.66, 246.94];
    sigh.forEach((f, i) => this.pluck(ctx, t + 0.36 + i * 0.125, f, 0.15, 0.38));
    this.noise(ctx, t + 0.76, 0.42, { filterType: 'bandpass', freq: 620, endFreq: 340, q: 1.6, gain: 0.14, attack: 0.08 });
  }
}

export const audioEngine = new AudioEngine();
