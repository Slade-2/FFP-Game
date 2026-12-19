import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue';
import type {
  ReplayChunkIndex,
  ReplayChunkPayload,
  ReplayDetailPayload,
  ReplayFrame,
} from './types';

export const REPLAY_PLAYBACK_INTERVAL_MS = 1500;
const REQUEST_TIMEOUT_MS = 10_000;

export type ReplayErrorCode = 401 | 404 | 422 | 429 | 503 | 0;

export interface ReplayControllerOptions {
  getToken: () => string;
  fetchImpl?: typeof fetch;
  intervalMs?: number;
  timeoutMs?: number;
  onUnauthorized?: () => void;
  onNotFound?: (replayId: string) => void;
}

export function findChunkPart(chunks: readonly ReplayChunkIndex[], seq: number): number {
  let lo = 0;
  let hi = chunks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const chunk = chunks[mid];
    if (seq < chunk.startSeq) hi = mid - 1;
    else if (seq > chunk.endSeq) lo = mid + 1;
    else return chunk.part;
  }
  return -1;
}

function isValidDetail(data: unknown, expectedId: string): data is ReplayDetailPayload & { ok: true } {
  if (!data || typeof data !== 'object') return false;
  const raw = data as Partial<ReplayDetailPayload & { ok: boolean }>;
  if (raw.ok !== true) return false;
  if (raw.schemaVersion !== 1) return false;
  if (raw.replayId !== expectedId) return false;
  if (typeof raw.mySeat !== 'number' || !Number.isInteger(raw.mySeat) || raw.mySeat < 0) return false;
  if (!raw.meta || typeof raw.meta !== 'object' || raw.meta.schemaVersion !== 1 || raw.meta.replayId !== expectedId) {
    return false;
  }
  if (typeof raw.totalFrames !== 'number' || !Number.isInteger(raw.totalFrames) || raw.totalFrames <= 0) return false;
  if (!Array.isArray(raw.chunks) || raw.chunks.length === 0 || !Array.isArray(raw.nodes)) return false;

  let expectedSeq = 0;
  for (let i = 0; i < raw.chunks.length; i++) {
    const c = raw.chunks[i];
    if (
      !c || typeof c !== 'object'
      || c.part !== i
      || c.startSeq !== expectedSeq
      || !Number.isInteger(c.frameCount) || c.frameCount <= 0
      || c.endSeq !== c.startSeq + c.frameCount - 1
    ) {
      return false;
    }
    expectedSeq = c.endSeq + 1;
  }
  return expectedSeq === raw.totalFrames;
}

function isValidChunk(
  data: unknown,
  detail: ReplayDetailPayload,
  expectedPart: number,
): data is ReplayChunkPayload & { ok: true } {
  if (!data || typeof data !== 'object') return false;
  const raw = data as Partial<ReplayChunkPayload & { ok: boolean }>;
  const index = detail.chunks[expectedPart];
  if (!index) return false;
  if (raw.ok !== true) return false;
  if (raw.replayId !== detail.replayId) return false;
  if (raw.part !== index.part) return false;
  if (raw.startSeq !== index.startSeq || raw.endSeq !== index.endSeq) return false;
  if (!Array.isArray(raw.frames) || raw.frames.length !== index.frameCount) return false;

  const expectedKind = detail.meta.mode === 'holdem' ? 'holdem' : 'four-player';
  for (let i = 0; i < raw.frames.length; i++) {
    const frame = raw.frames[i];
    if (!frame || typeof frame !== 'object') return false;
    if (frame.kind !== expectedKind) return false;
    if (frame.seq !== index.startSeq + i) return false;
  }
  return true;
}

