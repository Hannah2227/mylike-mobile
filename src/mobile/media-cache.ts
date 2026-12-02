import { EmptyMediaDetailError, MediaUnavailableError, resolveMedia, type MediaResult } from '../douyin.ts';
import { createRequestCache } from './request-cache.ts';
const cache = createRequestCache(resolveMedia);
export const peekMedia = cache.peek;
export const forgetMedia = cache.forget;
export const clearMediaCache = cache.clear;
export const mediaCacheCount = cache.count;
export const loadMedia = cache.get;

export async function loadPlaybackMedia(id: string, signal: AbortSignal): Promise<MediaResult> {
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
