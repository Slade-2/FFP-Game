import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  FourPlayerReplayFrame,
  ReplayChunkIndex,
  ReplayDetailPayload,
} from '../client/src/types';
import { createReplayController, REPLAY_PLAYBACK_INTERVAL_MS } from '../client/src/useReplay';

function makeFrame(seq: number): FourPlayerReplayFrame {
  return {
    kind: 'four-player',
    seq,
    phase: seq === 0 ? 'playing' : 'playing',
    action: seq === 0 ? 'deal' : 'play',
    actorSeat: seq === 0 ? null : seq % 4,
    source: seq === 0 ? 'system' : 'human',
    nextActors: [(seq + 1) % 4],
    hands: [[0, 1], [2, 3], [4, 5], [6, 7]],
    cardCounts: [2, 2, 2, 2],
    table: null,
    tableActions: [null, null, null, null],
    rankings: [],
    isLead: true,
    mustIncludeDiamondFour: seq === 0,
    call: null,
    tribute: null,
  };
}

function makeFixture(chunkCount = 5, chunkSize = 4) {
  const replayId = 'rp_client_test_0001';
  const totalFrames = chunkCount * chunkSize;
  const chunks: ReplayChunkIndex[] = [];
  const chunkPayloads = new Map<number, {
    ok: true;
    replayId: string;
    part: number;
    startSeq: number;
    endSeq: number;
    frames: FourPlayerReplayFrame[];
  }>();

  for (let part = 0; part < chunkCount; part++) {
    const startSeq = part * chunkSize;
    const endSeq = startSeq + chunkSize - 1;
    chunks.push({ part, startSeq, endSeq, frameCount: chunkSize });
    chunkPayloads.set(part, {
      ok: true,
      replayId,
      part,
      startSeq,
      endSeq,
      frames: Array.from({ length: chunkSize }, (_, i) => makeFrame(startSeq + i)),
    });
  }

  const detail: ReplayDetailPayload & { ok: true } = {
    ok: true,
    schemaVersion: 1,
    replayId,
    mySeat: 0,
    meta: {
      schemaVersion: 1,
      replayId,
      mode: 'dahua',
      roomId: '1234',
      roomKind: 'normal',
      scored: true,
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_060_000,
      seats: [
        { seat: 0, nickname: '甲', isBot: false },
        { seat: 1, nickname: '乙', isBot: false },
        { seat: 2, nickname: '丙', isBot: false },
        { seat: 3, nickname: '丁', isBot: false },
      ],
    },
    totalFrames,
    chunks,
    nodes: [
      { seq: 0, kind: 'start', label: '发牌' },
      { seq: chunkSize * 2, kind: 'rank', label: '出完' },
      { seq: totalFrames - 1, kind: 'over', label: '本局结算' },
    ],
  };

  return { replayId, totalFrames, detail, chunkPayloads };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('useReplay controller', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens paused at step 0, uses Bearer auth header only, enforces bounds and auto-play timing', async () => {
    vi.useFakeTimers();
    const fixture = makeFixture(3, 3); // 9 frames across 3 chunks
    const seenAuth: Array<string | null> = [];
    const seenUrls: string[] = [];

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      seenUrls.push(url);
      const headers = new Headers(init?.headers);
      seenAuth.push(headers.get('Authorization'));
      if (url === `/api/replays/${fixture.replayId}`) return jsonResponse(fixture.detail);
      const match = url.match(/\/chunks\/(\d+)$/);
      if (match) return jsonResponse(fixture.chunkPayloads.get(Number(match[1])));
      return jsonResponse({ ok: false, error: '无回放' }, 404);
    };

    const ctrl = createReplayController({ getToken: () => 'tok-secret-1', fetchImpl });
    expect(await ctrl.open(fixture.replayId)).toBe(true);

    expect(ctrl.playing.value).toBe(false);
    expect(ctrl.currentSeq.value).toBe(0);
    expect(ctrl.currentFrame.value?.seq).toBe(0);
    expect(ctrl.canPrev.value).toBe(false);
    expect(ctrl.canNext.value).toBe(true);
    expect(seenUrls.every(u => !u.includes('token='))).toBe(true);
    expect(seenAuth.every(a => a === 'Bearer tok-secret-1')).toBe(true);

    // 首步不可再后退
    expect(await ctrl.prev()).toBe(false);
    expect(ctrl.currentSeq.value).toBe(0);

    // 开启自动播放，每 1500ms 前进一步
    ctrl.play();
    expect(ctrl.playing.value).toBe(true);
    await vi.advanceTimersByTimeAsync(REPLAY_PLAYBACK_INTERVAL_MS);
    expect(ctrl.currentSeq.value).toBe(1);

    // 手动前进一步立即暂停自动播放
    expect(await ctrl.next()).toBe(true);
    expect(ctrl.playing.value).toBe(false);
    expect(ctrl.currentSeq.value).toBe(2);
    await vi.advanceTimersByTimeAsync(REPLAY_PLAYBACK_INTERVAL_MS * 3);
    expect(ctrl.currentSeq.value).toBe(2);

    // 跳转到最后一步，前进按钮禁用，播到末尾自动停止
    expect(await ctrl.seek(fixture.totalFrames - 2)).toBe(true);
    ctrl.play();
    await vi.advanceTimersByTimeAsync(REPLAY_PLAYBACK_INTERVAL_MS);
    expect(ctrl.currentSeq.value).toBe(fixture.totalFrames - 1);
    expect(ctrl.playing.value).toBe(false);
    expect(ctrl.canNext.value).toBe(false);
    expect(await ctrl.next()).toBe(false);

    // 前进、倒退、跨块直接跳到同一步画面完全一致
    const frameAt4ByJump = (await ctrl.seek(4), ctrl.currentFrame.value);
    await ctrl.seek(0);
    for (let i = 0; i < 4; i++) await ctrl.next();
    expect(ctrl.currentFrame.value).toEqual(frameAt4ByJump);
    await ctrl.next();
    await ctrl.prev();
    expect(ctrl.currentFrame.value).toEqual(frameAt4ByJump);

    ctrl.close();
  });

  it('pauses on cross-chunk load without skipping steps and prunes cache to adjacent 3 chunks', async () => {
    vi.useFakeTimers();
    const fixture = makeFixture(6, 3); // chunks 0..5, 18 frames
    let resolveChunk1: (() => void) | null = null;
    let chunk1Pending = false;

    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url === `/api/replays/${fixture.replayId}`) return jsonResponse(fixture.detail);
      const match = url.match(/\/chunks\/(\d+)$/);
      if (match) {
        const part = Number(match[1]);
        if (part === 1 && !chunk1Pending) {
          chunk1Pending = true;
          await new Promise<void>(resolve => { resolveChunk1 = resolve; });
        }
        return jsonResponse(fixture.chunkPayloads.get(part));
      }
      return jsonResponse({ ok: false }, 404);
    };

    const ctrl = createReplayController({ getToken: () => 'tok-1', fetchImpl });
    await ctrl.open(fixture.replayId);
    await ctrl.seek(2); // chunk 0 末尾

    ctrl.play();
    // 第 1 次 tick 触发跨块加载 chunk 1，未返回前停在 seq=2，不跳步
    await vi.advanceTimersByTimeAsync(REPLAY_PLAYBACK_INTERVAL_MS);
    expect(ctrl.chunkLoading.value).toBe(true);
    expect(ctrl.currentSeq.value).toBe(2);

    // 即使再过 3 个周期，依然停在 seq=2 等待块返回
    await vi.advanceTimersByTimeAsync(REPLAY_PLAYBACK_INTERVAL_MS * 3);
    expect(ctrl.currentSeq.value).toBe(2);

    // 块到达后准确落在 seq=3，不跳到 4 或 5
    resolveChunk1!();
    await vi.advanceTimersByTimeAsync(0);
    expect(ctrl.chunkLoading.value).toBe(false);
    expect(ctrl.currentSeq.value).toBe(3);
    expect(ctrl.playing.value).toBe(true);

    // 连续跨块跳转，缓存最多保留当前及相邻两块 [part-1, part, part+1]
    ctrl.pause();
    await ctrl.seek(6);  // part 2 -> cache [1, 2]
    expect(ctrl.getCachedParts()).toEqual([1, 2]);
    await ctrl.seek(9);  // part 3 -> cache [2, 3]
    expect(ctrl.getCachedParts()).toEqual([2, 3]);
    await ctrl.seek(12); // part 4 -> cache [3, 4]
    expect(ctrl.getCachedParts()).toEqual([3, 4]);
    await ctrl.seek(15); // part 5 -> cache [4, 5]
    expect(ctrl.getCachedParts()).toEqual([4, 5]);
    await ctrl.seek(12); // back to part 4 -> cache [4, 5]
    expect(ctrl.getCachedParts()).toEqual([4, 5]);
    await ctrl.seek(9);  // part 3 -> cache [3, 4]
    expect(ctrl.getCachedParts()).toEqual([3, 4]);
    expect(ctrl.getCachedParts().length).toBeLessThanOrEqual(3);

    ctrl.close();
  });

  it('ignores out-of-order stale chunk responses on rapid jumps and aborts in-flight requests on close', async () => {
    const fixture = makeFixture(5, 4);
    const pendingResolvers = new Map<number, (resp: Response) => void>();
    const abortedParts: number[] = [];

    const fetchImpl: typeof fetch = (input, init) => {
      const url = String(input);
      if (url === `/api/replays/${fixture.replayId}`) return Promise.resolve(jsonResponse(fixture.detail));
      const match = url.match(/\/chunks\/(\d+)$/);
      if (match) {
        const part = Number(match[1]);
        if (part === 0) return Promise.resolve(jsonResponse(fixture.chunkPayloads.get(0)));
        return new Promise<Response>((resolve, reject) => {
          pendingResolvers.set(part, resolve);
          init?.signal?.addEventListener('abort', () => {
            abortedParts.push(part);
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
      return Promise.resolve(jsonResponse({ ok: false }, 404));
    };

    const ctrl = createReplayController({ getToken: () => 'tok-1', fetchImpl });
    await ctrl.open(fixture.replayId);

    // 连续快速跳到 part 4（慢）再跳到 part 2（快）
    const p4 = ctrl.seek(17);
    const p2 = ctrl.seek(9);
    expect(abortedParts).toContain(4);

    // 即使 part 4 在后台硬塞结果，也只接受最后一次跳转（part 2）
    pendingResolvers.get(2)!(jsonResponse(fixture.chunkPayloads.get(2)));
    expect(await p2).toBe(true);
    expect(await p4).toBe(false);
    expect(ctrl.currentSeq.value).toBe(9);
    expect(ctrl.currentFrame.value?.seq).toBe(9);

    // 关闭时立即取消在途请求并清空缓存与目录
    const p3 = ctrl.seek(13);
    ctrl.close();
    expect(abortedParts).toContain(3);
    expect(await p3).toBe(false);
    expect(ctrl.detail.value).toBeNull();
    expect(ctrl.currentFrame.value).toBeNull();
    expect(ctrl.getCachedParts()).toEqual([]);
  });

  it('handles 401, 404, 422 (bad version/corrupt chunk), 429, and 503/retry cleanly', async () => {
    const fixture = makeFixture(3, 3);
    let mode: 'ok' | '401' | '404' | '422-server' | '422-version' | '422-missing-seq' | '429' | '503' = 'ok';
    let unauthorizedCount = 0;
    const notFoundIds: string[] = [];

    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url === `/api/replays/${fixture.replayId}`) {
        if (mode === '422-version') {
          return jsonResponse({ ...fixture.detail, schemaVersion: 99 });
        }
        return jsonResponse(fixture.detail);
      }
      const match = url.match(/\/chunks\/(\d+)$/);
      if (match) {
        const part = Number(match[1]);
        if (part === 0) return jsonResponse(fixture.chunkPayloads.get(0));
        if (mode === '401') return jsonResponse({ ok: false, error: '未授权' }, 401);
        if (mode === '404') return jsonResponse({ ok: false, error: '无回放' }, 404);
        if (mode === '422-server') return jsonResponse({ ok: false, error: '回放暂不可用' }, 422);
        if (mode === '422-missing-seq') {
          const bad = { ...fixture.chunkPayloads.get(part)!, frames: [makeFrame(part * 3)] };
          return jsonResponse(bad);
        }
        if (mode === '429') return jsonResponse({ ok: false, error: '请求过于频繁' }, 429);
        if (mode === '503') return jsonResponse({ ok: false, error: '服务不可用' }, 503);
        return jsonResponse(fixture.chunkPayloads.get(part));
      }
      return jsonResponse({ ok: false }, 404);
    };

    const ctrl = createReplayController({
      getToken: () => 'tok-1',
      fetchImpl,
      onUnauthorized: () => { unauthorizedCount++; },
      onNotFound: id => { notFoundIds.push(id); },
    });

    // 未知版本直接提示回放暂不可用
    mode = '422-version';
    expect(await ctrl.open(fixture.replayId)).toBe(false);
    expect(ctrl.errorCode.value).toBe(422);
    expect(ctrl.error.value).toBe('回放暂不可用');

    // 正常打开第 0 块
    mode = 'ok';
    expect(await ctrl.open(fixture.replayId)).toBe(true);

    // 429 保留当前帧并允许重试
    mode = '429';
    expect(await ctrl.seek(4)).toBe(false);
    expect(ctrl.currentSeq.value).toBe(0);
    expect(ctrl.currentFrame.value?.seq).toBe(0);
    expect(ctrl.errorCode.value).toBe(429);
    expect(ctrl.canRetry.value).toBe(true);

    // 503 保留当前帧，恢复后 retry 成功到达目标步
    mode = '503';
    expect(await ctrl.retry()).toBe(false);
    expect(ctrl.errorCode.value).toBe(503);
    expect(ctrl.currentSeq.value).toBe(0);
    mode = 'ok';
    expect(await ctrl.retry()).toBe(true);
    expect(ctrl.currentSeq.value).toBe(4);
    expect(ctrl.error.value).toBeNull();

    // 缺步 / 坏块返回 422 且不跳过
    mode = '422-missing-seq';
    expect(await ctrl.seek(7)).toBe(false);
    expect(ctrl.errorCode.value).toBe(422);
    expect(ctrl.error.value).toBe('回放暂不可用');
    expect(ctrl.currentSeq.value).toBe(4);

    mode = '422-server';
    expect(await ctrl.seek(7)).toBe(false);
    expect(ctrl.errorCode.value).toBe(422);
    expect(ctrl.currentSeq.value).toBe(4);

    // 404 清空缓存并通知刷新列表
    mode = '404';
    expect(await ctrl.seek(7)).toBe(false);
    expect(ctrl.errorCode.value).toBe(404);
    expect(ctrl.error.value).toBe('无回放');
    expect(ctrl.detail.value).toBeNull();
    expect(ctrl.getCachedParts()).toEqual([]);
    expect(notFoundIds).toEqual([fixture.replayId]);

    // 重新打开后遇 401 立即关闭并清空
    mode = 'ok';
    expect(await ctrl.open(fixture.replayId)).toBe(true);
    mode = '401';
    expect(await ctrl.seek(4)).toBe(false);
    expect(unauthorizedCount).toBe(1);
    expect(ctrl.replayId.value).toBeNull();
    expect(ctrl.detail.value).toBeNull();
    expect(ctrl.getCachedParts()).toEqual([]);
  });
});
