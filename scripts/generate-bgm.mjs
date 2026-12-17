#!/usr/bin/env node
/**
 * Original procedural synthesizer for FFP-Game background music:
 * "招财茶叙 / Lucky Cat Parlor" — 16 bars at 96 BPM (40.000s exact seamless loop),
 * D Major Pentatonic (D-E-F#-A-B) new-Chinese festive parlor lounge track.
 *
 * License: CC0 1.0 / Project Original (authored specifically for FFP-Game).
 * Usage: node scripts/generate-bgm.mjs
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, unlinkSync, writeFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'client', 'public', 'audio');
const WAV_PATH = path.join(OUT_DIR, '.bgm-parlor-tmp.wav');
const MP3_PATH = path.join(OUT_DIR, 'bgm-parlor.mp3');

const SR = 32000;
const BPM = 96;
const BEAT = 60 / BPM; // 0.625s
const BAR = BEAT * 4;  // 2.500s
const BARS = 16;
const LOOP_SEC = BARS * BAR; // 40.000s
const LOOP_SAMPLES = Math.round(LOOP_SEC * SR);
const TOTAL_SAMPLES = LOOP_SAMPLES * 2; // Render 2 full cycles; extract 2nd for exact seamless reverb wrap!

// Deterministic PRNG (Mulberry32) so output is 100% reproducible
let seed = 0x20260888;
function rand() {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const NOTE_SEMI = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4,
  F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
};

function midi(note) {
  const m = /^([A-G][#b]?)(-?\d)$/.exec(note);
  if (!m) throw new Error(`Bad note: ${note}`);
  return (Number(m[2]) + 1) * 12 + NOTE_SEMI[m[1]];
}

function mtof(m) {
  return 440 * Math.pow(2, (m - 69) / 12);
}

const bufL = new Float64Array(TOTAL_SAMPLES);
const bufR = new Float64Array(TOTAL_SAMPLES);

function addMono(samples, startSample, gain, pan = 0) {
  const angle = (pan + 1) * 0.25 * Math.PI;
  const gL = gain * Math.cos(angle);
  const gR = gain * Math.sin(angle);
  const len = samples.length;
  for (let i = 0; i < len; i++) {
    const idx = startSample + i;
    if (idx >= TOTAL_SAMPLES) break;
    const s = samples[i];
    bufL[idx] += s * gL;
    bufR[idx] += s * gR;
  }
}

/**
 * Physical-modeled Karplus-Strong plucked string (Guzheng / Ruan / Bass)
 * with fractional delay, pluck-position comb, warmth damping & optional pitch glide.
 */
function synthPluck(freq, durSec, {
  brightness = 0.72,
  damping = 0.9945,
  pluckPos = 0.24,
  bendSemis = 0,
  bendMs = 90,
  bodyBoost = 0.28,
} = {}) {
  const n = Math.min(Math.round(durSec * SR), SR * 4);
  const out = new Float64Array(n);
  const period = SR / freq;
  const delayLen = Math.max(4, Math.ceil(period) + 4);
  const line = new Float64Array(delayLen);

  // Filtered noise burst excitation (silk/nylon pluck texture)
  let lp = 0;
  const alpha = Math.min(0.95, Math.max(0.08, brightness));
  const initLen = Math.max(2, Math.floor(period));
  const raw = new Float64Array(initLen);
  for (let i = 0; i < initLen; i++) {
    const white = rand() * 2 - 1;
    lp = lp + alpha * (white - lp);
    raw[i] = lp;
  }
  // Pluck-position comb filter: simulates plucking at fraction of string length
  const combOffset = Math.max(1, Math.round(initLen * pluckPos));
  let mean = 0;
  for (let i = 0; i < initLen; i++) {
    line[i] = raw[i] - 0.65 * raw[(i + combOffset) % initLen];
    mean += line[i];
  }
  mean /= initLen;
  for (let i = 0; i < initLen; i++) line[i] -= mean;

  // Soft low-pass body resonator (biquad-like 1-pole cascade)
  let writeIdx = initLen % delayLen;
  let prevSample = line[(writeIdx - 1 + delayLen) % delayLen];
  let body1 = 0;
  let body2 = 0;
  const bendSamples = Math.max(1, Math.round((bendMs / 1000) * SR));

  for (let i = 0; i < n; i++) {
    // Optional gentle upward pitch ornament (古筝揉弦/滑音)
    let curPeriod = period;
    if (bendSemis !== 0 && i < bendSamples) {
      const t = i / bendSamples;
      const semiOffset = bendSemis * (1 - t) * (1 - t);
      curPeriod = SR / (freq * Math.pow(2, semiOffset / 12));
    }

    let readPos = writeIdx - curPeriod;
    while (readPos < 0) readPos += delayLen;
    const r0 = Math.floor(readPos) % delayLen;
    const r1 = (r0 + 1) % delayLen;
    const frac = readPos - Math.floor(readPos);
    const delayed = line[r0] * (1 - frac) + line[r1] * frac;

    // Two-point averaging lowpass + energy damping
    const filtered = damping * (0.56 * delayed + 0.44 * prevSample);
    prevSample = delayed;
    line[writeIdx] = filtered;
    writeIdx = (writeIdx + 1) % delayLen;

    // Gentle wooden soundboard warmth
    body1 += 0.14 * (filtered - body1);
    body2 += 0.045 * (body1 - body2);
    const shaped = filtered + bodyBoost * (body1 - body2);

    // Smooth fade-in (3ms) and fade-out tail (40ms)
    let env = 1;
    if (i < 96) env = i / 96;
    if (i > n - 1280) env *= (n - i) / 1280;
    out[i] = shaped * env;
  }
  return out;
}

