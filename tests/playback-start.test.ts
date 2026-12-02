import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { galleryTrackHarness, videoStartHarness } from './helpers/video-start-harness.ts';

const selected = { id: 'next', playing: true, rate: 1, loop: true };

test('gallery audio never restarts after handing playback to a video', () => {
  const loading = galleryTrackHarness('loading');
  loading.stopMusic.current?.(); loading.player.status = 'readyToPlay'; loading.render();
  equal(loading.player.plays, 0); loading.unmount();

  const gallery = galleryTrackHarness('readyToPlay');
  equal(gallery.player.plays, 1); equal(gallery.player.loop, true);
  equal(gallery.player.audioMixingMode, 'mixWithOthers');
  gallery.render({ enabled: false }); gallery.render({ enabled: true });
  equal(gallery.player.plays, 2); equal(gallery.player.pauses, 1);
  gallery.stopMusic.current?.();
  const video = videoStartHarness({ active: true, platform: 'ios' });
  gallery.player.status = 'loading'; gallery.render(); gallery.player.status = 'readyToPlay'; gallery.render();
  gallery.deadlines(12_000); gallery.unmount();
  equal(gallery.player.plays, 2); equal(gallery.player.pauses, 2);
  equal(video.player.plays, 1); equal(video.player.playing, true); video.unmount();
});

test('a warm video surface can prepare a real frame while the player stays paused', () => {
  for (const platform of ['ios', 'android'] as const) {
    const video = videoStartHarness({ platform });
    video.sourceLoaded(); video.deadlines(1500);
    deepEqual([...video.layers()], ['VideoView']); equal(video.player.timeUpdateEventInterval, 0);
    equal(video.player.plays, 0); equal(video.player.pauses, 0); deepEqual(video.player.seeks, []);

    video.frame(); deepEqual(video.frames, ['next']); equal(video.player.plays, 0);
    video.render({ current: true, active: true }); video.videoPlayback.select(selected);
    equal(video.view().props.player, video.player); deepEqual([...video.layers()], ['VideoView']);
    video.deadlines(350); deepEqual([...video.layers()], ['VideoView']);
    video.sourceLoaded(); video.timeUpdate(0.3, 2.8);
    equal(video.player.plays, 1); equal(video.player.pauses, 0);
    deepEqual(video.player.seeks, []); deepEqual(video.bufferReady, ['next']);
    video.unmount();
  }
});

test('a mounted neighboring player pauses when its page leaves selection', () => {
  const video = videoStartHarness({ active: true });
  video.frame(); deepEqual([...video.layers()], ['VideoView']);
  const lateFrame = video.view().props.onFirstFrameRender;
  video.videoPlayback.select(null); video.render({ current: false, active: false });
  deepEqual([...video.layers()], ['VideoView']); equal(video.player.pauses, 1);
  video.render({ current: true, active: true }); video.videoPlayback.select(selected);
  equal(video.player.plays, 2);
  video.unmount(); lateFrame(); deepEqual(video.frames, ['next']);
});

test('native buffering and late metadata never repeat the initial play command or seek', () => {
  const video = videoStartHarness({ active: true, duration: 0, status: 'loading', platform: 'ios' });
  equal(video.player.audioMixingMode, 'mixWithOthers'); equal(video.player.plays, 0);
  video.timeUpdate(0, 0); deepEqual(video.progress, []);
  video.player.status = 'readyToPlay'; video.render();
  video.frame(); video.timeUpdate(0.7, 24.47); video.nativeTime(0.82);
  video.player.duration = 28; video.sourceLoaded();
  video.player.playing = false; video.emit('playingChange', { isPlaying: false });
  video.player.status = 'loading'; video.render(); video.deadlines(220);
  video.player.status = 'readyToPlay'; video.player.playing = true; video.render(); video.emit('playingChange', { isPlaying: true });
  equal(video.player.plays, 1); equal(video.player.pauses, 0); equal(video.player.currentTime, 0.82); deepEqual(video.player.seeks, []);
  const stall = video.logs.find(value => value[0] === '[MyLike early stall]')?.[1];
  equal(stall.buffering, true); equal(stall.durationMs, 220);
  video.unmount();
});

test('the saved position is restored once when a cold player has loaded its duration', () => {
  const video = videoStartHarness({ active: true, bookmark: 12, status: 'loading', duration: 0 });
  video.timeUpdate(0, 0); video.player.status = 'readyToPlay'; video.render();
  equal(video.player.plays, 0); deepEqual(video.progress, []);
  video.player.duration = 28; video.sourceLoaded();
  deepEqual(video.player.seeks, [12]); equal(video.player.plays, 1);
  video.timeUpdate(12.65, 27.28); video.sourceLoaded();
  deepEqual(video.player.seeks, [12]); equal(video.player.plays, 1);
  video.unmount();
});

test('late native readiness after backgrounding cannot start the selected video', () => {
  const video = videoStartHarness({ active: true, status: 'loading' });
  video.videoPlayback.select(null); video.render({ active: false });
  video.player.status = 'readyToPlay'; video.sourceLoaded();
  equal(video.player.plays, 0);
  video.render({ active: true }); video.videoPlayback.select(selected);
  equal(video.player.plays, 1);
  video.unmount();
});
