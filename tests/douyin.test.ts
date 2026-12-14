import { deepEqual, equal, ok, rejects, throws } from 'node:assert/strict';
import { test } from 'node:test';

import { MediaUnavailableError, parseMediaDetail, resolveMedia } from '../src/douyin.ts';
import { clearMediaCache, loadPlaybackMedia } from '../src/mobile/media-cache.ts';

const SAMPLE_ID = '7637322941528689935';
const mediaUrl = 'https://media.example.test/play?signature=a%2Fb';
const detailBody = `{"status_code":0,"aweme_detail":{"aweme_id":${SAMPLE_ID},"desc":"测试",` +
  `"video":{"play_addr":{"url_list":["http://media.example.test/insecure","${mediaUrl}","${mediaUrl}"]}}}}`;

test('keeps real presentation metadata without inventing missing public counts', () => {
  const value = parseMediaDetail(JSON.stringify({ status_code: 0, aweme_detail: { aweme_id: SAMPLE_ID, video: { play_addr: { url_list: [mediaUrl] } },
    author: { nickname: '作者', sec_uid: 'MS4wLjABAAAA' + 'a'.repeat(60), avatar_thumb: { url_list: ['http://unsafe.test/a', 'https://images.example.test/avatar'] } },
    music: { title: '配乐' }, statistics: { digg_count: 0, comment_count: 12, collect_count: -1, share_count: 'unknown' },
  } }), SAMPLE_ID);
  equal(value.authorAvatar, 'https://images.example.test/avatar');
  equal(value.authorSecUid, 'MS4wLjABAAAA' + 'a'.repeat(60));
  deepEqual(value.statistics, { likes: 0, comments: 12 });
});

test('renders an article work as its cover plus title and body instead of an empty video', () => {
  const articleBody = JSON.stringify({
    status_code: 0,
    aweme_detail: {
      aweme_id: SAMPLE_ID,
      desc: '#神州大地各凭本事吃饭',
      media_type: 43,
      aweme_type: 163,
      video: { duration: 0, play_addr: { url_list: [mediaUrl] }, cover: { url_list: ['https://images.example.test/cover'] } },
      music: { title: '原声', play_url: { url_list: ['http://music.example.test/insecure', 'https://music.example.test/track'] } },
      article_info: {
        article_title: '有人在岸上喝彩',
        article_content: JSON.stringify({ markdown: '## 小标题\n\n神州大地，各凭本事吃饭。', long_article_abstract: '神州大地' }),
      },
    },
  });
  const value = parseMediaDetail(articleBody, SAMPLE_ID);
  ok('images' in value, '文章应当按单张图集返回封面');
  deepEqual(value.images, [{ candidates: ['https://images.example.test/cover'], liveCandidates: [] }]);
  equal(value.coverUrl, 'https://images.example.test/cover');
  equal(value.title, '有人在岸上喝彩\n小标题\n\n神州大地，各凭本事吃饭。');
  // 文章也带配乐：以前这里写死空数组，背景音乐永远不响。
  deepEqual(value.musicCandidates, ['https://music.example.test/track']);
});

test('rejects an invalid work ID before making a request', async (context) => {
  const request = context.mock.method(globalThis, 'fetch', async () => new Response(detailBody));
  await rejects(resolveMedia(`${SAMPLE_ID}&aid=1`), /作品 ID 无效/);
  equal(request.mock.callCount(), 0);
});

test('preserves the exact numeric ID and signed HTTPS address', () => {
  deepEqual(parseMediaDetail(detailBody, SAMPLE_ID), { id: SAMPLE_ID, title: '测试', candidates: [mediaUrl] });
  const otherId = String(BigInt(SAMPLE_ID) + 1n);
  throws(() => parseMediaDetail(detailBody.replace(SAMPLE_ID, otherId), SAMPLE_ID), /不同的作品 ID/);
});

test('picks a trusted static video cover and preserves its signed address', () => {
  const coverUrl = 'https://p3.douyinpic.com/video-cover.webp?signature=a%2Fb';
  const video = { play_addr: { url_list: [mediaUrl] }, cover: { url_list: ['https://other.test/cover.jpg'] }, origin_cover: { url_list: [coverUrl] } };
  const body = (value: unknown) => JSON.stringify({ status_code: 0, aweme_detail: { aweme_id: SAMPLE_ID, video: value } });
  equal(parseMediaDetail(body(video), SAMPLE_ID).coverUrl, coverUrl);
  equal(parseMediaDetail(body({ ...video, origin_cover: null }), SAMPLE_ID).coverUrl, undefined);
});

test('invalid cover candidates cannot crowd out a signed origin cover', () => {
  const url = 'https://p3.douyinpic.com/origin.webp?signature=a%2Fb';
  const video = { play_addr: { url_list: [mediaUrl] }, cover: { url_list: Array.from({ length: 8 }, (_, i) => `https://other.test/${i}.jpg`) }, origin_cover: { url_list: [url] } };
  const body = JSON.stringify({ status_code: 0, aweme_detail: { aweme_id: SAMPLE_ID, video } });
  equal(parseMediaDetail(body, SAMPLE_ID).coverUrl, url);
});

test('gallery detail uses the first trusted still image when there is no video cover', () => {
  const url = 'https://p3.douyinpic.com/gallery.webp?signature=a%2Fb';
  const body = JSON.stringify({ status_code: 0, aweme_detail: { aweme_id: SAMPLE_ID, images: [
    { url_list: ['https://other.test/cover.jpg'] }, { display_image: { url_list: [url] } },
  ] } });
  equal(parseMediaDetail(body, SAMPLE_ID).coverUrl, url);
});