/**
 * Warm breathy Bamboo Flute (竹笛 / 箫)
 */
function synthFlute(freq, durSec) {
  const n = Math.round(durSec * SR);
  const out = new Float64Array(n);
  let phase = 0;
  let bp1 = 0;
  let bp2 = 0;
  const attack = Math.min(Math.round(0.11 * SR), Math.floor(n * 0.35));
  const release = Math.min(Math.round(0.18 * SR), Math.floor(n * 0.4));

  for (let i = 0; i < n; i++) {
    const t = i / SR;
    // Delayed warm vibrato
    const vibDepth = Math.min(1, Math.max(0, (t - 0.14) / 0.25)) * 0.0055;
    const f = freq * (1 + vibDepth * Math.sin(2 * Math.PI * 5.2 * t));
    phase += (2 * Math.PI * f) / SR;

    // Breath envelope
    let env = 1;
    if (i < attack) env = Math.sin((i / attack) * Math.PI * 0.5);
    else if (i > n - release) env = Math.sin(((n - i) / release) * Math.PI * 0.5);

    // Gentle flute harmonic spectrum
    const tone =
      Math.sin(phase) * 0.78 +
      Math.sin(phase * 2) * 0.18 +
      Math.sin(phase * 3) * 0.045 +
      Math.sin(phase * 4) * 0.012;

    // Soft filtered breath air
    const noise = rand() * 2 - 1;
    bp1 += 0.28 * (noise - bp1);
    bp2 += 0.09 * (bp1 - bp2);
    const air = (bp1 - bp2) * 0.09;

    out[i] = (tone + air) * env;
  }
  return out;
}

/**
 * Soft hollow wooden clapper / muyu (轻木鱼)
 */
function synthWoodblock(pitchHz = 560) {
  const n = Math.round(0.09 * SR);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const env = Math.exp(-t * 58);
    const click = Math.exp(-t * 320) * (rand() * 2 - 1) * 0.18;
    const body =
      Math.sin(2 * Math.PI * pitchHz * t) * 0.72 +
      Math.sin(2 * Math.PI * pitchHz * 2.18 * t) * 0.22 * Math.exp(-t * 35);
    out[i] = (body * env + click) * (i < 16 ? i / 16 : 1);
  }
  return out;
}

/**
 * Delicate Lucky-Cat bronze bell sparkle (招财猫小铜铃)
 */
function synthBell(freq = 1760) {
  const n = Math.round(0.85 * SR);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const s =
      Math.sin(2 * Math.PI * freq * t) * Math.exp(-t * 5.2) * 0.65 +
      Math.sin(2 * Math.PI * freq * 2.756 * t) * Math.exp(-t * 11.5) * 0.24 +
      Math.sin(2 * Math.PI * freq * 5.404 * t) * Math.exp(-t * 19.0) * 0.08;
    out[i] = s * (i < 24 ? i / 24 : 1);
  }
  return out;
}

