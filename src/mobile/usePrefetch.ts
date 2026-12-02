import { useEffect } from 'react';
import { loadMedia, rememberMediaCover } from './media-cache';
import { prefetchIds } from './motion';
import { useMobile } from './context';

export function usePrefetch(ids: string[] | undefined, index: number, enabled: boolean) {
  const { store } = useMobile();
  useEffect(() => {
    if (!ids || !enabled) return;
    const abort = new AbortController();
    void (async () => {
      // One background lookup at a time; native players join these requests.
      for (const id of prefetchIds(ids, index)) {
        if (abort.signal.aborted) break;
        try {
          const media = await loadMedia(id, abort.signal);
          if (!abort.signal.aborted) rememberMediaCover(media, store.updateCover);
        } catch { /* Visible slots own retry and error presentation. */ }
      }
    })();
    return () => abort.abort();
  }, [ids, index, enabled, store]);
}
