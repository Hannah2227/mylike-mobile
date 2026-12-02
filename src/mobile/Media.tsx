import { useEvent, useEventListener } from 'expo';
import { useVideoPlayer, VideoView } from 'expo-video';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ActivityIndicator, Image, Platform, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { GalleryMusic } from '../GalleryMusic';
import { LiveClip } from '../LiveClip';
import { mediaHeaders, MediaUnavailableError, type MediaResult } from '../douyin';
import { forgetMedia, loadPlaybackMedia, peekMedia, rememberMediaCover } from './media-cache';
import type { Point, Work } from './model';
import { useMobile } from './context';
import { neighborPages, pageTranslation, videoFit, type MediaSize } from './layout';
import { hasPreloadHeadroom, type FeedPlayback } from './playback';
import { createEarlyStallProbe, createFrameProbe } from './frame-metrics';

export type MediaControl = { id: string; retry: () => void; seek: ((seconds: number) => void) | null; silence?: () => void };
export type MediaInfo = { id: string; work: Work | null; data: MediaResult | null; error: string; unavailable?: boolean; photos: number; hasLive: boolean; musicUnavailable: boolean; livePhase: 'none' | 'loading' | 'ready' | 'failed' };
export const MediaSlot = memo(function MediaSlot({ id, current, active, preload, preloadRequest, moving, retained, paused, boosted, rate, point, photo, photoX, width, height, allowZoom, revision, control, videoPlayback, onInfo, onTime, onReady, onVisual, onBufferReady, onEnd, onPause }: {
  id: string; current: boolean; active: boolean; preload: boolean; preloadRequest: number; moving: boolean; retained: boolean; paused: boolean; boosted: boolean; rate: number;
  point: Point | null; photo: number; photoX: SharedValue<number>; width: number; height: number; allowZoom: boolean; revision: number; control: RefObject<MediaControl | null>; videoPlayback: FeedPlayback;
  onInfo: (info: MediaInfo) => void; onTime: (id: string, seconds: number, duration: number, force: boolean) => void;
  onReady: (id: string) => void; onVisual: (id: string, ready: boolean) => void; onBufferReady: (id: string) => void; onEnd: () => boolean; onPause: () => void;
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
  const preparedVideo = useRef(false);
  useEffect(() => { let mounted = true; void readWork(id).then(value => { if (mounted) setWork(value); }).catch(() => { if (mounted) setWork(null); }); return () => { mounted = false; }; }, [id, revision, attempt]);
  useEffect(() => {
    if (!needed || data) return;
    const abort = new AbortController(); setError(null);
    void loadPlaybackMedia(id, abort.signal).then(value => { if (!abort.signal.aborted) setData(value); })
      .catch(failure => {
        if (abort.signal.aborted) return;
        preloadFailed.current = !currentRole.current;
        setError({ message: failure instanceof Error ? failure.message : '无法取得作品详情。', unavailable: failure instanceof MediaUnavailableError });
      });
    return () => abort.abort();
  }, [id, needed, data, attempt]);
  useEffect(() => { if (data) rememberMediaCover(data, store.updateCover); }, [data, store]);
  useLayoutEffect(() => { setLiveFailed(false); setLivePhase('none'); }, [photo]);
  const retry = useCallback(() => { stopMusic.current?.(); stopClip.current?.(); forgetMedia(id); setData(null); setError(null); setCandidate(0); setMusicUnavailable(false); setLiveFailed(false); setAttempt(n => n + 1); }, [id]);
  const commands = useMemo<MediaControl>(() => ({ id, retry, seek: seconds => videoPlayback.seek(id, seconds), silence: () => { stopMusic.current?.(); stopClip.current?.(); } }), [id, retry, videoPlayback]);
  useLayoutEffect(() => {
    if (!current) return;
    control.current = commands;
    return () => { if (control.current === commands) control.current = null; };
  }, [current, commands, control]);
  const album = data && 'images' in data ? data : null;
  const frame = album?.images[Math.max(0, Math.min(photo, album.images.length - 1))];
  const uri = data && 'candidates' in data ? data.candidates[candidate] : undefined;
  const size = data && 'candidates' in data ? data.size : undefined;
  const exhausted = Boolean(data && 'candidates' in data && !uri);
  const unavailable = exhausted || Boolean(error?.unavailable);
  const failure = error?.message || (exhausted ? '媒体地址暂不可播放，请重新取链。' : '');
  const lastPreloadRequest = useRef(0);
  useEffect(() => {
    if (lastPreloadRequest.current === preloadRequest) return;
    lastPreloadRequest.current = preloadRequest;
    if (preloadRequest && preload && !current && failure) retry();
  }, [preloadRequest, preload, current, failure, retry]);
  useEffect(() => { if (current && active && preloadFailed.current && failure) { preloadFailed.current = false; setError(null); setCandidate(0); setAttempt(value => value + 1); } }, [current, active, failure]);
  const keepVideo = Boolean(uri) && (active || retained || preload && (!moving || preparedVideo.current));
  useLayoutEffect(() => { preparedVideo.current = keepVideo; }, [keepVideo]);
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
    onInfo({ id, work, data, error: failure, unavailable, photos: album?.images.length ?? 1, hasLive: Boolean(frame?.liveCandidates.length) && !liveFailed, musicUnavailable, livePhase });
  }, [id, work, data, failure, unavailable, album, frame, liveFailed, musicUnavailable, livePhase, onInfo]);
  useEffect(() => { if (current && (hasFrame || failure)) onReady(id); }, [current, hasFrame, failure, id, onReady]);
  const clipFailed = useCallback(() => setLiveFailed(true), []);
  const musicFailed = useCallback(() => setMusicUnavailable(true), []);
  return <View style={[StyleSheet.absoluteFill, styles.surface]}>
    {uri && keepVideo && <Video key={uri} id={id} uri={uri} current={current} active={active}
      width={width} height={height} sourceSize={size} allowZoom={allowZoom} position={lastTime} videoPlayback={videoPlayback} onTime={onTime} onFrame={showFrame} onBufferReady={onBufferReady} onEnd={onEnd} onPause={onPause} onFailure={() => { if (!currentRole.current) preloadFailed.current = true; setCandidate(n => n === candidate ? n + 1 : n); }} />}
    {album && <Gallery id={id} images={album.images} photo={photo} width={width} x={photoX} current={current} active={active} retained={retained}
      paused={paused} boosted={boosted} rate={rate} stopClip={stopClip} onReady={showFrame} onUnavailable={clipFailed} onPhase={setLivePhase} />}
    {album && current && needed && album.musicCandidates.length > 0 && <GalleryMusic key={id} candidates={album.musicCandidates} enabled={active && !paused} stopMusic={stopMusic} onUnavailable={musicFailed} />}
  </View>;
});
function Video({ id, uri, current, active, width, height, sourceSize, allowZoom, position, videoPlayback, onTime, onFrame, onBufferReady, onEnd, onPause, onFailure }: {
  id: string; uri: string; current: boolean; active: boolean;
  width: number; height: number; sourceSize?: MediaSize; allowZoom: boolean; position: RefObject<number>; videoPlayback: FeedPlayback;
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
  const fit = videoFit(width, height, size, allowZoom);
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
    if (!videoPlayback.owns(player)) return;
    if (isPlaying) stallProbe?.resume();
    else stallProbe?.interrupt(player.currentTime, player.bufferedPosition, player.status === 'loading');
  });
  useEventListener(player, 'playToEnd', () => {
    if (videoPlayback.end(player) && !onEnd()) onPause();
  });
  useEffect(() => { if (status === 'error') callbacks.current.onFailure(); }, [status]);
  useEffect(() => {
    if (!active || !presented || status !== 'loading') { setWaiting(false); return; }
    const timeout = setTimeout(() => setWaiting(true), 350);
    return () => clearTimeout(timeout);
  }, [active, status, presented]);

  return <>
    <VideoView player={player} nativeControls={false} contentFit={fit} surfaceType="textureView" allowsVideoFrameAnalysis={false} style={[StyleSheet.absoluteFill, styles.surface]}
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
function Gallery({ id, images, photo, width, x, current, active, retained, paused, boosted, rate, stopClip, onReady, onUnavailable, onPhase }: {
  id: string; images: Extract<MediaResult, { images: unknown }>['images']; photo: number; width: number; x: SharedValue<number>;
  current: boolean; active: boolean; retained: boolean; paused: boolean; boosted: boolean; rate: number; stopClip: RefObject<(() => void) | null>;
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
      {current && index === selected && (active || retained) && images[index].liveCandidates.length > 0 && <LiveClip key={`${id}:${index}`} candidates={images[index].liveCandidates}
        playing repeat paused={!active || paused} rate={boosted ? 2 : rate} stopVideo={stopClip} showDiagnostic={false}
        poster={<Picture candidates={images[index].candidates} />} onUnavailable={onUnavailable} onPhase={onPhase} />}
    </PhotoSlot>)}
  </View>;
}
const styles = StyleSheet.create({ surface: { backgroundColor: '#000', overflow: 'hidden' }, placeholder: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 45 }, posterTitle: { color: '#ffffff66', textAlign: 'center', marginTop: 15 }, wait: { position: 'absolute', top: '48%', alignSelf: 'center', zIndex: 1 } });