// ---------- Score: 16 Bars in D Major Pentatonic (96 BPM) ----------
// Helper: schedule a note in BOTH cycle 0 and cycle 1 so reverb wraps seamlessly
function scheduleNote(beatPos, samples, gain, pan) {
  const baseSample = Math.round(beatPos * BEAT * SR);
  addMono(samples, baseSample, gain, pan);
  addMono(samples, baseSample + LOOP_SAMPLES, gain, pan);
}

// 1. Guzheng Lead Melody [beat, note, durBeats, velocity, bendSemis]
const guzhengLead = [
  // Section A (Bars 1-4: beat 0..16) — cheerful inviting motif
  [0.0, 'A4', 1.5, 0.90, 0],
  [1.5, 'B4', 0.5, 0.72, 0],
  [2.0, 'D5', 1.0, 0.95, -1.5],
  [3.0, 'E5', 1.0, 0.84, 0],

  [4.0, 'F#5', 1.5, 0.96, 0],
  [5.5, 'E5', 0.5, 0.76, 0],
  [6.0, 'D5', 1.5, 0.88, 0],
  [7.5, 'B4', 0.5, 0.72, 0],

  [8.0, 'A4', 1.0, 0.86, 0],
  [9.0, 'B4', 1.0, 0.80, 0],
  [10.0, 'D5', 1.5, 0.90, 0],
  [11.5, 'B4', 0.5, 0.70, 0],

  [12.0, 'A4', 2.0, 0.86, -1.0],
  [14.0, 'F#4', 1.0, 0.78, 0],
  [15.0, 'E4', 1.0, 0.74, 0],

  // Section A' (Bars 5-8: beat 16..32) — bright upward answer
  [16.0, 'D4', 1.0, 0.88, 0],
  [17.0, 'F#4', 1.0, 0.84, 0],
  [18.0, 'A4', 1.5, 0.92, 0],
  [19.5, 'B4', 0.5, 0.74, 0],

  [20.0, 'D5', 1.5, 0.95, 0],
  [21.5, 'F#5', 0.5, 0.82, 0],
  [22.0, 'E5', 1.5, 0.90, 0],
  [23.5, 'D5', 0.5, 0.75, 0],

  [24.0, 'B4', 1.0, 0.86, 0],
  [25.0, 'D5', 1.0, 0.88, 0],
  [26.0, 'E5', 1.5, 0.92, -1.5],
  [27.5, 'F#5', 0.5, 0.80, 0],

  [28.0, 'D5', 2.5, 0.96, 0],
  // Gentle descending guzheng turnaround ripple
  [30.5, 'B4', 0.5, 0.65, 0],
  [31.0, 'A4', 0.5, 0.62, 0],
  [31.5, 'F#4', 0.5, 0.58, 0],

  // Section B (Bars 9-12: beat 32..48) — lighter guzheng broken-chord backing while flute sings
  [32.0, 'B4', 1.0, 0.66, 0],
  [33.0, 'D5', 1.0, 0.60, 0],
  [34.0, 'F#5', 1.5, 0.68, 0],
  [35.5, 'D5', 0.5, 0.52, 0],

  [36.0, 'A4', 1.0, 0.64, 0],
  [37.0, 'D5', 1.0, 0.58, 0],
  [38.0, 'F#5', 1.5, 0.66, 0],
  [39.5, 'E5', 0.5, 0.54, 0],

  [40.0, 'B4', 1.0, 0.64, 0],
  [41.0, 'E5', 1.0, 0.60, 0],
  [42.0, 'D5', 1.5, 0.66, 0],
  [43.5, 'B4', 0.5, 0.52, 0],

  [44.0, 'A4', 1.5, 0.70, 0],
  [45.5, 'B4', 0.5, 0.62, 0],
  [46.0, 'D5', 1.0, 0.72, 0],
  [47.0, 'E5', 1.0, 0.74, 0],

  // Section A'' (Bars 13-16: beat 48..64) — joyful return & silky turnaround
  [48.0, 'F#5', 1.5, 0.96, -1.5],
  [49.5, 'E5', 0.5, 0.78, 0],
  [50.0, 'D5', 1.0, 0.90, 0],
  [51.0, 'B4', 1.0, 0.82, 0],

  [52.0, 'A4', 1.5, 0.90, 0],
  [53.5, 'B4', 0.5, 0.76, 0],
  [54.0, 'D5', 1.5, 0.92, 0],
  [55.5, 'E5', 0.5, 0.78, 0],

  [56.0, 'F#5', 1.0, 0.92, 0],
  [57.0, 'E5', 1.0, 0.85, 0],
  [58.0, 'D5', 1.0, 0.86, 0],
  [59.0, 'B4', 1.0, 0.80, 0],

  [60.0, 'D5', 2.0, 0.94, 0],
  [62.0, 'A4', 1.0, 0.76, 0],
  [63.0, 'F#4', 0.5, 0.68, 0],
  [63.5, 'A4', 0.5, 0.72, 0],
];

