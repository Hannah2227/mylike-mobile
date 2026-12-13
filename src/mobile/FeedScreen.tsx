import Ionicons from '@expo/vector-icons/Ionicons';
import { useIsFocused } from '@react-navigation/native';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, FlatList, Image, Modal, Pressable, StatusBar, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { GestureDetector, GestureHandlerRootView, usePanGesture } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CommentSheet } from '../CommentSheet';
import { mediaHeaders } from '../douyin';
import { useMobile } from './context';
import { LibraryScreen, type OpenQueue } from './LibraryScreen';
import { MediaSlot, type MediaControl, type MediaInfo } from './Media';
import { homeChannels, homeSessionKey, rates, swipeStep, warmupAllowed, type HomeChannel, type Scope, type Session } from './model';
import { SeekRail } from './SeekRail';

import { FolderSheet } from './FolderSheet';
import { feedChrome, mediaAreaHeight } from './layout';
import { Button, IconButton, ui } from './ui';
import { useSession } from './useSession';
import type { PagerGesture, PagerHandle } from './player-types';
import { FeedPager } from './FeedPager';
import { ActionSheet } from './ActionSheet';
import { ShareActions } from './WorkActions';
import { usePrefetch } from './usePrefetch';
import { createFeedPlayback } from './playback';
import { buildPlaybackWindow } from './window-paging';
import { useWifiConnected } from './network';