export function createReplayController(options: ReplayControllerOptions) {
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const intervalMs = options.intervalMs ?? REPLAY_PLAYBACK_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;

  const replayId = ref<string | null>(null);
  const detail = shallowRef<ReplayDetailPayload | null>(null);
  const currentSeq = ref(0);
  const playing = ref(false);
  const loading = ref(false);
  const chunkLoading = ref(false);
  const error = ref<string | null>(null);
  const errorCode = ref<ReplayErrorCode | null>(null);

  const chunkCache = new Map<number, ReplayChunkPayload>();
  const cacheVersion = ref(0);
  const activeControllers = new Set<AbortController>();
  let requestGen = 0;
  let playTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingSeq: number | null = null;

  const totalFrames = computed(() => detail.value?.totalFrames ?? 0);
  const currentPart = computed(() => {
    const d = detail.value;
    if (!d) return -1;
    return findChunkPart(d.chunks, currentSeq.value);
  });
  const currentFrame = computed<ReplayFrame | null>(() => {
    void cacheVersion.value;
    const d = detail.value;
    if (!d) return null;
    const part = findChunkPart(d.chunks, currentSeq.value);
    if (part < 0) return null;
    const chunk = chunkCache.get(part);
    if (!chunk) return null;
    return chunk.frames[currentSeq.value - chunk.startSeq] ?? null;
  });
  const canPrev = computed(() => Boolean(detail.value) && currentSeq.value > 0);
  const canNext = computed(() => Boolean(detail.value) && currentSeq.value < totalFrames.value - 1);
  const canRetry = computed(() => errorCode.value === 503 || errorCode.value === 429 || errorCode.value === 0);

  function clearPlayTimer() {
    if (playTimer !== null) {
      clearTimeout(playTimer);
      playTimer = null;
    }
  }

  function abortActiveRequests() {
    for (const controller of activeControllers) {
      controller.abort();
    }
    activeControllers.clear();
  }

  function pruneCache(centerPart: number) {
    let changed = false;
    for (const part of chunkCache.keys()) {
      if (Math.abs(part - centerPart) > 1) {
        chunkCache.delete(part);
        changed = true;
      }
    }
    if (changed) cacheVersion.value++;
  }

  function pause() {
    playing.value = false;
    clearPlayTimer();
  }

  function close() {
    requestGen++;
    pause();
    abortActiveRequests();
    chunkCache.clear();
    cacheVersion.value++;
    replayId.value = null;
    detail.value = null;
    currentSeq.value = 0;
    loading.value = false;
    chunkLoading.value = false;
    error.value = null;
    errorCode.value = null;
    pendingSeq = null;
  }

  function handleStatusFailure(status: number, targetId: string, gen: number): boolean {
    if (gen !== requestGen) return false;
    pause();
    loading.value = false;
    chunkLoading.value = false;

    if (status === 401) {
      close();
      options.onUnauthorized?.();
      return false;
    }
    if (status === 404) {
      chunkCache.clear();
      cacheVersion.value++;
      detail.value = null;
      currentSeq.value = 0;
      pendingSeq = null;
      errorCode.value = 404;
      error.value = '无回放';
      options.onNotFound?.(targetId);
      return false;
    }
    if (status === 422) {
      errorCode.value = 422;
      error.value = '回放暂不可用';
      return false;
    }
    if (status === 429) {
      errorCode.value = 429;
      error.value = '请求过于频繁，请稍后重试';
      return false;
    }
    if (status === 503) {
      errorCode.value = 503;
      error.value = '回放服务暂不可用，请重试';
      return false;
    }
    errorCode.value = 0;
    error.value = '回放加载失败，请重试';
    return false;
  }

  async function fetchJson(url: string, targetId: string, gen: number): Promise<{ ok: true; data: unknown } | { ok: false }> {
    const token = options.getToken();
    if (!token) {
      handleStatusFailure(401, targetId, gen);
      return { ok: false };
    }
    const controller = new AbortController();
    activeControllers.add(controller);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      const response = await fetchFn(url, {
        headers: { Authorization: 'Bearer ' + token },
        signal: controller.signal,
      });
      if (gen !== requestGen) return { ok: false };
      if (!response.ok) {
        handleStatusFailure(response.status, targetId, gen);
        return { ok: false };
      }
      let data: unknown;
      try {
        data = await response.json();
      } catch {
        handleStatusFailure(422, targetId, gen);
        return { ok: false };
      }
      if (gen !== requestGen) return { ok: false };
      return { ok: true, data };
    } catch (err) {
      if (gen !== requestGen) return { ok: false };
      if (!timedOut && err instanceof Error && err.name === 'AbortError') {
        return { ok: false };
      }
      handleStatusFailure(0, targetId, gen);
      return { ok: false };
    } finally {
      clearTimeout(timer);
      activeControllers.delete(controller);
    }
  }

  async function fetchChunk(targetDetail: ReplayDetailPayload, part: number, gen: number): Promise<boolean> {
    if (chunkCache.has(part)) return true;
    const url = `/api/replays/${encodeURIComponent(targetDetail.replayId)}/chunks/${part}`;
    const res = await fetchJson(url, targetDetail.replayId, gen);
    if (!res.ok || gen !== requestGen) return false;
    if (!isValidChunk(res.data, targetDetail, part)) {
      handleStatusFailure(422, targetDetail.replayId, gen);
      return false;
    }
    chunkCache.set(part, {
      replayId: res.data.replayId,
      part: res.data.part,
      startSeq: res.data.startSeq,
      endSeq: res.data.endSeq,
      frames: res.data.frames,
    });
    cacheVersion.value++;
    return true;
  }

  async function open(id: string): Promise<boolean> {
    close();
    const gen = ++requestGen;
    replayId.value = id;
    loading.value = true;
    pendingSeq = 0;

    const url = `/api/replays/${encodeURIComponent(id)}`;
    const res = await fetchJson(url, id, gen);
    if (!res.ok || gen !== requestGen) return false;
    if (!isValidDetail(res.data, id)) {
      handleStatusFailure(422, id, gen);
      return false;
    }

    const loadedDetail: ReplayDetailPayload = {
      schemaVersion: res.data.schemaVersion,
      replayId: res.data.replayId,
      mySeat: res.data.mySeat,
      meta: res.data.meta,
      totalFrames: res.data.totalFrames,
      chunks: res.data.chunks,
      nodes: res.data.nodes,
    };
    detail.value = loadedDetail;

    const firstPart = findChunkPart(loadedDetail.chunks, 0);
    if (firstPart < 0) {
      handleStatusFailure(422, id, gen);
      return false;
    }
    const ok = await fetchChunk(loadedDetail, firstPart, gen);
    if (!ok || gen !== requestGen) return false;

    currentSeq.value = 0;
    pruneCache(firstPart);
    pendingSeq = null;
    loading.value = false;
    error.value = null;
    errorCode.value = null;
    return true;
  }

  async function seek(targetSeq: number, opts?: { fromAutoPlay?: boolean }): Promise<boolean> {
    const d = detail.value;
    if (!d) return false;
    const clamped = Math.max(0, Math.min(d.totalFrames - 1, Math.trunc(targetSeq)));
    if (!opts?.fromAutoPlay) pause();

    const targetPart = findChunkPart(d.chunks, clamped);
    if (targetPart < 0) {
      handleStatusFailure(422, d.replayId, requestGen);
      return false;
    }

    const gen = ++requestGen;
    abortActiveRequests();

    if (chunkCache.has(targetPart)) {
      currentSeq.value = clamped;
      pruneCache(targetPart);
      chunkLoading.value = false;
      pendingSeq = null;
      error.value = null;
      errorCode.value = null;
      if (clamped >= d.totalFrames - 1) pause();
      return true;
    }

    pendingSeq = clamped;
    chunkLoading.value = true;
    error.value = null;
    errorCode.value = null;

    const ok = await fetchChunk(d, targetPart, gen);
    if (gen !== requestGen) return false;
    chunkLoading.value = false;
    if (!ok) return false;

    currentSeq.value = clamped;
    pruneCache(targetPart);
    pendingSeq = null;
    error.value = null;
    errorCode.value = null;
    if (clamped >= d.totalFrames - 1) pause();
    return true;
  }

  function scheduleAutoStep() {
    clearPlayTimer();
    const d = detail.value;
    if (!playing.value || !d) return;
    if (currentSeq.value >= d.totalFrames - 1) {
      pause();
      return;
    }
    playTimer = setTimeout(() => {
      playTimer = null;
      void stepAuto();
    }, intervalMs);
  }

  async function stepAuto() {
    const d = detail.value;
    if (!playing.value || !d || chunkLoading.value) return;
    const nextSeq = currentSeq.value + 1;
    if (nextSeq >= d.totalFrames) {
      pause();
      return;
    }
    const ok = await seek(nextSeq, { fromAutoPlay: true });
    if (ok && playing.value && detail.value && currentSeq.value < detail.value.totalFrames - 1) {
      scheduleAutoStep();
    } else if (detail.value && currentSeq.value >= detail.value.totalFrames - 1) {
      pause();
    }
  }

  function play() {
    const d = detail.value;
    if (!d || loading.value || currentSeq.value >= d.totalFrames - 1) return;
    if (errorCode.value === 401 || errorCode.value === 404) return;
    error.value = null;
    errorCode.value = null;
    playing.value = true;
    scheduleAutoStep();
  }

  function togglePlay() {
    if (playing.value) pause();
    else play();
  }

  function prev(): Promise<boolean> {
    pause();
    if (!detail.value || currentSeq.value <= 0) return Promise.resolve(false);
    return seek(currentSeq.value - 1);
  }

  function next(): Promise<boolean> {
    pause();
    if (!detail.value || currentSeq.value >= detail.value.totalFrames - 1) return Promise.resolve(false);
    return seek(currentSeq.value + 1);
  }

  function jumpToNode(seq: number): Promise<boolean> {
    pause();
    return seek(seq);
  }

  function retry(): Promise<boolean> {
    const id = replayId.value;
    if (!id) return Promise.resolve(false);
    if (!detail.value) return open(id);
    if (pendingSeq !== null) return seek(pendingSeq);
    error.value = null;
    errorCode.value = null;
    return Promise.resolve(true);
  }

  function getCachedParts(): number[] {
    return [...chunkCache.keys()].sort((a, b) => a - b);
  }

  return {
    replayId,
    detail,
    currentSeq,
    currentPart,
    currentFrame,
    totalFrames,
    playing,
    loading,
    chunkLoading,
    error,
    errorCode,
    canPrev,
    canNext,
    canRetry,
    open,
    close,
    seek,
    prev,
    next,
    play,
    pause,
    togglePlay,
    jumpToNode,
    retry,
    getCachedParts,
  };
}

export function useReplay(options: ReplayControllerOptions) {
  const controller = createReplayController(options);

  function onVisibilityChange() {
    if (document.hidden) controller.pause();
  }

  onMounted(() => {
    document.addEventListener('visibilitychange', onVisibilityChange);
  });

  onUnmounted(() => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    controller.close();
  });

  return controller;
}
