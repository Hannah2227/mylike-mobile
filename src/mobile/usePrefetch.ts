import { useEffect } from 'react';
import { loadPlaybackMedia, rememberMediaCover } from './media-cache';
import { prefetchIds } from './motion';
import { useMobile } from './context';

// 并发两路：相邻页面的取链几乎是同时发生的，串行排队会白白拖慢整个预热窗口。
const CONCURRENCY = 2;

export function usePrefetch(ids: string[] | undefined, index: number, enabled: boolean) {
  const { store } = useMobile();
  useEffect(() => {
    if (!ids || !enabled) return;
    const abort = new AbortController();
    const queue = prefetchIds(ids, index);
    let cursor = 0;
    const worker = async () => {
      while (!abort.signal.aborted && cursor < queue.length) {
        const id = queue[cursor++];
        try {
          const media = await loadPlaybackMedia(id, abort.signal, store);
          if (!abort.signal.aborted) rememberMediaCover(media, store.updateCover);
        } catch { /* Visible slots own retry and error presentation. */ }
      }
    };
    void Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
    return () => abort.abort();
  }, [ids, index, enabled, store]);
}