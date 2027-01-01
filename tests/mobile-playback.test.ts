import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { createFeedPlayback, hasPreloadHeadroom, resumeSeekTarget } from '../src/mobile/playback.ts';
import { createFrameProbe } from '../src/mobile/frame-metrics.ts';

function target(id: string, events: string[]) {
  return { status: 'readyToPlay', muted: true, playbackRate: 1, loop: false, currentTime: 0, duration: 30,
    play() { events.push(`${id}:play`); }, pause() { events.push(`${id}:pause`); } };
}

const selection = (id: string, playing = true, rate = 1, loop = true) => ({ id, playing, rate, loop });

test('a prepared player starts muted during settling and is promoted without a second play', () => {
  const feed = createFeedPlayback(); const events: string[] = [];
  const a = target('A', events), b = target('B', events);
  feed.register('A', a, { current: 0 }, () => {});
  feed.register('B', b, { current: 0 }, () => {});
  feed.select(selection('A'));
  feed.preview('B'); feed.preview('B');
  equal(b.muted, true); equal(feed.owns(a), true); equal(feed.owns(b), false);
  equal(feed.end(b), false);
  feed.select(selection('B'));
  feed.cancelPreview();
  deepEqual(events, ['A:play', 'B:play', 'A:pause']);
  equal(b.muted, false); equal(feed.owns(b), true);
});

test('an interrupted settle restores the prepared clock and leaves the owner playing', () => {
  const feed = createFeedPlayback(); const events: string[] = [];
  const a = target('A', events), b = target('B', events);
  feed.register('A', a, { current: 0 }, () => {});
  feed.register('B', b, { current: 0 }, () => {});
  feed.select(selection('A'));
  feed.preview('B'); b.currentTime = 0.04; feed.cancelPreview();
  equal(b.currentTime, 0); equal(b.muted, true); equal(feed.owns(a), true);
  deepEqual(events, ['A:play', 'B:play', 'B:pause']);
});

test('handoff timing handles native playback both before and after commit', () => {
  for (const early of [true, false]) {
    let time = 0;
    const reports: unknown[] = [];
    const feed = createFeedPlayback(value => reports.push(value), () => time);
    const player = target('work', []);
    feed.register('work', player, { current: 0 }, () => {});
    feed.preview('work');
    if (early) { time = 10; feed.playing(player); }
    time = 40; feed.select(selection('work'));
    time = 70; feed.playing(player);
    deepEqual(reports, [{ commandToCommitMs: 40, commandToPlayingMs: early ? 10 : 70, commitToPlayingMs: early ? -30 : 30 }]);
  }
});

test('returning after autoplay rewinds the completed video and rejects a late end', () => {
  for (const ended of [true, false]) {
    const feed = createFeedPlayback(); const events: string[] = [];
    const a = target('A', events), b = target('B', events);
    const position = { current: 0 };
    feed.register('A', a, position, () => {});
    feed.register('B', b, { current: 0 }, () => {});
    feed.select(selection('A', true, 1, false));
    a.currentTime = ended ? 30 : 29.8;
    if (ended) feed.end(a);
    feed.select(selection('B', true, 1, false));
    equal(a.currentTime, 0); equal(position.current, 0);
    feed.preview('A'); feed.select(selection('A', true, 1, false));
    equal(feed.owns(a), true); equal(feed.canAdvance(a), false);
    feed.seek('A', 29.9); equal(feed.canAdvance(a), true);
  }
});

test('only the committed video plays, with one handoff even during rapid reversals', () => {
  const video = createFeedPlayback(); const events: string[] = [];
  const first = target('first', events); const next = target('next', events);
  const removeFirst = video.register('first', first, { current: 0 }, () => {});
  video.register('next', next, { current: 0 }, () => {});
  video.ready('next', next); deepEqual(events, []);
  video.select(selection('first')); video.select(selection('first')); video.ready('first', first);
  deepEqual(events, ['first:play']); equal(next.muted, true);
  video.select(selection('next')); video.select(selection('first'));
  deepEqual(events, ['first:play', 'first:pause', 'next:play', 'next:pause', 'first:play']);
  equal(first.muted, false); equal(next.muted, true);
  video.select(selection('next')); removeFirst(); video.ready('first', first);
  deepEqual(events.slice(-2), ['first:pause', 'next:play']); equal(video.owns(next), true);
});