type Side = 'feed' | 'author';
const emptyInfo: MediaInfo = { id: '', work: null, data: null, error: '', photos: 1, hasLive: false, musicUnavailable: false, livePhase: 'none' };
const emptyQueue: string[] = [];
const noSkippedWorks: ReadonlySet<string> = new Set();
function QueueRow({ id, index, active, onPress }: { id: string; index: number; active: boolean; onPress: () => void }) {
  const { store } = useMobile(); const { work: readWork } = store;
  const [title, setTitle] = useState(id);
  useEffect(() => { let alive = true; void readWork(id).then(value => { if (alive && value) setTitle(value.title || id); }).catch(() => {}); return () => { alive = false; }; }, [id]);
  return <Pressable onPress={onPress} accessibilityState={{ selected: active }} style={[styles.queueItem, active && { backgroundColor: '#49313e' }]}><Text numberOfLines={1} style={ui.text}>{index + 1} · {title}</Text></Pressable>;
}
export function FeedScreen({ channel, visible = true, initial, scope: suppliedScope, sessionKey, title, bottomInset = 0, onChannel, onChoosePlaylist, onImport, onOpen, onBack, onOverlay, onTemporaryClear, onClearScreen }: {
  channel?: HomeChannel; visible?: boolean; initial?: Session; scope?: Scope; sessionKey?: string; title?: string; bottomInset?: number;
  onChannel?: (value: HomeChannel) => void; onChoosePlaylist?: () => void; onImport: () => void; onOpen: OpenQueue; onBack?: () => void; onOverlay?: (value: boolean) => void; onTemporaryClear?: (value: boolean) => void; onClearScreen?: (value: boolean) => void;
}) {
  const window = useWindowDimensions(); const insets = useSafeAreaInsets(); const focused = useIsFocused();
  const [viewport, setViewport] = useState({ width: 0, height: 0 }); const width = viewport.width || window.width; const height = viewport.height;
  const { preferences, setPreferences, revision, importing, marks, setMark } = useMobile();
  // 双指捏放带出来的临时清屏，只活在当前浏览过程里，不写进偏好设置。
  const [pinchClear, setPinchClear] = useState(false);
  const [clearZoomed, setClearZoomed] = useState(false);
  const [zoomReset, setZoomReset] = useState(0);
  const exitPinchClear = useCallback(() => { setPinchClear(false); setClearZoomed(false); setZoomReset(token => token + 1); }, []);
  const clearScreen = preferences.clear || pinchClear;
  const playbackHeight = mediaAreaHeight(height, insets.bottom, bottomInset, clearScreen);
  const chrome = feedChrome(playbackHeight, { ...insets, bottom: 0 });
  const captionLayout = { bottom: chrome.captionBottom, left: chrome.left, right: Math.max(70, insets.right + 62) };
  const toolbarLayout = { bottom: chrome.toolbarBottom, right: chrome.right, gap: chrome.gap };
  const source = channel && channel !== 'recommendation' ? channel : 'all';
  const scope = useMemo<Scope>(() => suppliedScope ?? { source }, [suppliedScope, source]);
  const channelLabel = homeChannels.find(([key]) => key === channel)?.[1];
  const playback = useSession(sessionKey ?? homeSessionKey(channel ?? 'recommendation'), scope, initial, title || channelLabel);
  const { session, version, loading, error, checkpoint, moveTo, refresh, watch, suspend, deferWrites } = playback;
  const choosePlaylist = channel && channel !== 'recommendation' ? onChoosePlaylist : undefined;
  const [moving, setMoving] = useState(false); const mounted = useRef(true);
  const movingRef = useRef(false); const deferredTime = useRef<{ id: string; seconds: number; duration: number } | null>(null);
  const motion = useCallback((value: boolean) => {
    if (!mounted.current) return;
    movingRef.current = value; deferWrites(value); setMoving(value);
    if (!value) { const pending = deferredTime.current; deferredTime.current = null; if (pending?.id === idRef.current) setTime(previous => ({ seconds: pending.seconds, duration: pending.duration > 0 ? pending.duration : previous.duration })); }
  }, [deferWrites]);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; deferWrites(false); }; }, [deferWrites]);
  const queueIds = session?.ids ?? emptyQueue;
  const id = queueIds[session?.index ?? 0] ?? ''; const idRef = useRef(id); idRef.current = id;
  const [unavailable, setUnavailable] = useState<{ version: number; ids: ReadonlySet<string> } | null>(null);
  const skipped = unavailable?.version === version ? unavailable.ids : noSkippedWorks;
  const swipeQueue = useMemo(() => buildPlaybackWindow(queueIds, skipped), [queueIds, skipped]);
  const pageIndex = swipeQueue.fromId?.get(id) ?? session?.index ?? 0;
  const playbackWindow = useRef(swipeQueue); playbackWindow.current = swipeQueue;
  const visualFrames = useRef<Record<string, boolean>>({});
  const [frameState, setFrameState] = useState<Record<string, boolean>>({});
  const [frameRequest, setFrameRequest] = useState<{ from: string; target: string; direction: -1 | 1; request: number; auto: boolean } | null>(null);
  const requestNumber = useRef(0);
  const pendingAuto = useRef<string | null>(null);
  const requestFrame = useCallback((from: string, target: string, direction: -1 | 1, auto: boolean) => {
    if (from !== idRef.current || visualFrames.current[target]) return;
    setFrameRequest({ from, target, direction, auto, request: ++requestNumber.current });
  }, []);
  const waitForGestureFrame = useCallback((from: string, target: string, direction: -1 | 1) => {
    if (pendingAuto.current === from) pendingAuto.current = null;
    requestFrame(from, target, direction, false);
  }, [requestFrame]);
  const reportFrame = useCallback((workId: string, shown: boolean) => {
    if (!mounted.current || Boolean(visualFrames.current[workId]) === shown) return;
    const next = { ...visualFrames.current };
    if (shown) next[workId] = true; else delete next[workId];
    visualFrames.current = next; setFrameState(next);
  }, []);
  const playbackStateId = useRef(id);
  const [side, setSide] = useState<Side>('feed'); const [prepared, setPrepared] = useState(false);
  const [info, setInfo] = useState<MediaInfo>(emptyInfo); const [paused, setPaused] = useState(false); const [edgeHeld, setEdgeHeld] = useState(false); const [seeking, setSeeking] = useState(false); const [pinching, setPinching] = useState(false);
  const [boostLocked, setBoostLocked] = useState(false); const [boostTarget, setBoostTarget] = useState(false);
  const boostActive = useRef(false);
  const toggleBoostLock = useCallback((workId: string) => {
    if (idRef.current !== workId || !boostActive.current || AppState.currentState !== 'active') return;
    setPaused(false); setBoostLocked(value => !value);
  }, []);
  const [previews, setPreviews] = useState<Record<string, MediaInfo>>({});
  const [photoPage, setPhotoPage] = useState<{ id: string; index: number } | null>(null); const [time, setTime] = useState({ seconds: 0, duration: 0 }); const [readyId, setReadyId] = useState('');
  const [bufferReadyId, setBufferReadyId] = useState('');
  const [comments, setComments] = useState(false); const [panel, setPanel] = useState<'options' | 'queue' | 'share' | null>(null); const [avatarFailed, setAvatarFailed] = useState(false);
  const [commentsClosing, setCommentsClosing] = useState(false); const [commentCloseRequest, setCommentCloseRequest] = useState(0);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [foreground, setForeground] = useState(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  const x = useSharedValue(0); const photoX = useSharedValue(0); const mediaHeight = useSharedValue(height); const heart = useSharedValue(0);
  const mediaTargetHeight = comments && !commentsClosing ? height * 0.3 : playbackHeight;
  const mediaLayoutKey = `${width}:${height}:${mediaTargetHeight}`;
  const [settledMediaKey, setSettledMediaKey] = useState('');
  const allowZoom = !comments && settledMediaKey === mediaLayoutKey;
  const pager = useRef<PagerHandle | null>(null); const control = useRef<MediaControl | null>(null);
  const videoPlayback = useMemo(createFeedPlayback, []);
  const commitPlayback = useCallback((page: number) => {
    const { ids, toQueue } = playbackWindow.current;
    const workId = ids[page];
    if (!workId || workId === idRef.current) return;
    videoPlayback.select(null);
    control.current?.silence?.();
    moveTo(toQueue?.[page] ?? page);
  }, [videoPlayback, moveTo]);
  const current = info.id === id ? info : previews[id] ?? emptyInfo;
  const requestedPhoto = photoPage?.id === id ? photoPage.index : session?.point?.kind === 'gallery' ? session.point.value : 0;
  const photo = current.data && 'images' in current.data ? Math.max(0, Math.min(current.photos - 1, requestedPhoto)) : requestedPhoto;
  const gallery = current.data ? 'images' in current.data : current.work?.kind !== 'video' && Boolean(current.work);
  const boostable = !gallery || current.hasLive;
  const boosted = playbackStateId.current === id && (edgeHeld || boostLocked) && boostable;
  const mediaPaused = playbackStateId.current === id && paused && !(edgeHeld && boostable);
  const chromeHidden = clearScreen || edgeHeld;
  const playing = focused && visible && foreground && height > 0 && side === 'feed' && !importing && !loading && panel === null && !groupId;
  const interactive = playing && !comments && !seeking;
  const videoRate = boosted ? 2 : preferences.rate;
  const wantsVideo = playing && !mediaPaused && !seeking;
  useLayoutEffect(() => {
    videoPlayback.select(id ? { id, playing: wantsVideo, rate: videoRate, loop: !preferences.auto } : null);
  }, [videoPlayback, id, wantsVideo, videoRate, preferences.auto, version]);
  useLayoutEffect(() => () => videoPlayback.select(null), [videoPlayback]);
  boostActive.current = interactive && !pinching;
  // 移动预热开关：开着就 Wi-Fi 和移动网络都预热；关着只认 Wi-Fi，移动网络按需加载。
  const wifi = useWifiConnected();
  const warm = warmupAllowed(preferences.warm, wifi);
  // 取链要比首帧早：当前页详情一到就开始预热相邻作品，别等画面出来才排队。
  const canPrefetch = warm && playing && Boolean(current.data) && !current.error;
  const nextId = swipeQueue.ids[pageIndex + 1]; const previousId = swipeQueue.ids[pageIndex - 1];
  const requestedFrame = frameRequest?.from === id ? frameRequest : null;
  const requestedTarget = requestedFrame?.direction === 1 ? nextId : requestedFrame ? previousId : undefined;
  const nativeWarmId = requestedTarget ?? nextId ?? previousId;
  const canWarmVideo = warm && playing && (Boolean(requestedTarget) || canPrefetch && (gallery || Boolean(current.error) || bufferReadyId === id));
  const waitingForNeighbor = playing && requestedTarget && !frameState[requestedTarget];
  const neighborError = requestedTarget && previews[requestedTarget]?.error;
  const attemptedSkip = requestedFrame !== null && skipped.has(requestedFrame.target);
  const noPlayableNeighbor = playing && attemptedSkip && !requestedTarget;
  usePrefetch(swipeQueue.ids, pageIndex, interactive && !pinching && canPrefetch);
  useEffect(() => { if (!playing) suspend(); }, [playing, suspend]);
  useEffect(() => { if (playing && gallery && readyId === id && current.data && !current.error) watch(id, { kind: 'gallery', value: photo }); }, [playing, gallery, readyId, id, current.data, current.error, photo, watch]);
  const dataRevision = useRef(revision);
  useEffect(() => {
    if (dataRevision.current === revision) return;
    dataRevision.current = revision;
    if (session && !session.ids.length && !choosePlaylist) void refresh();
  }, [revision, session, refresh, choosePlaylist]);
  useLayoutEffect(() => {
    playbackStateId.current = id;
    setPaused(false); setEdgeHeld(false); setBoostLocked(false); setBoostTarget(false); setPinching(false); setSeeking(false); setReadyId(''); setBufferReadyId(''); setAvatarFailed(false); setTime({ seconds: 0, duration: 0 });
    setPrepared(false);
  }, [id]);
  useLayoutEffect(() => setFrameRequest(null), [id, version]);
  useEffect(() => { const subscription = AppState.addEventListener('change', state => {
    setForeground(state === 'active');
    if (state !== 'active') { videoPlayback.select(null); setEdgeHeld(false); setBoostLocked(false); setBoostTarget(false); setPinching(false); exitPinchClear(); }
  }); return () => subscription.remove(); }, [videoPlayback, exitPinchClear]);
  useEffect(() => { if (!visible || !focused) { setComments(false); setPanel(null); setEdgeHeld(false); setBoostLocked(false); setBoostTarget(false); setPinching(false); exitPinchClear(); setGroupId(null); } }, [visible, focused, exitPinchClear]);
  useEffect(() => { onTemporaryClear?.(edgeHeld && visible && focused && foreground && side === 'feed'); return () => onTemporaryClear?.(false); }, [edgeHeld, visible, focused, foreground, side, onTemporaryClear]);
  useEffect(() => { onClearScreen?.(pinchClear && visible && focused && foreground && side === 'feed'); return () => onClearScreen?.(false); }, [pinchClear, visible, focused, foreground, side, onClearScreen]);
  useEffect(() => { onOverlay?.(side !== 'feed'); return () => onOverlay?.(false); }, [side, onOverlay]);
  const receiveInfo = useCallback((value: MediaInfo) => {
    setPreviews(previous => Object.fromEntries([...Object.entries(previous).filter(([key]) => key !== value.id).slice(-7), [value.id, value]]));
    if (value.id === idRef.current) { setInfo(value); return; }
    if (!value.unavailable) return;
    setUnavailable(previous => {
      const before = previous?.version === version ? previous.ids : noSkippedWorks;
      return before.has(value.id) ? previous : { version, ids: new Set([...before, value.id]) };
    });
  }, [version]);
  const receiveTime = useCallback((workId: string, seconds: number, duration: number, force: boolean) => {
    if (workId !== idRef.current) return;
    if (movingRef.current) deferredTime.current = { id: workId, seconds, duration };
    else setTime(previous => ({ seconds, duration: duration > 0 ? duration : previous.duration }));
    if (!force && seconds > 0) watch(workId, { kind: 'video', value: seconds });
    checkpoint(workId, { kind: 'video', value: seconds }, force);
  }, [checkpoint, watch]);
  const ready = useCallback((workId: string) => { if (idRef.current === workId) setReadyId(workId); }, []);
  const bufferReady = useCallback((workId: string) => { if (idRef.current === workId) setBufferReadyId(workId); }, []);
  const pause = useCallback(() => setPaused(true), []);
  const closeComments = useCallback(() => { setComments(false); setCommentsClosing(false); }, []);
  const beginCommentClose = useCallback(() => setCommentsClosing(true), []);
  function openComments() { exitPinchClear(); setCommentsClosing(false); setCommentCloseRequest(0); setComments(true); }
  function closeSide() { x.value = withTiming(0, { duration: 210 }); setSide('feed'); setPrepared(false); }
  function openSide(value: 'author') { exitPinchClear(); setPrepared(true); setSide(value); x.value = withTiming(-width, { duration: 210 }); }
  // 和抖音一致：首页第一次返回只提示，两秒内再按一次才真的退出。
  const [exitTip, setExitTip] = useState(false);
  const exitArmed = useRef(false); const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disarmExit = useCallback(() => {
    if (exitTimer.current) { clearTimeout(exitTimer.current); exitTimer.current = null; }
    exitArmed.current = false; setExitTip(false);
  }, []);
  useEffect(() => () => { if (exitTimer.current) clearTimeout(exitTimer.current); }, []);
  useEffect(() => {
    if (!visible || !focused) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      // 返回顺序：先退出放大，再退出清屏，最后才是原来的返回链。
      if (pinchClear) {
        if (clearZoomed) { setClearZoomed(false); setZoomReset(token => token + 1); }
        else exitPinchClear();
        return true;
      }
      if (side !== 'feed') { closeSide(); return true; }
      if (comments) { setCommentCloseRequest(value => value + 1); return true; }
      if (panel) { setPanel(null); return true; }
      if (exitArmed.current) { disarmExit(); BackHandler.exitApp(); return true; }
      exitArmed.current = true; setExitTip(true);
      if (exitTimer.current) clearTimeout(exitTimer.current);
      exitTimer.current = setTimeout(() => { exitTimer.current = null; exitArmed.current = false; setExitTip(false); }, 2000);
      return true;
    }); return () => subscription.remove();
  }, [side, visible, focused, comments, panel, disarmExit, pinchClear, clearZoomed, exitPinchClear]);
  const authorPan = usePanGesture({ enabled: side === 'author', activeOffsetX: [-10, 10], failOffsetY: [-14, 14],
    onUpdate: e => { 'worklet'; x.value = -width + Math.max(0, Math.min(width, e.translationX)); },
    onDeactivate: e => { 'worklet'; if (!e.canceled && swipeStep(e.translationX, e.velocityX, width) === -1) scheduleOnRN(closeSide); else x.value = withTiming(-width); },
  });
  const feedStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const authorStyle = useAnimatedStyle(() => ({ transform: [{ translateX: width + x.value }] }));
  const heightStyle = useAnimatedStyle(() => ({ height: mediaHeight.value }));
  const heartStyle = useAnimatedStyle(() => ({ opacity: heart.value, transform: [{ scale: 0.7 + heart.value * 0.6 }, { rotate: '-15deg' }] }));
  const previousViewport = useRef('');
  useLayoutEffect(() => {
    const viewportKey = `${width}:${height}`;
    if (previousViewport.current !== viewportKey) { mediaHeight.value = mediaTargetHeight; setSettledMediaKey(mediaLayoutKey); }
    else { setSettledMediaKey(''); mediaHeight.value = withTiming(mediaTargetHeight, { duration: 250 }, done => { if (done) scheduleOnRN(setSettledMediaKey, mediaLayoutKey); }); }
    previousViewport.current = viewportKey;
  }, [width, height, mediaTargetHeight, mediaLayoutKey, mediaHeight]);
  useEffect(() => () => cancelAnimation(mediaHeight), [mediaHeight]);
  // Resize the same route without retaining an offset measured on the old screen.
  useLayoutEffect(() => { cancelAnimation(x); x.value = side === 'author' ? -width : 0; }, [width]);
  const liked = marks[id]?.liked ?? current.work?.liked ?? false;
  const saved = marks[id]?.saved ?? current.work?.saved ?? false;
  const like = useCallback(() => { if (id && current.work) { if (!liked) setMark(id, 'liked', true); heart.value = 1; heart.value = withTiming(0, { duration: 750 }); } }, [id, current.work, liked, setMark, heart]);
  const changePhoto = useCallback((index: number) => { setPhotoPage({ id, index }); checkpoint(id, { kind: 'gallery', value: index }, true); }, [id, checkpoint]);
  const togglePause = useCallback(() => setPaused(value => !value), []);
  const holdOptions = useCallback(() => { exitPinchClear(); setPanel('options'); }, [exitPinchClear]);
  const next = useCallback(() => {
    if (!session || comments || panel || !playing || paused) return false;
    if (pinching || moving || pager.current?.isMoving?.()) { pendingAuto.current = id; return true; }
    if (nextId) {
      if (visualFrames.current[nextId]) return pager.current?.go(pageIndex + 1) ?? false;
      pendingAuto.current = id;
      requestFrame(id, nextId, 1, true);
      return true;
    }
    if (session.index === session.ids.length - 1 && channel === 'recommendation') { void refresh(); return true; }
    return false;
  }, [session, comments, panel, playing, paused, pinching, moving, nextId, pageIndex, id, requestFrame, channel, refresh]);
  useEffect(() => {
    if (paused || !preferences.auto) { pendingAuto.current = null; return; }
    if (pinching || moving || !playing || !pendingAuto.current) return;
    if (pendingAuto.current === id && nextId && requestedFrame?.auto && requestedFrame.direction === 1 && !frameState[nextId]) return;
    const pending = pendingAuto.current; pendingAuto.current = null;
    if (pending === id && preferences.auto && !next()) setPaused(true);
  }, [pinching, moving, playing, paused, id, preferences.auto, next, nextId, requestedFrame, frameState]);
  useEffect(() => {
    if (!interactive || pinching || moving || !attemptedSkip || !requestedFrame || requestedFrame.auto || !requestedTarget || !frameState[requestedTarget]) return;
    pager.current?.go(pageIndex + requestedFrame.direction);
  }, [interactive, pinching, moving, attemptedSkip, requestedFrame, requestedTarget, frameState, pageIndex]);
  function retry() { setPaused(false); setReadyId(''); setBufferReadyId(''); control.current?.retry(); }
  function selectChannel(value: HomeChannel) {
    if (value !== channel) onChannel?.(value);
    else if (value === 'recommendation') void refresh();
  }
  const swipeChannel = useCallback((step: -1 | 1) => {
    const next = homeChannels[homeChannels.findIndex(([key]) => key === channel) + step];
    if (next) onChannel?.(next[0]);
  }, [channel, onChannel]);
  const emptyPan = usePanGesture({ enabled: Boolean(onChannel) && visible && focused && foreground && side === 'feed', activeOffsetX: [-8, 8], failOffsetY: [-11, 11], maxPointers: 1,
    onDeactivate: event => {
      'worklet';
      if (!event.canceled) {
        const step = swipeStep(event.translationX, event.velocityX, width);
        if (step) scheduleOnRN(swipeChannel, step);
      }
    },
  });
  const author = current.data?.author || current.work?.author || '未知作者';
  const authorGroup = current.work?.author || author;
  const countLabel = (value: number | undefined, fallback: string) => value === undefined ? fallback : value >= 10000 ? `${(value / 10000).toFixed(1)}万` : String(value);
  function openAuthorWork(value: Session, selectedScope: Scope, label: string) { onOpen(value, selectedScope, label); }
  const renderChrome = (workId: string, active: boolean, native?: PagerGesture) => !active ? <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    {!chromeHidden && previews[workId]?.work && <><View style={[styles.caption, captionLayout]}><Text style={styles.author}>@{previews[workId].work?.author}</Text><Text pointerEvents="none" numberOfLines={3} style={styles.description}>{previews[workId].work?.title}</Text></View>
      <View style={[styles.toolbar, toolbarLayout]}><View style={styles.avatar}><Text style={ui.text}>{previews[workId].work?.author.slice(0, 1)}</Text></View>
        <View style={styles.tool}><View style={ui.icon}><Ionicons name="heart" size={34} color={(marks[workId]?.liked ?? previews[workId].work?.liked) ? '#fc2f56' : '#fff'} /></View><Text style={styles.toolLabel}>{countLabel(previews[workId].data?.statistics?.likes, '喜欢')}</Text></View>
        <View style={styles.tool}><View style={ui.icon}><Ionicons name="chatbubble-ellipses" size={33} color="#fff" /></View><Text style={styles.toolLabel}>{countLabel(previews[workId].data?.statistics?.comments, '评论')}</Text></View>
        <View style={styles.tool}><View style={ui.icon}><Ionicons name="star" size={34} color={(marks[workId]?.saved ?? previews[workId].work?.saved) ? '#ffc345' : '#fff'} /></View><Text style={styles.toolLabel}>{countLabel(previews[workId].data?.statistics?.favorites, '收藏')}</Text></View>
        <View style={styles.tool}><View style={ui.icon}><Ionicons name="arrow-redo" size={33} color="#fff" /></View><Text style={styles.toolLabel}>{countLabel(previews[workId].data?.statistics?.shares, '分享')}</Text></View>
      </View></>}
  </View> : <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
    {!comments && !chromeHidden && <>
      <View style={[styles.caption, captionLayout]} pointerEvents="box-none"><Pressable onPress={() => openSide('author')}><Text style={styles.author}>@{author}</Text></Pressable>
        <Text pointerEvents="none" numberOfLines={3} style={styles.description}>{current.work?.title || current.data?.title || '抖音作品'}</Text>
        {gallery && <Text pointerEvents="none" style={styles.note}>{current.livePhase === 'loading' ? '正在准备实况片段…' : current.hasLive ? '实况图集' : current.work?.kind === 'live-gallery' ? '当前页无可用实况片段' : '图集'}{current.musicUnavailable ? ' · 配乐暂不可用' : ''}</Text>}
      </View>
      <View style={[styles.toolbar, toolbarLayout]}>
        <Pressable accessibilityLabel="打开作者页" onPress={() => openSide('author')} style={styles.avatar}>{current.data?.authorAvatar && !avatarFailed ? <Image source={{ uri: current.data.authorAvatar, headers: mediaHeaders }} style={{ width: 42, height: 42, borderRadius: 21 }} onError={() => setAvatarFailed(true)} /> : <Text style={ui.text}>{author.slice(0, 1)}</Text>}</Pressable>
        <View style={styles.tool}><IconButton name="heart" label="切换本机喜欢" size={34} color={liked ? '#fc2f56' : '#fff'} onPress={() => { if (current.work) setMark(id, 'liked', !liked); }} /><Text style={styles.toolLabel}>{countLabel(current.data?.statistics?.likes, '喜欢')}</Text></View>
        <View style={styles.tool}><IconButton name="chatbubble-ellipses" label="打开游客评论预览" size={33} onPress={openComments} /><Text style={styles.toolLabel}>{countLabel(current.data?.statistics?.comments, '评论')}</Text></View>
        <View style={styles.tool}><IconButton name="star" label="切换本机收藏，长按管理收藏夹" size={34} color={saved ? '#ffc345' : '#fff'} onPress={() => { if (current.work) setMark(id, 'saved', !saved); }} onLongPress={() => { if (current.work) setGroupId(id); }} /><Text style={styles.toolLabel}>{countLabel(current.data?.statistics?.favorites, '收藏')}</Text></View>
        <View style={styles.tool}><IconButton name="arrow-redo" label="分享公开作品链接" size={33} onPress={() => setPanel('share')} /><Text style={styles.toolLabel}>{countLabel(current.data?.statistics?.shares, '分享')}</Text></View>
      </View>
      {gallery && current.photos > 1 && <Text style={[styles.photo, { top: chrome.top + 70, right: Math.max(20, insets.right) }]}>{photo + 1} / {current.photos}</Text>}
      {gallery && current.photos > 1 && <View pointerEvents="none" style={[styles.segments, { bottom: chrome.bottom + 7 }]}>{Array.from({ length: Math.min(current.photos, 20) }, (_, index) => <View key={index} style={[styles.segment, index <= photo && styles.segmentActive]} />)}</View>}
    </>}
    {paused && !edgeHeld && !comments && <View pointerEvents="none" style={styles.pause}><Ionicons name="play" size={68} color="#ffffffbb" /></View>}
    {edgeHeld && boostable && <View pointerEvents="none" style={[styles.boostDrop, boostTarget && styles.boostDropArmed]}><Ionicons name={boostLocked ? 'lock-open-outline' : 'lock-closed-outline'} size={24} color="#fff" /><Text style={ui.text}>{boostTarget ? boostLocked ? '松手恢复正常' : '松手锁定 2×' : boostLocked ? '下滑恢复正常' : '下滑锁定 2×'}</Text></View>}
    {boostLocked && boostable && !edgeHeld && !comments && !chromeHidden && <Pressable accessibilityRole="button" accessibilityLabel="解除二倍速锁定" onPress={() => setBoostLocked(false)} style={[styles.boostBadge, { top: chrome.top + 52 }]}><Ionicons name="lock-closed" size={11} color="#ffffffc9" /><Text style={styles.boostLabel}>2× 已锁定</Text></Pressable>}
    {current.error && !edgeHeld && <View style={styles.failure}><Text style={ui.text}>{current.error}</Text><Button title="重试取链" onPress={retry} /></View>}
    {!gallery && <SeekRail native={native} enabled={playing && !comments && !pinching && !edgeHeld} seconds={time.seconds} duration={time.duration} paused={paused} clear={chromeHidden} bottom={chrome.bottom}
      onBegin={() => { setSeeking(true); setEdgeHeld(false); }} onCancel={() => setSeeking(false)}
      onCommit={seconds => { control.current?.seek?.(seconds); setPaused(false); setSeeking(false); }} />}
  </View>;
  return <View style={styles.root} onLayout={event => { const { width, height } = event.nativeEvent.layout; setViewport(previous => previous.width === width && previous.height === height ? previous : { width, height }); }}>
    {focused && visible && <StatusBar barStyle="light-content" hidden={chromeHidden} />}
    <Animated.View style={[StyleSheet.absoluteFill, styles.feed, feedStyle]}>
      {session?.ids.length ? playbackHeight > 0 ? <FeedPager key={version} ref={pager} ids={swipeQueue.ids} index={pageIndex} width={width} height={playbackHeight}
        enabled={interactive} gallery={gallery} boostable={boostable} photo={photo} photos={current.photos} photoX={photoX} x={x}
        onCommit={commitPlayback} onWaitForFrame={waitForGestureFrame} onPhoto={changePhoto} onSide={setSide} onPrepare={setPrepared} onChannelSwipe={onChannel ? swipeChannel : undefined} onMotion={motion}
        onTap={togglePause} onLike={like} onHold={holdOptions} onBoost={setEdgeHeld} onBoostTarget={setBoostTarget} onBoostLock={toggleBoostLock} onPinch={setPinching}
        clearActive={clearScreen} onClearEnter={() => { setClearZoomed(false); setPinchClear(true); }} onClearExit={exitPinchClear} zoomResetToken={zoomReset} onZoom={setClearZoomed} zoomPan={clearZoomed}
        renderMedia={(workId, active) => <Animated.View style={[styles.media, heightStyle]}><MediaSlot id={workId} current={active} retained={active && focused && visible} active={active && playing}
          preload={workId === nativeWarmId && canWarmVideo} preloadRequest={workId === requestedTarget ? requestedFrame?.request ?? 0 : 0}
          paused={mediaPaused} boosted={boosted} rate={preferences.rate} point={active ? session.point : null}
          photo={active ? photo : 0} photoX={photoX} width={width} height={mediaTargetHeight} allowZoom={allowZoom} revision={revision} control={control} videoPlayback={videoPlayback} onInfo={receiveInfo} onTime={receiveTime} onReady={ready} onVisual={reportFrame} onBufferReady={bufferReady} onEnd={next} onPause={pause} /></Animated.View>}
        renderChrome={renderChrome} /> : <View style={styles.empty}><ActivityIndicator color="#fff" /></View> : <GestureDetector gesture={emptyPan}><View collapsable={false} style={styles.empty}>
          {loading ? <ActivityIndicator color="#fff" /> : <>
            <Ionicons name={channel === 'all' ? 'grid-outline' : channel === 'favorites' ? 'star-outline' : 'heart-outline'} size={65} color="#fc2f56" />
            {choosePlaylist ? <>
              <Text style={[ui.title, { fontSize: 23 }]}>「{channelLabel}」还没有播放列表</Text>
              <Text style={ui.muted}>到「我」选一条作品，或点「随机播放」</Text>
              <Button title="去「我」" selected onPress={choosePlaylist} />
            </> : <>
              <Text style={[ui.title, { fontSize: 23 }]}>把喜欢，再喜欢一遍。</Text><Text style={ui.muted}>当前频道暂无作品</Text>
              <Button title="导入清单" selected onPress={onImport} /><Button title="刷新当前频道" onPress={() => void refresh()} />
            </>}
            {preferences.clear && <Button title="退出清屏" onPress={() => setPreferences({ clear: false })} />}
          </>}
        </View></GestureDetector>}
      {noPlayableNeighbor && <View pointerEvents="none" style={[styles.neighborWait, { bottom: chrome.bottom + 12 }]}>
        <Text style={styles.neighborWaitText}>这个方向没有可播放的作品</Text>
      </View>}
      {!comments && !chromeHidden && <View pointerEvents="box-none" style={[styles.header, { top: chrome.top, left: Math.max(5, insets.left), right: Math.max(5, insets.right) }]}>
        {onBack ? <IconButton name="chevron-back" size={22} color="#ffffffb3" label="返回内容库" onPress={onBack} /> : <View style={ui.icon} />}
        {onChannel ? <View style={styles.channels}>{homeChannels.map(([key, label]) => <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: key === channel }} style={styles.channelTab} onPress={() => selectChannel(key)}><Text style={[styles.channel, key === channel && styles.channelActive]}>{label}</Text>{key === channel && <View style={styles.channelUnderline} />}</Pressable>)}</View> : <Text style={ui.text}>{title || '回看'}</Text>}
        <View style={ui.icon} />
      </View>}
      {error && !chromeHidden && <Pressable style={[styles.error, { top: chrome.top + 65 }]} onPress={() => void refresh()}><Text style={ui.error}>{error} · 点按重试</Text></Pressable>}
      {!chromeHidden && <Animated.View pointerEvents="none" style={[styles.heart, heartStyle]}><Ionicons name="heart" size={110} color="#fc2f56" /></Animated.View>}
    </Animated.View>
    {exitTip && <View pointerEvents="none" style={[styles.exitTip, { bottom: Math.max(insets.bottom, bottomInset) + 96 }]}><Text style={styles.exitTipText}>再按一次退出</Text></View>}
    <GestureDetector gesture={authorPan}><Animated.View pointerEvents={side === 'author' ? 'auto' : 'none'} style={[StyleSheet.absoluteFill, ui.screen, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }, authorStyle]}>
      <View style={styles.authorHeader}><IconButton name="chevron-back" label="返回播放" onPress={closeSide} /><Text style={ui.text}>作者</Text><View style={ui.icon} /></View>
      <LibraryScreen key={`${authorGroup}:${current.data?.authorSecUid ?? ''}`} author={authorGroup} authorSecUid={current.data?.authorSecUid} visible={focused && visible && (side === 'author' || prepared)} onOpen={openAuthorWork} />
    </Animated.View></GestureDetector>
    <Modal transparent visible={comments} animationType="none" onRequestClose={() => setCommentCloseRequest(value => value + 1)}>
      <GestureHandlerRootView style={{ flex: 1 }}><Pressable accessibilityLabel="关闭评论" style={StyleSheet.absoluteFill} onPress={() => setCommentCloseRequest(value => value + 1)} />
        {comments && id && <CommentSheet key={id} workId={id} height={height * 0.7} closeRequest={commentCloseRequest} onClosing={beginCommentClose} onClose={closeComments} />}
      </GestureHandlerRootView>
    </Modal>
    <ActionSheet visible={panel !== null} title={panel === 'queue' ? '播放队列' : panel === 'share' ? '分享作品' : '播放选项'} onClose={() => setPanel(null)}>
          {panel === 'queue' ? <><View style={styles.panelHeading}><Text style={ui.title}>播放队列 · {session?.ids.length ?? 0}</Text><Button title="返回" onPress={() => setPanel('options')} /></View>
            <FlatList data={session?.ids ?? []} initialNumToRender={12} keyExtractor={item => item} style={{ maxHeight: height * 0.5 }}
              renderItem={({ item, index }) => <QueueRow id={item} index={index} active={index === session?.index} onPress={() => {
                if (skipped.has(item)) {
                  const ids = new Set(skipped); ids.delete(item); setUnavailable({ version, ids });
                }
                setPanel(null); moveTo(index);
              }} />} />
          </> : panel === 'share' ? <ShareActions key={id} id={id} title={current.work?.title || current.data?.title || '抖音作品'} gallery={gallery} onShared={() => setPanel(null)} /> : <><View style={styles.options}>
            <Button title={preferences.auto ? '自动连播：开' : '自动连播：关'} selected={preferences.auto} onPress={() => setPreferences({ auto: !preferences.auto })} />
            <Button title={preferences.clear ? '退出清屏' : '清屏'} selected={preferences.clear} onPress={() => setPreferences({ clear: !preferences.clear })} />
            <Button title="播放队列" onPress={() => setPanel('queue')} />
          </View><Text style={ui.muted}>播放速度</Text><View style={styles.options}>{rates.map(rate => <Button key={rate} title={`${rate}×`} selected={preferences.rate === rate} onPress={() => { setBoostLocked(false); setPreferences({ rate }); }} />)}</View>
            <Text style={ui.muted}>喜欢和收藏仅修改本机。评论目前只提供游客有限预览。</Text>
          </>}
    </ActionSheet>
    {groupId && <FolderSheet workId={groupId} onClose={() => setGroupId(null)} />}
  </View>;
}
const styles = StyleSheet.create({
  neighborWait: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 15, backgroundColor: '#17171acc' },
  neighborWaitText: { color: '#fff', fontSize: 12 },
  exitTip: { position: 'absolute', alignSelf: 'center', paddingHorizontal: 18, paddingVertical: 10, borderRadius: 20, backgroundColor: '#00000099' },
  exitTipText: { color: '#ffffffe6', fontSize: 13 },
  root: { flex: 1, backgroundColor: '#151723', overflow: 'hidden' }, feed: { backgroundColor: '#000' }, media: { position: 'absolute', left: 0, right: 0, top: 0 },
  empty: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 20, padding: 30 },
  header: { position: 'absolute', top: 0, left: 5, right: 5, height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', zIndex: 5 },
  channels: { flexDirection: 'row', alignItems: 'center', gap: 22 }, channelTab: { height: 44, justifyContent: 'center', paddingBottom: 5 },
  channel: { color: '#ffffff70', fontSize: 14.5, lineHeight: 20, fontWeight: '500', textShadowColor: '#0003', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2 }, channelActive: { color: '#ffffffd9', fontSize: 15, fontWeight: '600' },
  channelUnderline: { position: 'absolute', bottom: 5, alignSelf: 'center', width: 18, height: 2, borderRadius: 2, backgroundColor: '#ffffffbf' },
  caption: { position: 'absolute', left: 12, right: 78, zIndex: 2 },
  author: { color: '#fff', fontSize: 17, lineHeight: 23, fontWeight: '600', marginBottom: 8, textShadowColor: '#0005', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2 },
  description: { color: '#ffffffe6', fontSize: 15.5, lineHeight: 22, textShadowColor: '#0005', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2 }, note: { color: '#ddd', fontSize: 10, marginTop: 5 },
  toolbar: { position: 'absolute', right: 7, alignItems: 'center', zIndex: 2 }, avatar: { width: 46, height: 46, borderRadius: 23, borderWidth: 1.5, borderColor: '#fff', alignItems: 'center', justifyContent: 'center', backgroundColor: '#52626a', marginBottom: 6 },
  tool: { alignItems: 'center' }, toolLabel: { color: '#ffffffe6', fontSize: 12, lineHeight: 17, fontWeight: '400', textShadowColor: '#0005', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2 },
  pause: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' },
  boostDrop: { position: 'absolute', bottom: 8, left: '22%', right: '22%', minHeight: 68, borderRadius: 18, backgroundColor: '#ffffff1a', alignItems: 'center', justifyContent: 'center', gap: 5 }, boostDropArmed: { backgroundColor: '#ffffff40', borderWidth: 1, borderColor: '#ffffff80' },
  boostBadge: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 12, paddingVertical: 5, paddingHorizontal: 9, backgroundColor: '#0005', zIndex: 4 }, boostLabel: { color: '#ffffffc9', fontSize: 12 }, photo: { position: 'absolute', top: 70, right: 20, color: '#fff' },
  segments: { position: 'absolute', bottom: 7, left: 12, right: 12, flexDirection: 'row', gap: 4 }, segment: { height: 3, borderRadius: 2, backgroundColor: '#ffffff44', flex: 1 }, segmentActive: { backgroundColor: '#ffffffbb' },
  failure: { position: 'absolute', top: '37%', left: 35, right: 35, alignItems: 'center', gap: 18 }, error: { position: 'absolute', top: 65, alignSelf: 'center', backgroundColor: '#222d', zIndex: 8 }, heart: { position: 'absolute', top: '40%', alignSelf: 'center', zIndex: 6 },
  authorHeader: { height: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, panelHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, queueItem: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 12, marginBottom: 3, borderRadius: 5 },
});

