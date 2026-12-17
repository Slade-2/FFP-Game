import { statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HoldemState } from '../server/holdem';
import { EMOTE_KINDS } from '../server/room';
import type { TributeState } from '../server/tribute';
import { AudioEngine, BGM_URL, findAudioStartOffset } from '../client/src/audio';
import { EMOTE_LIST, EMOTE_SPECS, getEmoteSpec } from '../client/src/emotes';
import {
  classifyGameOutcome,
  createBannerEffect,
  createBigPlayEffect,
  diffHoldemState,
  diffTributeState,
  getPlayEffect,
} from '../client/src/experience';
import {
  DEFAULT_PREFERENCES,
  isAnimationsEffective,
  loadPreferences,
  PREFERENCES_STORAGE_KEY,
  savePreferences,
  type StorageLike,
} from '../client/src/preferences';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem(key: string) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem(key: string, value: string) {
      data[key] = value;
    },
  };
}

function makeHoldemState(overrides: Partial<HoldemState> = {}): HoldemState {
  return {
    handNumber: 1,
    street: 'preflop',
    board: [],
    pots: [30],
    button: 0,
    smallSeat: 0,
    bigSeat: 1,
    level: 1,
    small: 10,
    big: 20,
    nextAt: Date.now() + 60_000,
    nextSmall: 15,
    serverNow: Date.now(),
    deadline: Date.now() + 30_000,
    turnId: 't1',
    actor: 0,
    options: { call: 10, minRaise: 40, maxRaise: 1500, canRaise: true, canAllIn: true },
    result: null,
    players: [
      { seat: 0, rank: null, chips: 1490, bet: 10, action: null, folded: false, allIn: false, cards: [{ r: 10, s: 3 }, { r: 9, s: 3 }] },
      { seat: 1, rank: null, chips: 1480, bet: 20, action: null, folded: false, allIn: false, cards: [] },
    ],
    ...overrides,
  };
}

function makeTributeState(overrides: Partial<TributeState> = {}): TributeState {
  return {
    winners: [0, 2],
    losers: [1, 3],
    giveCount: 1,
    returnCount: 1,
    stage: 'give',
    gifts: [
      { from: 1, to: 0, card: { r: 12, s: 3 } },
      { from: 3, to: 2, card: { r: 12, s: 2 } },
    ],
    returns: [],
    actors: [],
    pickOrder: [1, 3],
    ...overrides,
  };
}

describe('偏好设置与持久化', () => {
  it('默认配置为动画开、音效开、背景音乐关', () => {
    expect(DEFAULT_PREFERENCES).toEqual({ animations: true, sfx: true, bgm: false });
    expect(loadPreferences(createMemoryStorage())).toEqual({ animations: true, sfx: true, bgm: false });
  });

  it('保存与重新读取保持开关状态，损坏数据时安全回退默认值', () => {
    const storage = createMemoryStorage();
    savePreferences({ animations: false, sfx: false, bgm: true }, storage);
    expect(loadPreferences(storage)).toEqual({ animations: false, sfx: false, bgm: true });

    const broken = createMemoryStorage({ [PREFERENCES_STORAGE_KEY]: '{bad-json' });
    expect(loadPreferences(broken)).toEqual(DEFAULT_PREFERENCES);

    const partial = createMemoryStorage({ [PREFERENCES_STORAGE_KEY]: JSON.stringify({ bgm: true, sfx: 'yes' }) });
    expect(loadPreferences(partial)).toEqual({ animations: true, sfx: true, bgm: true });
  });

  it('尊重系统减少动态效果与用户动画开关', () => {
    expect(isAnimationsEffective({ animations: true }, false)).toBe(true);
    expect(isAnimationsEffective({ animations: false }, false)).toBe(false);
    expect(isAnimationsEffective({ animations: true }, true)).toBe(false);
    expect(isAnimationsEffective({ animations: false }, true)).toBe(false);
  });
});