test('late starts and releases are scoped to a specific native player instance and selection', () => {
  const video = createFeedPlayback(); const events: string[] = [];
  const old = target('old', events); old.status = 'loading';
  const replacement = target('replacement', events); replacement.status = 'loading';
  const removeOld = video.register('work', old, { current: 0 }, () => {});
  video.select(selection('work')); video.register('work', replacement, { current: 0 }, () => {});
  old.status = 'readyToPlay'; video.ready('work', old); removeOld();
  video.select(null); replacement.status = 'readyToPlay'; video.ready('work', replacement);
  deepEqual(events, []);
  video.select(selection('work')); video.ready('work', replacement);
  deepEqual(events, ['replacement:play']); equal(video.owns(old), false);
});

test('pause checkpoints the owner once and explicit seek and speed changes preserve that player', () => {
  const video = createFeedPlayback(); const events: string[] = []; const positions: number[] = [];
  const player = target('work', events); const position = { current: 0 };
  video.register('work', player, position, seconds => positions.push(seconds));
  video.select(selection('work', true, 2)); equal(player.playbackRate, 2);
  video.select(selection('work', true, 3)); equal(player.playbackRate, 3);
  video.select(selection('work')); equal(player.playbackRate, 1);
  player.currentTime = 7.2;
  video.select(selection('work', false)); video.select(selection('work', false)); video.ready('work', player);
  video.seek('work', 15); video.select(selection('work'));
  deepEqual(events, ['work:play', 'work:pause', 'work:play']);
  deepEqual(positions, [7.2, 15]); equal(player.currentTime, 15);
});

test('end advances at most once and replay after an explicit pause starts at zero', () => {
  const video = createFeedPlayback(); const events: string[] = [];
  const player = target('work', events);
  video.register('work', player, { current: 0 }, () => {});
  video.select(selection('work', true, 1, false)); player.currentTime = 30;
  equal(video.end(player), true); equal(video.end(player), false);
  video.ready('work', player); video.select(selection('work', true, 1, false));
  deepEqual(events, ['work:play', 'work:pause']);
  video.select(selection('work', false, 1, false)); video.select(selection('work', true, 1, false));
  equal(player.currentTime, 0); equal(video.owns(player), true);
});

test('a real bookmark is clamped and a nearly matching clock position is kept', () => {
  equal(resumeSeekTarget(0, 0, 60), null); equal(resumeSeekTarget(0, 0.05, 60), null);
  equal(resumeSeekTarget(24, 0.05, 60), 24); equal(resumeSeekTarget(24, 24.03, 60), null);
  // 停在片尾的记录（含超过时长的脏数据）一律从头开始，不能一进来就播完再被自动翻走。
  equal(resumeSeekTarget(60, 30, 60), 0); equal(resumeSeekTarget(80, 0, 60), null);
  equal(resumeSeekTarget(59.5, 30, 60), 0);
});

test('warming needs actual progress and enough buffered media for the current rate or remaining clip', () => {
  equal(hasPreloadHeadroom(0, 24, 30, 1), false);
  equal(hasPreloadHeadroom(0.3, 0.8, 30, 1), false);
  equal(hasPreloadHeadroom(0.3, 1.8, 30, 2), false);
  equal(hasPreloadHeadroom(0.3, 1.8, 30, 1), true);
  equal(hasPreloadHeadroom(0.3, 0.7, 0.7, 2), true);
});

test('first-frame measurements distinguish decoded neighbors from cold starts without identifiers', () => {
  let time = 0; const values: { prepared: boolean; afterSelectionMs: number }[] = [];
  const warm = createFrameProbe(() => time, value => values.push(value));
  time = 40; warm.frame(); time = 1000; warm.select(); warm.select(); warm.frame();
  deepEqual(values, [{ prepared: true, afterSelectionMs: 0 }]);
  time = 2000;
  const cold = createFrameProbe(() => time, value => values.push(value)); cold.select(); time = 2286.4; cold.frame();
  deepEqual(values[1], { prepared: false, afterSelectionMs: 286 });
});
