import { equal } from 'node:assert/strict';
import { test } from 'node:test';
import { findLandscape, loadPlaybackMedia, urlExpiry } from '../src/mobile/media-cache.ts';

test('playback URL expiry comes from the hex path segment, with a conservative fallback', () => {
  const now = Date.parse('2026-12-12T12:00:00Z');
  const video = { id: '1', candidates: ['https://v26-web.douyinvod.com/abcdef0123/6b1d846d/video/tos/cn/x.mp4?a=6383'], size: { width: 720, height: 1280 } };
  equal(urlExpiry(video as never, now), 0x6b1d846d * 1000);

  const album = { id: '2', images: [{ candidates: ['https://p3.douyinpic.com/img/6b1d846d/x.jpeg'], liveCandidates: [] }], musicCandidates: [] };
  equal(urlExpiry(album as never, now), 0x6b1d846d * 1000);

  // 没有可解析的过期时间、或已经过期，都退回 10 分钟的保守窗口。
  const unknown = { id: '3', candidates: ['https://example.com/video.mp4'], size: { width: 1, height: 1 } };
  equal(urlExpiry(unknown as never, now), now + 600_000);
  const stale = { id: '4', candidates: ['https://v26-web.douyinvod.com/abcdef/5f5e1000/video/tos/x.mp4'], size: { width: 1, height: 1 } };
  equal(urlExpiry(stale as never, now), now + 600_000);
});
test('landscape navigation scans only one direction, resumes and stops on abort', async () => {
  const ids = ['0','1','2','3','4','5','6'];
  const abort = new AbortController();
  const calls: string[] = [];
  const read = async (id: string) => {
    calls.push(id);
    return { id, candidates: [], size: { width: id === '5' ? 200 : 50, height: 100 } } as never;
  };
  const skipped = new Set(['2']);
  const first = await findLandscape(ids, 1, 1, skipped, abort.signal, read);
  equal(first.target, null);
  equal(calls.join(','), '1,3,4');
  equal((await findLandscape(ids, first.resume, 1, skipped, abort.signal, read)).target?.index, 5);
  equal((await findLandscape(ids, 5, -1, skipped, abort.signal, async id => {
    abort.abort(); return read(id);
  })).target, null);
  equal(calls.join(','), '1,3,4,5,5');
});

test('playback reuses a persistent cache hit without fetching', async () => {
  const saved = { id: '42', publishedAt: 1, candidates: [] } as never;
  const store = { readMedia: async () => saved, mediaGeneration: () => 0, writeMedia: async () => {} };
  equal(await loadPlaybackMedia('42', new AbortController().signal, store), saved);
});