test('reads the public author name for the playback caption', () => {
  const body = JSON.stringify({ status_code: 0, aweme_detail: {
    aweme_id: SAMPLE_ID,
    video: { play_addr: { url_list: [mediaUrl] } },
    author: { nickname: ' 作者 ' },
  } });
  equal(parseMediaDetail(body, SAMPLE_ID).author, '作者');
});
test('keeps display dimensions for proportional fitting and omits invalid dimensions', () => {
  const body = (width: unknown, height: unknown) => JSON.stringify({ status_code: 0, aweme_detail: { aweme_id: SAMPLE_ID, video: { width, height, play_addr: { url_list: [mediaUrl] } } } });
  const portrait = parseMediaDetail(body(1080, 1920), SAMPLE_ID); ok('candidates' in portrait); deepEqual(portrait.size, { width: 1080, height: 1920 });
  const unknown = parseMediaDetail(body('1080', -1920), SAMPLE_ID); equal('size' in unknown, false);
});

test('keeps gallery pages in order and separates pictures, H.264 clips and album music', () => {
  const imageUrl = 'https://images.example.test/1.webp';
  const lastImageUrl = 'https://images.example.test/3.webp';
  const lastClip = 'https://media.example.test/clip-3?signature=a%2Fb';
  const otherClip = 'https://media.example.test/alternate.mp4';
  const albumMusic = 'https://media.example.test/music.m4a?signature=a%2Fb';
  const backupMusic = 'https://media.example.test/music-backup.m4a';
  const body = JSON.stringify({ status_code: 0, aweme_detail: {
    aweme_id: SAMPLE_ID,
    desc: '图集',
    video: { play_addr: { url_list: ['https://media.example.test/background-track'] } },
    music: {
      play_url: { url_list: [albumMusic, 'http://media.example.test/insecure'] },
      matched_pgc_sound: { play_url: { url_list: [albumMusic, backupMusic] } },
    },
    images: [
      { url_list: [imageUrl, imageUrl], video: {
        play_addr: { url_list: [otherClip] },
        play_addr_h264: { url_list: [mediaUrl] },
      } },
      { url_list: ['http://images.example.test/invalid'] },
      { url_list: [lastImageUrl], live_image: { url_list: [lastClip, lastClip, 'http://media.example.test/invalid'] } },
    ],
  } });
  deepEqual(parseMediaDetail(body, SAMPLE_ID), { id: SAMPLE_ID, title: '图集', musicCandidates: [albumMusic, backupMusic], images: [
    { candidates: [imageUrl], liveCandidates: [mediaUrl, otherClip] },
    { candidates: [], liveCandidates: [] },
    { candidates: [lastImageUrl], liveCandidates: [lastClip] },
  ] });
});

test('an HTTP 200 with no work data is not a successful lookup', async (context) => {
  context.mock.method(globalThis, 'fetch', async () => new Response('{"status_code":0}'));
  await rejects(resolveMedia(SAMPLE_ID), error => error instanceof Error && !(error instanceof MediaUnavailableError) && error.message.includes('没有作品数据'));
});

test('only work-specific detail failures are eligible for a playback skip', () => {
  const otherId = String(BigInt(SAMPLE_ID) + 1n);
  throws(() => parseMediaDetail('{"status_code":2053}', SAMPLE_ID), MediaUnavailableError);
  throws(() => parseMediaDetail(`{"status_code":0,"aweme_detail":null,"filter_detail":{"aweme_id":${SAMPLE_ID},"filter_reason":"status_self_see"}}`, SAMPLE_ID), MediaUnavailableError);
  throws(() => parseMediaDetail(`{"status_code":0,"aweme_detail":{"aweme_id":${SAMPLE_ID}}}`, SAMPLE_ID), MediaUnavailableError);
  for (const payload of [{ status_code: 2154 }, { status_code: 0, aweme_detail: null, filter_detail: { aweme_id: otherId, filter_reason: 'status_self_see' } }]) {
    throws(() => parseMediaDetail(JSON.stringify(payload), SAMPLE_ID), error => error instanceof Error && !(error instanceof MediaUnavailableError));
  }
});

test('the playback lookup confirms an empty detail before skipping and accepts a successful retry', async (context) => {
  clearMediaCache();
  const emptyDetail = '{"status_code":0,"aweme_detail":null}';
  const bodies = [emptyDetail, emptyDetail, emptyDetail, detailBody];
  const fetch = context.mock.method(globalThis, 'fetch', async () => new Response(bodies.shift()));
  try {
    await rejects(loadPlaybackMedia(SAMPLE_ID, new AbortController().signal), MediaUnavailableError);
    equal(fetch.mock.callCount(), 2);
    equal((await loadPlaybackMedia(SAMPLE_ID, new AbortController().signal)).id, SAMPLE_ID);
    equal(fetch.mock.callCount(), 4);
  } finally { clearMediaCache(); }
});


test('the guest detail request does not send credentials', async (context) => {
  const request = context.mock.method(globalThis, 'fetch', async () => new Response(detailBody));
  const video = await resolveMedia(SAMPLE_ID);
  const [url, options] = request.mock.calls[0].arguments as unknown as [string, RequestInit];
  equal(new URL(url).searchParams.get('aweme_id'), SAMPLE_ID);
  equal(options.credentials, 'omit');
  equal(new Headers(options.headers).has('cookie'), false);
  deepEqual(video, { id: SAMPLE_ID, title: '测试', candidates: [mediaUrl] });
});