describe('牌型动画分级与触发条件', () => {
  it('普通出牌均有基础动画规格且不触发大牌横幅', () => {
    for (const type of ['SINGLE', 'PAIR', 'FOUR']) {
      const spec = getPlayEffect(type);
      expect(spec.isBig).toBe(false);
      expect(spec.durationMs).toBeLessThanOrEqual(500);
      expect(createBigPlayEffect(type)).toBeNull();
    }
    expect(getPlayEffect('SINGLE').sfx).toBe('playSingle');
    expect(getPlayEffect('PAIR').sfx).toBe('playPair');
    expect(getPlayEffect('FOUR').sfx).toBe('playFour');
  });

  it('六种大牌型动画隆重度严格递增，时长延长至 2 秒左右便于看清牌型', () => {
    const ladder = ['TRIPLE', 'STRAIGHT', 'FLUSH', 'FULL_HOUSE', 'FOUR_WITH_ONE', 'STRAIGHT_FLUSH'] as const;
    const specs = ladder.map(type => getPlayEffect(type));

    for (let i = 0; i < specs.length; i++) {
      expect(specs[i].isBig).toBe(true);
      expect(specs[i].durationMs).toBeGreaterThanOrEqual(1700);
      expect(specs[i].durationMs).toBeLessThanOrEqual(2400);
      expect(specs[i].particles).toBeGreaterThan(0);
      if (i > 0) {
        expect(specs[i].tier).toBeGreaterThan(specs[i - 1].tier);
        expect(specs[i].particles).toBeGreaterThan(specs[i - 1].particles);
        expect(specs[i].durationMs).toBeGreaterThan(specs[i - 1].durationMs);
      }
    }

    const avg = specs.reduce((sum, s) => sum + s.durationMs, 0) / specs.length;
    expect(avg).toBeGreaterThanOrEqual(1900);
    expect(avg).toBeLessThanOrEqual(2150);

    const sf = specs[specs.length - 1];
    expect(sf.label).toBe('同花顺');
    expect(sf.clouds).toBe(true);
    expect(sf.rays).toBe(true);
    expect(sf.shake).toBe(true);
  });

  it('德州摊牌大牌型与打花/打朋友采用同一分级标准', () => {
    expect(getPlayEffect('三条').tier).toBe(getPlayEffect('TRIPLE').tier);
    expect(getPlayEffect('顺子').tier).toBe(getPlayEffect('STRAIGHT').tier);
    expect(getPlayEffect('同花').tier).toBe(getPlayEffect('FLUSH').tier);
    expect(getPlayEffect('葫芦').tier).toBe(getPlayEffect('FULL_HOUSE').tier);
    expect(getPlayEffect('四条').tier).toBe(getPlayEffect('FOUR_WITH_ONE').tier);
    expect(getPlayEffect('同花顺').tier).toBe(getPlayEffect('STRAIGHT_FLUSH').tier);
    expect(getPlayEffect('高牌').isBig).toBe(false);
    expect(getPlayEffect('两对').isBig).toBe(false);
  });

  it('连续大牌特效生成递增 ID，保证新出牌可即时打断旧动画', () => {
    const first = createBigPlayEffect('TRIPLE', { subtitle: '甲' });
    const second = createBigPlayEffect('STRAIGHT_FLUSH', { subtitle: '乙', suit: 2 });
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(second!.id).toBeGreaterThan(first!.id);
    expect(second!.tier).toBeGreaterThan(first!.tier);

    const callFx = createBannerEffect('call', '叫牌揭晓');
    expect(callFx.id).toBeGreaterThan(second!.id);
    expect(callFx.durationMs).toBeLessThanOrEqual(1100);
  });

  it('胜负判定兼容公开积分与打朋友私发积分', () => {
    const base = {
      lastPlay: { seat: 0, cards: [{ r: 12, s: 3 }], type: 'SINGLE' },
      nextTribute: null,
      remainingHands: [[], [{ r: 0, s: 0 }], [{ r: 1, s: 0 }], [{ r: 2, s: 0 }]],
      rankedCount: 4,
      rankings: [0, 1, 2, 3],
    };
    expect(classifyGameOutcome({ ...base, scoreChanges: [4, 2, -2, -4] }, 0)).toBe('win');
    expect(classifyGameOutcome({ ...base, scoreChanges: [4, 2, -2, -4] }, 3)).toBe('lose');
    expect(classifyGameOutcome({ ...base, yourSeat: 2, yourScoreChange: 4 }, 2)).toBe('win');
    expect(classifyGameOutcome({ ...base, yourSeat: 2, yourScoreChange: -4 }, 2)).toBe('lose');
    expect(classifyGameOutcome({ ...base, yourSeat: 2, yourScoreChange: 0 }, 2)).toBe('neutral');
  });
});