// Graceful pentatonic guzheng glissando sweeps at phrase transitions (bar 8.5 & bar 15.75)
const glissRuns = [
  { startBeat: 15.5, notes: ['D4', 'E4', 'F#4', 'A4'], step: 0.11, vel: 0.42 },
  { startBeat: 31.45, notes: ['D4', 'F#4', 'A4', 'B4', 'D5'], step: 0.10, vel: 0.46 },
  { startBeat: 47.5, notes: ['A4', 'B4', 'D5', 'E5'], step: 0.11, vel: 0.44 },
  { startBeat: 63.45, notes: ['D4', 'E4', 'F#4', 'A4'], step: 0.12, vel: 0.40 },
];

// 2. Bamboo Flute Counter-Melody (enters gracefully in Section B & tail of A'')
const fluteNotes = [
  [32.0, 'F#5', 2.0, 0.82],
  [34.0, 'E5', 1.0, 0.76],
  [35.0, 'D5', 1.0, 0.74],
  [36.0, 'A5', 2.0, 0.85],
  [38.0, 'F#5', 1.5, 0.78],
  [39.5, 'E5', 0.5, 0.68],
  [40.0, 'D5', 1.5, 0.80],
  [41.5, 'B4', 0.5, 0.68],
  [42.0, 'E5', 2.0, 0.80],
  [44.0, 'D5', 1.5, 0.76],
  [45.5, 'B4', 0.5, 0.68],
  [46.0, 'A4', 2.0, 0.74],
  // Warm harmony echo in bar 15-16
  [56.0, 'A5', 1.5, 0.64],
  [57.5, 'F#5', 0.5, 0.56],
  [58.0, 'E5', 1.5, 0.60],
  [59.5, 'D5', 0.5, 0.54],
  [60.0, 'D5', 3.0, 0.62],
];

