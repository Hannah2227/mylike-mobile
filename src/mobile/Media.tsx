import { useEvent, useEventListener } from 'expo';
import { useVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ActivityIndicator, Image, Platform, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { GalleryMusic } from '../GalleryMusic';
import { LiveClip } from '../LiveClip';
import { mediaHeaders, MediaUnavailableError, type MediaResult } from '../douyin';
import { forgetMedia, loadPlaybackMedia, peekMedia, rememberMediaCover } from './media-cache';
import type { Point, Work } from './model';
import { useMobile } from './context';
import { isLandscapeSize, neighborPages, pageTranslation, videoFit, type MediaSize } from './layout';
import { hasPreloadHeadroom, type FeedPlayback } from './playback';
import { createEarlyStallProbe, createFrameProbe } from './frame-metrics';

export type MediaControl = { id: string; retry: () => void; seek: ((seconds: number) => void) | null; silence?: () => void; fullscreen?: () => void };
export type MediaInfo = { id: string; work: Work | null; data: MediaResult | null; error: string; unavailable?: boolean; photos: number; hasLive: boolean; musicUnavailable: boolean; livePhase: 'none' | 'loading' | 'ready' | 'failed'; landscape: boolean };
export const MediaSlot = memo(function MediaSlot({ id, current, active, preload, preloadRequest, retained, paused, boosted, rate, point, photo, photoX, width, height, allowZoom, revision, control, videoPlayback, surfaceToken = 0, liveOff = false, onInfo, onTime, onReady, onVisual, onBufferReady, onEnd, onPause, onFullscreen, onPlayer }: {
  id: string; current: boolean; active: boolean; preload: boolean; preloadRequest: number; retained: boolean; paused: boolean; boosted: boolean; rate: number;
  point: Point | null; photo: number; photoX: SharedValue<number>; width: number; height: number; allowZoom: boolean; revision: number; control: RefObject<MediaControl | null>; videoPlayback: FeedPlayback;
  surfaceToken?: number;
  // 横屏页自己会播实况：这里让开画面和声音，但配乐照旧，别把背景乐一起掐掉。
  liveOff?: boolean;
  onInfo: (info: MediaInfo) => void; onTime: (id: string, seconds: number, duration: number, force: boolean) => void;
  onReady: (id: string) => void; onVisual: (id: string, ready: boolean) => void; onBufferReady: (id: string) => void; onEnd: () => boolean; onPause: () => void;
  onFullscreen?: (player: VideoPlayer) => void; onPlayer?: (player: VideoPlayer | null) => void;
}) {
  const { store } = useMobile(); const { work: readWork } = store; const [work, setWork] = useState<Work | null>(null); const [data, setData] = useState<MediaResult | null>(() => peekMedia(id));
  const [error, setError] = useState<{ message: string; unavailable: boolean } | null>(null); const [attempt, setAttempt] = useState(0); const [candidate, setCandidate] = useState(0);
  const [musicUnavailable, setMusicUnavailable] = useState(false); const [liveFailed, setLiveFailed] = useState(false);
  const [livePhase, setLivePhase] = useState<MediaInfo['livePhase']>('none');
  const lastTime = useRef(point?.kind === 'video' ? point.value : 0);
  const currentRole = useRef(current); currentRole.current = current;
  const preloadFailed = useRef(false);
  const stopMusic = useRef<(() => void) | null>(null); const stopClip = useRef<(() => void) | null>(null);
  const needed = active || retained || preload;
  useEffect(() => { let mounted = true; void readWork(id).then(value => { if (mounted) setWork(value); }).catch(() => { if (mounted) setWork(null); }); return () => { mounted = false; }; }, [id, revision, attempt]);
  useEffect(() => {
    if (!needed || data) return;
    const abort = new AbortController(); setError(null);
    void loadPlaybackMedia(id, abort.signal, store, attempt > 0).then(value => { if (!abort.signal.aborted) setData(value); })
      .catch(failure => {
        if (abort.signal.aborted) return;
        preloadFailed.current = !currentRole.current;
        setError({ message: failure instanceof Error ? failure.message : '无法取得作品详情。', unavailable: failure instanceof MediaUnavailableError });
      });
    return () => abort.abort();
  }, [id, needed, data, attempt, store]);
  useEffect(() => { if (data) rememberMediaCover(data, store.updateCover); }, [data, store]);
  useLayoutEffect(() => { setLiveFailed(false); setLivePhase('none'); }, [photo]);
  const retry = useCallback(() => { stopMusic.current?.(); stopClip.current?.(); forgetMedia(id); setData(null); setError(null); setCandidate(0); setMusicUnavailable(false); setLiveFailed(false); setAttempt(n => n + 1); }, [id]);
  // 横屏视频的「全屏观看」：把这一页的播放器交给横屏页（同一个播放器换一块画面），进度和声音都不断。
  const [player, setPlayer] = useState<VideoPlayer | null>(null);
  const [videoSize, setVideoSize] = useState<{ width: number; height: number } | null>(null);
  const reportSize = useCallback((value: { width: number; height: number } | undefined) => {
    setVideoSize(previous => !value ? null : previous && previous.width === value.width && previous.height === value.height ? previous : value);
  }, []);
  const commands = useMemo<MediaControl>(() => ({ id, retry, seek: seconds => videoPlayback.seek(id, seconds), silence: () => { stopMusic.current?.(); stopClip.current?.(); }, fullscreen: () => { if (player) onFullscreen?.(player); } }), [id, retry, videoPlayback, player, onFullscreen]);
  useLayoutEffect(() => {
    if (!current) return;
    control.current = commands;
    onPlayer?.(player);
    return () => { if (control.current === commands) control.current = null; };
  }, [current, commands, control, player, onPlayer]);
  const album = data && 'images' in data ? data : null;
  const frame = album?.images[Math.max(0, Math.min(photo, album.images.length - 1))];
  const uri = data && 'candidates' in data ? data.candidates[candidate] : undefined;
  const size = data && 'candidates' in data ? data.size : undefined;
  const exhausted = Boolean(data && 'candidates' in data && !uri);
  const unavailable = Boolean(error?.unavailable) || (exhausted && attempt > 0);
  const failure = error?.message || (exhausted ? '媒体地址暂不可播放，请重新取链。' : '');
  const lastPreloadRequest = useRef(0);
  useEffect(() => {
    if (lastPreloadRequest.current === preloadRequest) return;
    lastPreloadRequest.current = preloadRequest;
    if (preloadRequest && preload && !current && failure) retry();
  }, [preloadRequest, preload, current, failure, retry]);
  useEffect(() => { if (current && active && preloadFailed.current && failure) { preloadFailed.current = false; setError(null); setCandidate(0); setAttempt(value => value + 1); } }, [current, active, failure]);
  // 邻页一旦被允许预热就把播放器挂上：让它自己准备首帧，滑过去时不用再等解码。
  const keepVideo = Boolean(uri) && (active || retained || preload);
  const visual = useMemo(() => ({}), [album, uri, keepVideo]);
  const [rendered, setRendered] = useState<object | null>(null);
  const hasFrame = rendered === visual;
  const showFrame = useCallback(() => setRendered(visual), [visual]);
  useLayoutEffect(() => {
    if (!hasFrame) return;
    onVisual(id, true);
    return () => onVisual(id, false);
  }, [hasFrame, id, onVisual]);
  useLayoutEffect(() => {
    onInfo({ id, work, data, error: failure, unavailable, photos: album?.images.length ?? 1, hasLive: Boolean(frame?.liveCandidates.length) && !liveFailed, musicUnavailable, livePhase, landscape: isLandscapeSize(videoSize ?? undefined) });
  }, [id, work, data, failure, unavailable, album, frame, liveFailed, musicUnavailable, livePhase, videoSize, onInfo]);
  useEffect(() => { if (current && (hasFrame || failure)) onReady(id); }, [current, hasFrame, failure, id, onReady]);
  const clipFailed = useCallback(() => setLiveFailed(true), []);
  const musicFailed = useCallback(() => setMusicUnavailable(true), []);
  return <View style={[StyleSheet.absoluteFill, styles.surface]}>
    {uri && keepVideo && <Video key={uri} id={id} uri={uri} current={current} active={active}
      width={width} height={height} sourceSize={size} allowZoom={allowZoom} position={lastTime} videoPlayback={videoPlayback} surfaceToken={surfaceToken} onSize={reportSize} onPlayer={setPlayer} onTime={onTime} onFrame={showFrame} onBufferReady={onBufferReady} onEnd={onEnd} onPause={onPause} onFailure={() => { if (!currentRole.current) preloadFailed.current = true; setCandidate(n => n === candidate ? n + 1 : n); }} />}
    {album && <Gallery id={id} images={album.images} photo={photo} width={width} x={photoX} current={current} active={active} retained={retained} liveOff={liveOff}
      paused={paused} boosted={boosted} rate={rate} stopClip={stopClip} onReady={showFrame} onUnavailable={clipFailed} onPhase={setLivePhase} />}
    {album && current && needed && album.musicCandidates.length > 0 && <GalleryMusic key={id} candidates={album.musicCandidates} enabled={active && !paused} stopMusic={stopMusic} onUnavailable={musicFailed} />}
  </View>;
});
function Video({ id, uri, current, active, width, height, sourceSize, allowZoom, position, videoPlayback, surfaceToken, onSize, onPlayer, onTime, onFrame, onBufferReady, onEnd, onPause, onFailure }: {
  id: string; uri: string; current: boolean; active: boolean;
  width: number; height: number; sourceSize?: MediaSize; allowZoom: boolean; position: RefObject<number>; videoPlayback: FeedPlayback;
  surfaceToken: number; onSize?: (value: { width: number; height: number } | undefined) => void; onPlayer?: (player: VideoPlayer | null) => void;
  onTime: (id: string, seconds: number, duration: number, force: boolean) => void;
  onFrame: () => void; onBufferReady: (id: string) => void; onEnd: () => boolean; onPause: () => void; onFailure: () => void;
}) {
  const source = useMemo(() => ({ uri, headers: mediaHeaders }), [uri]);
  const player = useVideoPlayer(source, value => {
    value.staysActiveInBackground = false;
    value.muted = true;
    if (Platform.OS === 'ios') value.audioMixingMode = 'mixWithOthers';
    value.bufferOptions = { preferredForwardBufferDuration: 3, waitsToMinimizeStalling: true, minBufferForPlayback: 0.6 };
  });
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const metadata = useEvent(player, 'sourceLoad');
  const track = useEvent(player, 'videoTrackChange', { videoTrack: player.videoTrack });
  const size = sourceSize ?? track.videoTrack?.size ?? metadata?.availableVideoTracks[0]?.size;
  // 横屏判定用真实播放轨道的尺寸（详情里的尺寸可能和实际播出来的不一致，会把能横的视频漏掉）。
  const realSize = track.videoTrack?.size ?? metadata?.availableVideoTracks[0]?.size ?? sourceSize;
  const fit = videoFit(width, height, size, allowZoom);
  // 把真实画面尺寸报上去：宽大于高才算横屏，方形和竖屏不出「全屏观看」；尺寸还没到就先出，拿到再纠正。
  useEffect(() => { onSize?.(realSize); }, [realSize?.width, realSize?.height, onSize]);
  useEffect(() => { onPlayer?.(player); return () => { onPlayer?.(null); }; }, [player, onPlayer]);
  const attachment = useMemo(() => ({}), [player]);
  const attached = useRef<object | null>(null);
  const [renderedFrame, setRenderedFrame] = useState<object | null>(null);
  const [waiting, setWaiting] = useState(false);
  const presented = renderedFrame === attachment;
  const headroom = useRef(false);
  const callbacks = useRef({ onTime, onFailure }); callbacks.current = { onTime, onFailure };
  const frameProbe = useMemo(() => __DEV__ ? createFrameProbe(() => performance.now(), value => console.info('[MyLike first frame]', value)) : null, [attachment]);
  const stallProbe = useMemo(() => __DEV__ ? createEarlyStallProbe(() => performance.now(), value => console.info('[MyLike early stall]', value)) : null, []);

  useLayoutEffect(() => videoPlayback.register(id, player, position, (seconds, duration) => {
    stallProbe?.reset();
    callbacks.current.onTime(id, seconds, duration, true);
  }), [id, player, position, videoPlayback, stallProbe]);
  useLayoutEffect(() => {
    if (status === 'readyToPlay') videoPlayback.ready(id, player);
    if (status === 'loading' && videoPlayback.owns(player)) stallProbe?.interrupt(player.currentTime, player.bufferedPosition, true);
  }, [id, status, metadata, player, videoPlayback, stallProbe]);
  useLayoutEffect(() => { player.timeUpdateEventInterval = active && current ? 0.5 : 0; }, [active, current, player]);
  useLayoutEffect(() => {
    attached.current = attachment;
    return () => { attached.current = null; };
  }, [attachment]);
  useLayoutEffect(() => {
    if (current) frameProbe?.select();
    else headroom.current = false;
  }, [current, frameProbe]);

  useEventListener(player, 'timeUpdate', ({ currentTime, bufferedPosition }) => {
    if (!videoPlayback.owns(player) || !Number.isFinite(currentTime)) return;
    if (player.playing && status === 'readyToPlay') {
      if (currentTime > position.current) { stallProbe?.resume(); stallProbe?.advance(); }
      if (!headroom.current && hasPreloadHeadroom(currentTime, bufferedPosition, player.duration, player.playbackRate)) {
        headroom.current = true;
        onBufferReady(id);
      }
    }
    position.current = currentTime;
    onTime(id, currentTime, player.duration, false);
  });
  useEventListener(player, 'playingChange', ({ isPlaying }) => {
    if (__DEV__ && isPlaying) videoPlayback.playing(player);
    if (!videoPlayback.owns(player)) return;
    if (isPlaying) stallProbe?.resume();
    else stallProbe?.interrupt(player.currentTime, player.bufferedPosition, player.status === 'loading');
  });
  useEventListener(player, 'playToEnd', () => {
    if (!videoPlayback.owns(player)) return;
    if (videoPlayback.looping()) return;
    if (!videoPlayback.canAdvance(player)) {
      if (!player.playing) videoPlayback.replay(id);
      return;
    }
    // 交给 feed 决定翻下一条；翻不出去就原地重播，不能停在片尾黑屏等暂停。
    if (onEnd()) { videoPlayback.end(player); return; }
    if (!videoPlayback.replay(id)) onPause();
  });
  useEffect(() => { if (status === 'error') callbacks.current.onFailure(); }, [status]);
  useEffect(() => {
    if (!active || !presented || status !== 'loading') { setWaiting(false); return; }
    const timeout = setTimeout(() => setWaiting(true), 350);
    return () => clearTimeout(timeout);
  }, [active, status, presented]);

  return <>
    <VideoView key={surfaceToken} player={player} nativeControls={false} contentFit={fit} surfaceType="textureView" allowsVideoFrameAnalysis={false} style={[StyleSheet.absoluteFill, styles.surface]}
      onFirstFrameRender={() => {
        if (attached.current !== attachment) return;
        frameProbe?.frame(); setRenderedFrame(attachment); onFrame();
      }} />
    {waiting && active && <ActivityIndicator style={styles.wait} color="#fff" />}
  </>;
}
function Picture({ candidates, onLoad }: { candidates: string[]; onLoad?: () => void }) {
  const [candidate, set] = useState(0); const [loaded, setLoaded] = useState(false); const uri = candidates[candidate];
  // A preloaded picture may become current without another native load event.
  useEffect(() => { if (loaded || !uri) onLoad?.(); }, [loaded, uri, onLoad]);
  return uri ? <Image source={{ uri, headers: mediaHeaders }} onLoad={() => setLoaded(true)} onError={() => { set(n => n === candidate ? n + 1 : n); }} fadeDuration={0} resizeMode="contain" style={[StyleSheet.absoluteFill, styles.surface]} /> : <View style={[StyleSheet.absoluteFill, styles.placeholder, styles.surface]}><Text style={styles.posterTitle}>图片暂不可用</Text></View>;
}
function PhotoSlot({ index, x, width, current, children }: { index: number; x: SharedValue<number>; width: number; current: boolean; children: React.ReactNode }) {
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: current ? pageTranslation(x.value, index, width) : 0 }] }));
  return <Animated.View style={[StyleSheet.absoluteFill, styles.surface, style]}>{children}</Animated.View>;
}
function Gallery({ id, images, photo, width, x, current, active, retained, liveOff = false, paused, boosted, rate, stopClip, onReady, onUnavailable, onPhase }: {
  id: string; images: Extract<MediaResult, { images: unknown }>['images']; photo: number; width: number; x: SharedValue<number>;
  current: boolean; active: boolean; retained: boolean; liveOff?: boolean; paused: boolean; boosted: boolean; rate: number; stopClip: RefObject<(() => void) | null>;
  onReady: () => void; onUnavailable: () => void;
  onPhase: (phase: 'loading' | 'ready' | 'failed') => void;
}) {
  // Keep the previous picture in the prepared album until it becomes current.
  const lastPhoto = useRef(0);
  if (current) lastPhoto.current = Math.max(0, Math.min(images.length - 1, photo));
  const selected = lastPhoto.current;
  const slots = current ? neighborPages(selected, images.length) : [selected];
  return <View style={[StyleSheet.absoluteFill, styles.surface]}>
    {slots.map(index => <PhotoSlot key={index} index={index} x={x} width={width} current={current}>
      <Picture candidates={images[index].candidates} onLoad={index === selected ? onReady : undefined} />
      {current && index === selected && (active || retained) && !liveOff && images[index].liveCandidates.length > 0 && <LiveClip key={`${id}:${index}`} candidates={images[index].liveCandidates}
        playing repeat paused={!active || paused} rate={boosted ? 2 : rate} stopVideo={stopClip} showDiagnostic={false}
        poster={<Picture candidates={images[index].candidates} />} onUnavailable={onUnavailable} onPhase={onPhase} />}
    </PhotoSlot>)}
  </View>;
}
const styles = StyleSheet.create({ surface: { backgroundColor: '#000', overflow: 'hidden' }, placeholder: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 45 }, posterTitle: { color: '#ffffff66', textAlign: 'center', marginTop: 15 }, wait: { position: 'absolute', top: '48%', alignSelf: 'center', zIndex: 1 } });