describe('德州扑克与贡牌状态变化检测', () => {
  it('德州重连快照不误触发发牌、翻牌或全下动画；全新开局正常触发', () => {
    const midHand = makeHoldemState({
      street: 'flop',
      board: [{ r: 1, s: 0 }, { r: 2, s: 1 }, { r: 3, s: 2 }],
    });
    expect(diffHoldemState(null, midHand, 0, false)).toEqual([]);

    const freshStart = makeHoldemState({ actor: 0 });
    const events = diffHoldemState(null, freshStart, 0, true);
    expect(events.map(e => e.type)).toEqual(['deal', 'my-turn']);
  });

  it('德州检测翻牌、全下、摊牌大牌、淘汰与夺冠', () => {
    const s0 = makeHoldemState({ actor: 0, turnId: 't1' });
    const s1 = makeHoldemState({
      street: 'flop',
      board: [{ r: 5, s: 2 }, { r: 6, s: 2 }, { r: 7, s: 2 }],
      actor: 1,
      turnId: 't2',
      pots: [40],
      players: [
        { ...s0.players[0], chips: 1480, bet: 0, action: null },
        { ...s0.players[1], chips: 1480, bet: 0, action: null },
      ],
    });
    const flopEvents = diffHoldemState(s0, s1, 1, false);
    expect(flopEvents.some(e => e.type === 'board-flip' && e.newIndices.join(',') === '0,1,2')).toBe(true);
    expect(flopEvents.some(e => e.type === 'action' && e.seat === 0 && e.action === 'call')).toBe(true);
    expect(flopEvents.some(e => e.type === 'my-turn')).toBe(true);

    const s2 = makeHoldemState({
      ...s1,
      actor: 0,
      turnId: 't3',
      pots: [1520],
      players: [
        s1.players[0],
        { ...s1.players[1], chips: 0, bet: 1480, action: 'allin', allIn: true },
      ],
    });
    const allInEvents = diffHoldemState(s1, s2, 0, false);
    expect(allInEvents.some(e => e.type === 'action' && e.seat === 1 && e.action === 'allin')).toBe(true);
    expect(allInEvents.some(e => e.type === 'my-turn')).toBe(true);

    const s3 = makeHoldemState({
      ...s2,
      street: 'river',
      board: [{ r: 5, s: 2 }, { r: 6, s: 2 }, { r: 7, s: 2 }, { r: 8, s: 2 }, { r: 9, s: 2 }],
      actor: null,
      result: {
        showdown: true,
        awards: [{ amount: 3000, winners: [{ seat: 0, amount: 3000 }], hand: '同花顺' }],
        refund: null,
      },
      players: [
        { ...s2.players[0], chips: 3000, rank: 1 },
        { ...s2.players[1], chips: 0, rank: 2, allIn: true },
      ],
    });
    const endEvents = diffHoldemState(s2, s3, 0, false);
    expect(endEvents.some(e => e.type === 'board-flip' && e.newIndices.join(',') === '3,4')).toBe(true);
    expect(endEvents.some(e => e.type === 'showdown' && e.hand === '同花顺' && e.wonByMe)).toBe(true);
    expect(endEvents.some(e => e.type === 'eliminate' && e.seats.includes(1))).toBe(true);
    expect(endEvents.some(e => e.type === 'champion' && e.winnerSeat === 0 && e.isMe)).toBe(true);
  });

  it('贡牌阶段变化检测覆盖开贡、还贡、选牌、轮到自己与完成，且重连不误触', () => {
    const give = makeTributeState({ stage: 'give' });
    expect(diffTributeState(null, give, 0, false)).toEqual([]);
    expect(diffTributeState(null, give, 0, true)).toEqual([{ type: 'give' }]);

    const ret = makeTributeState({ stage: 'return', actors: [0, 2] });
    expect(diffTributeState(give, ret, 0, false)).toEqual([{ type: 'my-turn' }]);

    const retOne = makeTributeState({
      stage: 'return',
      actors: [2],
      returns: [{ from: 0, to: null, card: { r: 1, s: 0 } }],
    });
    expect(diffTributeState(ret, retOne, 0, false)).toEqual([{ type: 'transfer', kind: 'return' }]);

    const done = makeTributeState({
      stage: 'done',
      actors: [],
      returns: [
        { from: 0, to: 1, card: { r: 1, s: 0 } },
        { from: 2, to: 3, card: { r: 1, s: 1 } },
      ],
    });
    expect(diffTributeState(retOne, done, 0, false)).toEqual([{ type: 'done' }]);
  });
});