// 3. Chord progression per bar (Bass + Ruan gentle arpeggio accompaniment)
const barChords = [
  { bass: 'D2', arp: ['D3', 'A3', 'F#4', 'A3', 'D4', 'A3', 'F#4', 'A3'] }, // Bar 1: D
  { bass: 'B1', arp: ['B2', 'F#3', 'D4', 'F#3', 'B3', 'F#3', 'D4', 'F#3'] }, // Bar 2: Bm
  { bass: 'G2', arp: ['G3', 'D4', 'B3', 'D4', 'E4', 'D4', 'B3', 'D4'] }, // Bar 3: G6/9
  { bass: 'A2', arp: ['A3', 'E4', 'A3', 'F#4', 'E4', 'A3', 'E4', 'A3'] }, // Bar 4: A6

  { bass: 'D2', arp: ['D3', 'A3', 'F#4', 'A3', 'D4', 'A3', 'E4', 'A3'] }, // Bar 5: D
  { bass: 'F#2', arp: ['F#3', 'A3', 'D4', 'A3', 'F#4', 'A3', 'D4', 'A3'] }, // Bar 6: D/F#
  { bass: 'E2', arp: ['E3', 'B3', 'E4', 'B3', 'D4', 'B3', 'E4', 'B3'] }, // Bar 7: Em7
  { bass: 'A2', arp: ['A3', 'E4', 'F#4', 'E4', 'D4', 'A3', 'E4', 'A3'] }, // Bar 8: A6->D

  { bass: 'B1', arp: ['B2', 'F#3', 'D4', 'F#3', 'B3', 'F#3', 'D4', 'A3'] }, // Bar 9: Bm7
  { bass: 'F#2', arp: ['F#3', 'A3', 'D4', 'A3', 'E4', 'A3', 'D4', 'A3'] }, // Bar 10: F#m/D
  { bass: 'E2', arp: ['E3', 'B3', 'D4', 'B3', 'E4', 'B3', 'D4', 'B3'] }, // Bar 11: Em7
  { bass: 'A2', arp: ['A3', 'E4', 'A3', 'B3', 'D4', 'E4', 'A3', 'E4'] }, // Bar 12: Asus

  { bass: 'D2', arp: ['D3', 'A3', 'F#4', 'A3', 'D4', 'A3', 'F#4', 'A3'] }, // Bar 13: D
  { bass: 'B1', arp: ['B2', 'F#3', 'D4', 'F#3', 'A3', 'F#3', 'D4', 'F#3'] }, // Bar 14: Bm7
  { bass: 'E2', arp: ['E3', 'B3', 'D4', 'A3', 'E4', 'A3', 'B3', 'E4'] }, // Bar 15: Em7-A
  { bass: 'D2', arp: ['D3', 'A3', 'F#4', 'A3', 'D4', 'A3', 'E4', 'A3'] }, // Bar 16: D
];

console.log('Synthesizing Guzheng lead...');
for (const [beat, note, dur, vel, bend] of guzhengLead) {
  const freq = mtof(midi(note));
  const samples = synthPluck(freq, dur * BEAT + 1.1, {
    brightness: 0.68,
    damping: 0.9942,
    pluckPos: 0.22,
    bendSemis: bend,
    bendMs: 85,
    bodyBoost: 0.30,
  });
  const pan = 0.14 + ((midi(note) - 69) / 24) * 0.16;
  scheduleNote(beat, samples, 0.25 * vel, Math.max(-0.4, Math.min(0.4, pan)));
}

for (const run of glissRuns) {
  run.notes.forEach((note, idx) => {
    const freq = mtof(midi(note));
    const samples = synthPluck(freq, 1.25, {
      brightness: 0.72,
      damping: 0.994,
      pluckPos: 0.20,
      bodyBoost: 0.22,
    });
    scheduleNote(run.startBeat + idx * run.step, samples, 0.17 * run.vel, 0.15 + idx * 0.04);
  });
}

console.log('Synthesizing Bamboo Flute...');
for (const [beat, note, dur, vel] of fluteNotes) {
  const freq = mtof(midi(note));
  const samples = synthFlute(freq, dur * BEAT + 0.08);
  scheduleNote(beat, samples, 0.155 * vel, -0.10);
}

console.log('Synthesizing Ruan accompaniment & bass...');
barChords.forEach((bar, barIdx) => {
  const startBeat = barIdx * 4;
  // Warm plucked tea-house bass on beat 1 and gentle fifth/root pulse on beat 3
  const bassFreq = mtof(midi(bar.bass));
  const bass1 = synthPluck(bassFreq, 2.3, {
    brightness: 0.22,
    damping: 0.9965,
    pluckPos: 0.34,
    bodyBoost: 0.45,
  });
  scheduleNote(startBeat, bass1, 0.34, 0.0);

  const bass2 = synthPluck(bassFreq * 1.498, 1.5, {
    brightness: 0.18,
    damping: 0.995,
    pluckPos: 0.35,
    bodyBoost: 0.38,
  });
  scheduleNote(startBeat + 2.0, bass2, 0.17, 0.0);

  // Zhongruan eighth-note cozy parlor arpeggio
  bar.arp.forEach((note, eighth) => {
    const freq = mtof(midi(note));
    const accent = eighth === 0 ? 1.0 : eighth === 4 ? 0.85 : eighth % 2 === 0 ? 0.72 : 0.56;
    const micro = (rand() - 0.5) * 0.008; // subtle human feel
    const samples = synthPluck(freq, 0.95, {
      brightness: 0.42,
      damping: 0.9915,
      pluckPos: 0.30,
      bodyBoost: 0.35,
    });
    scheduleNote(startBeat + eighth * 0.5 + micro, samples, 0.125 * accent, -0.26);
  });
});

