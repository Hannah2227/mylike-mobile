import { isLandscapeSize } from './layout.ts';
import { EmptyMediaDetailError, MediaUnavailableError, resolveMedia, type MediaResult } from '../douyin.ts';
import { createRequestCache } from './request-cache.ts';
const cache = createRequestCache(resolveMedia, 24, 600000);
export const peekMedia = cache.peek;
export const forgetMedia = cache.forget;
export const clearMediaCache = cache.clear;
export const mediaCacheCount = cache.count;
export const loadMedia = cache.get;

type PersistStore = { mediaGeneration: () => number; readMedia: (id: string) => Promise<MediaResult | null>; writeMedia: (id: string, value: MediaResult, expiresAt: number, generation: number) => Promise<unknown> };

// 抖音播放地址在路径段里带过期时间（hex 秒），实测 TTL 约 3 小时。
export function urlExpiry(result: MediaResult, now = Date.now()): number {
  const first = 'candidates' in result ? result.candidates[0] : result.images[0]?.candidates[0];
  if (!first) return now;
  try {
    const match = /^\/(?:[^/]+\/)?([0-9a-f]{8})\//.exec(new URL(first).pathname);
    const seconds = match ? parseInt(match[1], 16) : NaN;
    const expires = seconds * 1000;
    // 参数异常时退回一个保守窗口，宁可再生一次也不要给一个已失效的地址。
    return Number.isFinite(expires) && expires > now + 60_000 ? expires : now + 10 * 60_000;
  } catch {
    return now + 10 * 60_000;
  }
}

export async function loadPlaybackMedia(id: string, signal: AbortSignal, store?: PersistStore, refresh = false): Promise<MediaResult> {
  const generation = store?.mediaGeneration();
  if (store && !refresh) {
    const hot = peekMedia(id);
    if (hot && !signal.aborted) return hot;
    try {
      const saved = await store.readMedia(id);
      // 早先落库的记录里没有发布日期，这种老记录当没命中，重新取一次才能补上日期。
      if (saved?.publishedAt && !signal.aborted && generation === store.mediaGeneration()) return saved;
    } catch { /* 落库缓存只做加速，读失败继续走网络。 */ }
  }
  const value = await resolveWithRetry(id, signal);
  if (store && generation !== undefined && !signal.aborted) void store.writeMedia(id, value, urlExpiry(value), generation).catch(() => undefined);
  return value;
}

async function resolveWithRetry(id: string, signal: AbortSignal): Promise<MediaResult> {
  try { return await loadMedia(id, signal); }
  catch (error) {
    if (signal.aborted || !(error instanceof EmptyMediaDetailError)) throw error;
  }
  // Confirm a structurally empty detail once. Transport errors, challenge
  // responses and explicit work-level rejections keep their own meaning.
  try { return await loadMedia(id, signal); }
  catch (error) {
    if (!signal.aborted && error instanceof EmptyMediaDetailError) throw new MediaUnavailableError(error.message);
    throw error;
  }
}

export function rememberMediaCover(result: MediaResult, updateCover: (id: string, url: string) => Promise<void>) {
  if (result.coverUrl && cache.peek(result.id) === result) {
    void updateCover(result.id, result.coverUrl).catch(() => { /* A cover write cannot interrupt playback. */ });
  }
}

// Search only after a swipe or automatic advance. Retain the next position
// so another swipe can continue through a long run of portrait works.
export async function findLandscape(ids: readonly string[], start: number, step: 1 | -1,
  skipped: ReadonlySet<string>, signal: AbortSignal, read: (id: string) => Promise<MediaResult>) {
  let index = start;
  for (let checked = 0; checked < 3 && index >= 0 && index < ids.length; index += step) {
    if (signal.aborted) break;
    const id = ids[index];
    if (skipped.has(id)) continue;
    checked++;
    try {
      const data = await read(id);
      if (signal.aborted) break;
      const landscape = 'candidates' in data ? isLandscapeSize(data.size)
        : data.images.some(image => image.size && isLandscapeSize(image.size));
      if (landscape) return { target: { index, cover: data.coverUrl }, resume: index };
    } catch { /* A failed lookup does not remove a work from the normal queue. */ }
  }
  return { target: null, resume: index };
}