describe('音频引擎：自动播放合规、按需加载、单例不叠加与切后台恢复', () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalFetch = globalThis.fetch;

  function setupMockBrowser() {
    const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const docListeners = new Map<string, Set<(...args: unknown[]) => void>>();
    let hidden = false;
    const createdContexts: MockAudioContext[] = [];

    class MockGainNode {
      gain = {
        value: 1,
        cancelScheduledValues: vi.fn(),
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      };
      connect = vi.fn();
    }

    class MockOscillator {
      type = 'sine';
      frequency = { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
      connect = vi.fn();
      start = vi.fn();
      stop = vi.fn();
    }

    class MockFilter {
      type = 'lowpass';
      Q = { value: 1 };
      frequency = { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
      connect = vi.fn();
    }

    class MockBufferSource {
      buffer: unknown = null;
      loop = false;
      loopStart = 0;
      loopEnd = 0;
      onended: (() => void) | null = null;
      connect = vi.fn();
      start = vi.fn();
      stop = vi.fn();
      disconnect = vi.fn();
    }

    class MockAudioContext {
      state: 'running' | 'suspended' | 'closed' = 'running';
      currentTime = 1.0;
      sampleRate = 32000;
      destination = {};
      onstatechange: (() => void) | null = null;
      sources: MockBufferSource[] = [];
      oscillators: MockOscillator[] = [];
      resume = vi.fn(async () => { this.state = 'running'; });
      suspend = vi.fn(async () => { this.state = 'suspended'; });
      close = vi.fn(async () => { this.state = 'closed'; });
      createDynamicsCompressor = vi.fn(() => ({
        threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 1 },
        attack: { value: 0 }, release: { value: 0 }, connect: vi.fn(),
      }));
      createGain = vi.fn(() => new MockGainNode());
      createBiquadFilter = vi.fn(() => new MockFilter());
      createOscillator = vi.fn(() => {
        const osc = new MockOscillator();
        this.oscillators.push(osc);
        return osc;
      });
      createBuffer = vi.fn((_ch: number, len: number, sr: number) => {
        const arr = new Float32Array(len);
        return { length: len, sampleRate: sr, duration: len / sr, getChannelData: () => arr };
      });
      createBufferSource = vi.fn(() => {
        const src = new MockBufferSource();
        this.sources.push(src);
        return src;
      });
      decodeAudioData = vi.fn(async () => {
        const arr = new Float32Array(32000 * 40);
        arr[800] = 0.05; // Simulate 25ms MP3 encoder padding
        return { length: arr.length, sampleRate: 32000, duration: 40.025, getChannelData: () => arr };
      });
      constructor() {
        createdContexts.push(this);
      }
    }

    const mockFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(16),
    }));

    const mockWindow = {
      AudioContext: MockAudioContext,
      addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
        winListeners.get(type)?.delete(fn);
      },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };

    const mockDocument = {
      get hidden() { return hidden; },
      set hidden(v: boolean) { hidden = v; },
      addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
        docListeners.get(type)?.delete(fn);
      },
    };

    Object.defineProperty(globalThis, 'window', { value: mockWindow, configurable: true });
    Object.defineProperty(globalThis, 'document', { value: mockDocument, configurable: true });
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, configurable: true });

    return {
      createdContexts,
      mockFetch,
      mockDocument,
      fireWindow: (type: string) => winListeners.get(type)?.forEach(fn => fn()),
      fireDocument: (type: string) => docListeners.get(type)?.forEach(fn => fn()),
    };
  }

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', { value: originalWindow, configurable: true });
    Object.defineProperty(globalThis, 'document', { value: originalDocument, configurable: true });
    Object.defineProperty(globalThis, 'fetch', { value: originalFetch, configurable: true });
  });

  it('首次用户交互前不发声也不加载音乐；默认关闭音乐时不拉取音频文件', async () => {
    const env = setupMockBrowser();
    const engine = new AudioEngine();
    engine.init({ sfx: true, bgm: false });

    engine.play('playStraightFlush');
    expect(env.createdContexts).toHaveLength(0);
    expect(env.mockFetch).not.toHaveBeenCalled();

    // User interacts while BGM is still off
    env.fireWindow('pointerdown');
    engine.play('playSingle');
    expect(env.createdContexts).toHaveLength(1);
    expect(env.createdContexts[0].oscillators.length).toBeGreaterThan(0);
    expect(env.mockFetch).not.toHaveBeenCalled();

    // Turn SFX off: no further oscillators created
    const countBefore = env.createdContexts[0].oscillators.length;
    engine.setPreferences({ sfx: false, bgm: false });
    engine.play('playTriple');
    expect(env.createdContexts[0].oscillators.length).toBe(countBefore);

    engine.dispose();
  });

  it('开启背景音乐后按需加载一次，切换页面不叠加不重播，切后台暂停、回来恢复', async () => {
    const env = setupMockBrowser();
    const engine = new AudioEngine();
    engine.init({ sfx: true, bgm: true });

    // Before user gesture: strictly silent and no fetch
    expect(env.mockFetch).not.toHaveBeenCalled();

    // First user gesture unlocks and lazy-fetches BGM once
    env.fireWindow('touchstart');
    await vi.waitFor(() => expect(engine.bgmStatus.value).toBe('playing'));
    expect(env.mockFetch).toHaveBeenCalledTimes(1);
    expect(env.mockFetch).toHaveBeenCalledWith(BGM_URL);

    const ctx = env.createdContexts[0];
    const bgmSources = () => ctx.sources.filter(s => s.loop);
    expect(bgmSources()).toHaveLength(1);
    expect(bgmSources()[0].loopStart).toBeCloseTo(800 / 32000, 4);

    // Repeated syncBgm (e.g., room/mode transitions) must NOT overlap or restart
    engine.syncBgm();
    engine.syncBgm();
    expect(bgmSources()).toHaveLength(1);
    expect(env.mockFetch).toHaveBeenCalledTimes(1);

    // Background tab -> stops BGM & suspends context
    env.mockDocument.hidden = true;
    env.fireDocument('visibilitychange');
    expect(bgmSources()[0].stop).toHaveBeenCalledTimes(1);
    expect(ctx.suspend).toHaveBeenCalledTimes(1);
    expect(engine.bgmStatus.value).toBe('paused');

    // Return to foreground -> resumes context & BGM from saved offset without re-fetching
    env.mockDocument.hidden = false;
    env.fireDocument('visibilitychange');
    await vi.waitFor(() => expect(engine.bgmStatus.value).toBe('playing'));
    expect(ctx.resume).toHaveBeenCalled();
    expect(env.mockFetch).toHaveBeenCalledTimes(1);
    expect(bgmSources()).toHaveLength(2);

    // Page leave stops playback immediately
    env.fireWindow('pagehide');
    expect(bgmSources()[1].stop).toHaveBeenCalledTimes(1);

    engine.dispose();
  });

  it('MP3 前导静音裁切辅助函数准确跳过编码填充并保障资源体积克制', () => {
    const fakeData = new Float32Array(4000);
    fakeData[640] = 0.02;
    const offset = findAudioStartOffset({
      sampleRate: 32000,
      getChannelData: () => fakeData,
    } as unknown as AudioBuffer);
    expect(offset).toBeCloseTo(640 / 32000, 5);

    const mp3Path = path.resolve(__dirname, '../client/public/audio/bgm-parlor.mp3');
    const size = statSync(mp3Path).size;
    expect(size).toBeGreaterThan(50_000);
    expect(size).toBeLessThan(450_000);
  });

  it('六种茶楼全屏表情规格齐全，音效随手势解锁并独立于动画偏好生效', () => {
    expect(EMOTE_LIST).toHaveLength(EMOTE_KINDS.length);
    const cues = new Set<string>();
    for (const kind of EMOTE_KINDS) {
      const spec = getEmoteSpec(kind);
      expect(spec).toEqual(EMOTE_SPECS[kind]);
      expect(spec.label.length).toBeGreaterThan(0);
      expect(spec.headline.length).toBeGreaterThan(0);
      expect(spec.caption.length).toBeGreaterThan(0);
      expect(spec.durationMs).toBeGreaterThanOrEqual(2000);
      expect(spec.durationMs).toBeLessThanOrEqual(3000);
      cues.add(spec.sfx);
    }
    expect(cues.size).toBe(EMOTE_KINDS.length);

    // 即使动画关闭或减少动态效果开启，音效开关依然独立生效
    expect(isAnimationsEffective({ animations: false }, true)).toBe(false);

    const env = setupMockBrowser();
    const engine = new AudioEngine();
    engine.init({ sfx: true, bgm: false });

    // 手势前静默
    engine.play(EMOTE_SPECS.tea.sfx);
    expect(env.createdContexts).toHaveLength(0);

    // 解锁后 6 种表情音效均可合成播放
    env.fireWindow('pointerdown');
    for (const spec of EMOTE_LIST) {
      const before = env.createdContexts[0].oscillators.length + env.createdContexts[0].sources.length;
      engine.play(spec.sfx);
      const after = env.createdContexts[0].oscillators.length + env.createdContexts[0].sources.length;
      expect(after).toBeGreaterThan(before);
    }

    // 关闭音效后全部静默
    const totalBefore = env.createdContexts[0].oscillators.length + env.createdContexts[0].sources.length;
    engine.setPreferences({ sfx: false, bgm: false });
    for (const spec of EMOTE_LIST) engine.play(spec.sfx);
    const totalAfter = env.createdContexts[0].oscillators.length + env.createdContexts[0].sources.length;
    expect(totalAfter).toBe(totalBefore);

    engine.dispose();
  });
});