console.log('Synthesizing wooden percussion & lucky-cat bell...');
const muyuHi = synthWoodblock(610);
const muyuLo = synthWoodblock(470);
const bellD = synthBell(mtof(midi('D6')));
const bellA = synthBell(mtof(midi('A5')));

for (let bar = 0; bar < BARS; bar++) {
  const b = bar * 4;
  // Gentle understated parlor woodblock pulse
  scheduleNote(b + 1.0, muyuLo, 0.062, 0.22);
  scheduleNote(b + 2.5, muyuHi, 0.042, 0.26);
  scheduleNote(b + 3.0, muyuLo, 0.056, 0.22);
  if (bar % 2 === 1) {
    scheduleNote(b + 3.5, muyuHi, 0.036, 0.28);
  }
  // Sparkling lucky-cat bell accent at phrase starts
  if (bar % 4 === 0) {
    scheduleNote(b, bar === 8 ? bellA : bellD, 0.042, -0.24);
  }
}

console.log('Applying lush stereo parlor reverb...');
function applyStereoReverb(inL, inR, wet = 0.24) {
  const outL = new Float64Array(inL.length);
  const outR = new Float64Array(inR.length);
  const combDelaysL = [1117, 1361, 1613, 1877];
  const combDelaysR = [1151, 1399, 1657, 1907];
  const combGains = [0.76, 0.74, 0.72, 0.70];
  const apDelaysL = [227, 439];
  const apDelaysR = [241, 457];

  function processChannel(input, output, cDelays, aDelays) {
    const combs = cDelays.map(d => ({ buf: new Float64Array(d), idx: 0, lp: 0 }));
    const aps = aDelays.map(d => ({ buf: new Float64Array(d), idx: 0 }));
    const n = input.length;

    for (let i = 0; i < n; i++) {
      const x = input[i];
      let sum = 0;
      for (let c = 0; c < combs.length; c++) {
        const comb = combs[c];
        const y = comb.buf[comb.idx];
        // Warm damped comb feedback
        comb.lp = 0.72 * y + 0.28 * comb.lp;
        comb.buf[comb.idx] = x + comb.lp * combGains[c];
        comb.idx = (comb.idx + 1) % comb.buf.length;
        sum += y;
      }
      let rev = sum * 0.25;
      for (let a = 0; a < aps.length; a++) {
        const ap = aps[a];
        const bufOut = ap.buf[ap.idx];
        const y = -0.5 * rev + bufOut;
        ap.buf[ap.idx] = rev + 0.5 * bufOut;
        ap.idx = (ap.idx + 1) % ap.buf.length;
        rev = y;
      }
      output[i] = x * (1 - wet * 0.35) + rev * wet;
    }
  }

  // Slight crossfeed into reverb for cozy room cohesion
  const revInL = new Float64Array(inL.length);
  const revInR = new Float64Array(inR.length);
  for (let i = 0; i < inL.length; i++) {
    revInL[i] = inL[i] * 0.85 + inR[i] * 0.15;
    revInR[i] = inR[i] * 0.85 + inL[i] * 0.15;
  }
  processChannel(revInL, outL, combDelaysL, apDelaysL);
  processChannel(revInR, outR, combDelaysR, apDelaysR);
  return [outL, outR];
}

const [wetL, wetR] = applyStereoReverb(bufL, bufR, 0.24);

// Extract exact 2nd full loop cycle [LOOP_SAMPLES .. 2*LOOP_SAMPLES)
// so bar 16's natural reverb & string decay wraps smoothly into bar 1!
const loopL = wetL.subarray(LOOP_SAMPLES, LOOP_SAMPLES * 2);
const loopR = wetR.subarray(LOOP_SAMPLES, LOOP_SAMPLES * 2);

// Warm high-shelf smoothing + gentle DC blocker
let dcL = 0, dcR = 0, prevInL = 0, prevInR = 0, lpL = 0, lpR = 0;
for (let i = 0; i < LOOP_SAMPLES; i++) {
  const xL = loopL[i];
  const xR = loopR[i];
  dcL = xL - prevInL + 0.997 * dcL;
  dcR = xR - prevInR + 0.997 * dcR;
  prevInL = xL;
  prevInR = xR;
  // Gentle warmth filter (~6.5kHz subtle smoothing)
  lpL += 0.62 * (dcL - lpL);
  lpR += 0.62 * (dcR - lpR);
  loopL[i] = lpL;
  loopR[i] = lpR;
}

// Measure RMS and normalize to polite, restrained parlor level (-20.5 dBFS RMS)
// so even on iOS where <audio>.volume is fixed, the track stays soft and pleasant.
let sqSum = 0;
for (let i = 0; i < LOOP_SAMPLES; i++) {
  sqSum += loopL[i] * loopL[i] + loopR[i] * loopR[i];
}
const rms = Math.sqrt(sqSum / (LOOP_SAMPLES * 2));
const targetRms = Math.pow(10, -20.5 / 20); // ~0.0944
const scale = targetRms / (rms || 1);

let peak = 0;
for (let i = 0; i < LOOP_SAMPLES; i++) {
  // Soft tanh headroom ceiling around -7 dBFS (~0.45)
  const sL = Math.tanh((loopL[i] * scale) / 0.45) * 0.45;
  const sR = Math.tanh((loopR[i] * scale) / 0.45) * 0.45;
  loopL[i] = sL;
  loopR[i] = sR;
  peak = Math.max(peak, Math.abs(sL), Math.abs(sR));
}

// Micro crossfade (128 samples = 4ms) across loop seam for mathematically clickless wrap
const seam = 128;
for (let i = 0; i < seam; i++) {
  const alpha = i / seam;
  // Blend end sample slightly toward start sample continuity
  const prevEndL = wetL[LOOP_SAMPLES - seam + i] * scale;
  const prevEndR = wetR[LOOP_SAMPLES - seam + i] * scale;
  const cL = Math.tanh(prevEndL / 0.45) * 0.45;
  const cR = Math.tanh(prevEndR / 0.45) * 0.45;
  loopL[i] = loopL[i] * alpha + cL * (1 - alpha);
  loopR[i] = loopR[i] * alpha + cR * (1 - alpha);
}

// Write 16-bit stereo PCM WAV
mkdirSync(OUT_DIR, { recursive: true });
const dataBytes = LOOP_SAMPLES * 2 * 2;
const wav = Buffer.alloc(44 + dataBytes);
wav.write('RIFF', 0);
wav.writeUInt32LE(36 + dataBytes, 4);
wav.write('WAVE', 8);
wav.write('fmt ', 12);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20); // PCM
wav.writeUInt16LE(2, 22); // Stereo
wav.writeUInt32LE(SR, 24);
wav.writeUInt32LE(SR * 4, 28);
wav.writeUInt16LE(4, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(dataBytes, 40);

let offset = 44;
for (let i = 0; i < LOOP_SAMPLES; i++) {
  const vL = Math.max(-1, Math.min(1, loopL[i]));
  const vR = Math.max(-1, Math.min(1, loopR[i]));
  wav.writeInt16LE(Math.round(vL * 32767), offset);
  wav.writeInt16LE(Math.round(vR * 32767), offset + 2);
  offset += 4;
}
writeFileSync(WAV_PATH, wav);

console.log(`Peak: ${(20 * Math.log10(peak)).toFixed(1)} dBFS, Encoding compact MP3 via ffmpeg...`);
execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error',
  '-i', WAV_PATH,
  '-codec:a', 'libmp3lame',
  '-b:a', '64k',
  '-ar', String(SR),
  '-ac', '2',
  '-metadata', 'title=Lucky Cat Parlor (Original BGM)',
  '-metadata', 'artist=FFP-Game Original',
  '-metadata', 'comment=CC0 1.0 / Original Procedural Composition for FFP-Game',
  MP3_PATH,
]);
unlinkSync(WAV_PATH);

const sizeKb = (statSync(MP3_PATH).size / 1024).toFixed(1);
console.log(`Generated ${MP3_PATH} (${sizeKb} KB, ${LOOP_SEC.toFixed(3)}s seamless loop)`);
