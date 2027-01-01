import Ionicons from '@expo/vector-icons/Ionicons';
import { useIsFocused } from '@react-navigation/native';
import type { VideoPlayer } from 'expo-video';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentRef } from 'react';
import { ActivityIndicator, AppState, BackHandler, FlatList, Image, Modal, PixelRatio, Pressable, ScrollView, StatusBar, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { GestureDetector, GestureHandlerRootView, usePanGesture } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, runOnJS, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CommentSheet } from '../CommentSheet';
import { mediaHeaders } from '../douyin';
import { useMobile } from './context';
import { LibraryScreen, type OpenQueue } from './LibraryScreen';
import { MediaSlot, type MediaControl, type MediaInfo } from './Media';
import { homeChannels, homeSessionKey, rates, swipeStep, type HomeChannel, type Scope, type Session } from './model';
import { SeekRail } from './SeekRail';

import { FolderSheet } from './FolderSheet';
import { feedChrome, isLandscapeSize, mediaAreaHeight } from './layout';
import { LandscapePlayer } from './LandscapePlayer';
import { findLandscape, loadPlaybackMedia } from './media-cache';
import { Button, IconButton, ui } from './ui';
import { useSession } from './useSession';
import type { PagerGesture, PagerHandle } from './player-types';
import { FeedPager } from './FeedPager';
import { ActionSheet } from './ActionSheet';
import { ShareActions } from './WorkActions';
import { usePrefetch } from './usePrefetch';
import { createFeedPlayback } from './playback';
import { buildPlaybackWindow, galleryStep, pendingPage } from './window-paging';

type Side = 'feed' | 'author';
type AlbumFrame = { candidates: string[]; size?: { width: number; height: number }; liveCandidates: string[]; duration?: number };
const emptyInfo: MediaInfo = { id: '', work: null, data: null, error: '', photos: 1, hasLive: false, musicUnavailable: false, livePhase: 'none', landscape: false };
const emptyQueue: string[] = [];
const noAlbum: AlbumFrame[] = [];
const noSkippedWorks: ReadonlySet<string> = new Set();
function QueueRow({ id, index, active, onPress }: { id: string; index: number; active: boolean; onPress: () => void }) {
  const { store } = useMobile(); const { work: readWork } = store;
  const [title, setTitle] = useState(id);
  useEffect(() => { let alive = true; void readWork(id).then(value => { if (alive && value) setTitle(value.title || id); }).catch(() => {}); return () => { alive = false; }; }, [id]);
  return <Pressable onPress={onPress} accessibilityState={{ selected: active }} style={[styles.queueItem, active && { backgroundColor: '#49313e' }]}><Text numberOfLines={1} style={ui.text}>{index + 1} · {title}</Text></Pressable>;
}
export function FeedScreen({ channel, visible = true, initial, scope: suppliedScope, sessionKey, title, bottomInset = 0, onChannel, onSearch, onChoosePlaylist, onImport, onOpen, onBack, onOverlay, onTemporaryClear, onClearScreen, onFullscreen }: {
  channel?: HomeChannel; visible?: boolean; initial?: Session; scope?: Scope; sessionKey?: string; title?: string; bottomInset?: number;
  onSearch?: () => void; onChannel?: (value: HomeChannel) => void; onChoosePlaylist?: () => void; onImport: () => void; onOpen: OpenQueue; onBack?: () => void; onOverlay?: (value: boolean) => void; onTemporaryClear?: (value: boolean) => void; onClearScreen?: (value: boolean) => void; onFullscreen?: (value: boolean) => void;
}) {
  const window = useWindowDimensions(); const insets = useSafeAreaInsets(); const focused = useIsFocused();
  const [viewport, setViewport] = useState({ width: 0, height: 0 }); const width = viewport.width || window.width; const height = viewport.height;
  const { preferences, setPreferences, revision, importing, marks, setMark, store } = useMobile();
  // 双指捏放带出来的临时清屏，只活在当前浏览过程里，不写进偏好设置。
  const [pinchClear, setPinchClear] = useState(false);
  const [clearZoomed, setClearZoomed] = useState(false);
  const [zoomReset, setZoomReset] = useState(0);
  const exitPinchClear = useCallback(() => { setPinchClear(false); setClearZoomed(false); setZoomReset(token => token + 1); }, []);
  const clearScreen = preferences.clear || pinchClear;
  const playbackHeight = mediaAreaHeight(height, insets.bottom, bottomInset, clearScreen);
  const chrome = feedChrome(playbackHeight, { ...insets, bottom: 0 });
  const toolbarLayout = { bottom: chrome.toolbarBottom, right: chrome.right, gap: chrome.gap };
  const source = channel && channel !== 'recommendation' ? channel : 'all';
  const scope = useMemo<Scope>(() => suppliedScope ?? { source }, [suppliedScope, source]);
  const channelLabel = homeChannels.find(([key]) => key === channel)?.[1];
  const playback = useSession(sessionKey ?? homeSessionKey(channel ?? 'recommendation'), scope, initial, title || channelLabel);
  const { session, version, loading, error, checkpoint, moveTo, refresh, watch, suspend, deferWrites } = playback;
  const choosePlaylist = channel && channel !== 'recommendation' ? onChoosePlaylist : undefined;
  const [moving, setMoving] = useState(false); const mounted = useRef(true);
  const movingRef = useRef(false); const deferredTime = useRef<{ id: string; seconds: number; duration: number } | null>(null);
  const videoPlayback = useMemo(() => createFeedPlayback(__DEV__ ? value => console.info('[MyLike handoff]', value) : undefined), []);
  const motion = useCallback((value: boolean) => {
    if (!mounted.current) return;
    if (!value) videoPlayback.cancelPreview();
    movingRef.current = value; deferWrites(value); setMoving(value);
    if (!value) { const pending = deferredTime.current; deferredTime.current = null; if (pending?.id === idRef.current) setTime(previous => ({ seconds: pending.seconds, duration: pending.duration > 0 ? pending.duration : previous.duration })); }
  }, [deferWrites, videoPlayback]);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; deferWrites(false); }; }, [deferWrites]);
  const queueIds = session?.ids ?? emptyQueue;
  const id = queueIds[session?.index ?? 0] ?? ''; const idRef = useRef(id); idRef.current = id;
  const [unavailable, setUnavailable] = useState<{ version: number; ids: ReadonlySet<string> } | null>(null);
  const skipped = unavailable?.version === version ? unavailable.ids : noSkippedWorks;
  const queueIndex = session?.index ?? 0;
  const swipeQueue = useMemo(() => buildPlaybackWindow(queueIds, skipped, queueIndex), [queueIds, skipped, queueIndex]);
  const pageIndex = swipeQueue.index;
  const playbackWindow = useRef(swipeQueue); playbackWindow.current = swipeQueue;
  const frames = useSharedValue<Record<string, boolean>>({});
  const visualFrames = useRef<Record<string, boolean>>({});
  const [frameState, setFrameState] = useState<Record<string, boolean>>({});
  const [frameRequest, setFrameRequest] = useState<{ from: string; target: string; direction: -1 | 1; request: number; auto: boolean } | null>(null);
  const requestNumber = useRef(0);
  const pendingAuto = useRef<string | null>(null);
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (pendingTimer.current) clearTimeout(pendingTimer.current); }, []);
  const requestFrame = useCallback((from: string, target: string, direction: -1 | 1, auto: boolean) => {
    if (from !== idRef.current) return;
    setFrameRequest({ from, target, direction, auto, request: ++requestNumber.current });
  }, []);
  const cancelWait = useCallback(() => {
    const ended = pendingAuto.current;
    pendingAuto.current = null;
    if (pendingTimer.current) clearTimeout(pendingTimer.current);
    setFrameRequest(null);
    if (ended === idRef.current && ended) videoPlayback.replay(ended);
  }, [videoPlayback]);
  const waitForGestureFrame = useCallback((from: string, target: string, direction: -1 | 1) => {
    if (pendingAuto.current === from) pendingAuto.current = null;
    requestFrame(from, target, direction, false);
  }, [requestFrame]);
  const reportFrame = useCallback((workId: string, shown: boolean) => {
    if (!mounted.current || Boolean(visualFrames.current[workId]) === shown) return;
    const next = { ...visualFrames.current };
    if (shown) next[workId] = true; else delete next[workId];
    visualFrames.current = next; frames.value = next; setFrameState(next);
  }, [frames]);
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
  // 手动左右切过图的这条作品：停止自动切下一张，离开再回来（id 变化时清掉）才恢复。
  const photoHeld = useRef('');
  // 文案展开、图集浏览页
  const [descMode, setDescMode] = useState<'none' | 'up' | 'down'>('none'); const [viewer, setViewer] = useState(false);
  const viewerList = useRef<FlatList<AlbumFrame> | null>(null);
  const [bufferReadyId, setBufferReadyId] = useState('');
  const [comments, setComments] = useState(false); const [panel, setPanel] = useState<'options' | 'queue' | 'share' | null>(null); const [avatarFailed, setAvatarFailed] = useState(false);
  const [commentsClosing, setCommentsClosing] = useState(false); const [commentCloseRequest, setCommentCloseRequest] = useState(0);
  const [groupId, setGroupId] = useState<string | null>(null);
  // 横屏观看页：盖在 feed 之上，画面用当前页的同一个播放器。播完只跳横屏视频，中间的竖屏直接跳过。
  const [landscapeRequest, setLandscapeRequest] = useState<1 | -1 | null>(null);
  const [landscapeOpen, setLandscapeOpen] = useState(false); const [landscapePlayer, setLandscapePlayer] = useState<VideoPlayer | null>(null);
  const [landscapePoster, setLandscapePoster] = useState<string | undefined>(undefined); const [landscapeSwitching, setLandscapeSwitching] = useState(false);
  const landscapeCursor = useRef(new Map<number, number>());
  const [surfaceToken, setSurfaceToken] = useState(0);
  const landscapeOpenRef = useRef(false); landscapeOpenRef.current = landscapeOpen;
  const landscapeSwitchingRef = useRef(false); landscapeSwitchingRef.current = landscapeSwitching;
  const landscapeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openLandscape = useCallback((player: VideoPlayer) => { setLandscapePoster(undefined); setLandscapeSwitching(false); setLandscapePlayer(player); setLandscapeOpen(true); }, []);
  // 图集没有播放器：把这一层打开就行，画面由图片列表接管。
  const openLandscapeGallery = useCallback(() => { setLandscapePoster(undefined); setLandscapeSwitching(false); setLandscapePlayer(null); setLandscapeOpen(true); }, []);
  const followLandscapePlayer = useCallback((player: VideoPlayer | null) => { if (landscapeOpenRef.current) { setLandscapePlayer(player); setLandscapeSwitching(false); } }, []);
  const closeLandscape = useCallback(() => {
    if (landscapeTimer.current) { clearTimeout(landscapeTimer.current); landscapeTimer.current = null; }
    setLandscapeRequest(null); setLandscapeOpen(false); setLandscapePlayer(null); setLandscapePoster(undefined); setLandscapeSwitching(false);
    // 横屏页把播放器的画面输出抢走了：回到 feed 时让原页面重新挂一次画面，不然是黑的。
    setSurfaceToken(token => token + 1);
  }, []);
  useEffect(() => () => { if (landscapeTimer.current) clearTimeout(landscapeTimer.current); }, []);
  // 横屏页里换片子（播完自动、或上下滑手动）：只换横屏作品，中间的竖屏跳过。
  // 先把横屏页的画面摘掉、换成目标封面再跳，旧播放器被回收时不会还挂在画面上，也不黑屏。
  const switchLandscape = useCallback((target: { index: number; cover?: string }) => {
    if (!landscapeOpenRef.current || landscapeSwitchingRef.current || landscapeTimer.current) return false;
    setLandscapePoster(target.cover); setLandscapeSwitching(true);
    landscapeTimer.current = setTimeout(() => { landscapeTimer.current = null; moveTo(target.index); }, 60);
    return true;
  }, [moveTo]);
  const [foreground, setForeground] = useState(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  const jumpLandscape = useCallback((direction: 1 | -1) => {
    if (!landscapeOpenRef.current || landscapeSwitchingRef.current || landscapeTimer.current) return;
    setLandscapeRequest(direction);
  }, []);
  useEffect(() => { landscapeCursor.current.clear(); }, [id, version, landscapeOpen]);
  useEffect(() => {
    if (!landscapeRequest) return;
    if (!landscapeOpen || !visible || !focused || !foreground || importing) { setLandscapeRequest(null); return; }
    const abort = new AbortController();
    const step = landscapeRequest;
    const start = landscapeCursor.current.get(step) ?? queueIndex + step;
    void findLandscape(queueIds, start, step, skipped, abort.signal,
      workId => loadPlaybackMedia(workId, abort.signal, store)).then(({ target, resume }) => {
      if (abort.signal.aborted) return;
      setLandscapeRequest(null);
      if (target) switchLandscape(target);
      else if (resume >= 0 && resume < queueIds.length) landscapeCursor.current.set(step, resume);
      else landscapeCursor.current.delete(step);
    });
    return () => abort.abort();
  }, [landscapeOpen, queueIds, queueIndex, skipped, store, landscapeRequest, switchLandscape, visible, focused, foreground, importing]);
  const x = useSharedValue(0); const photoX = useSharedValue(0); const mediaHeight = useSharedValue(height); const heart = useSharedValue(0);
  // 长文案展开：画面往上让出一块，文案铺在下面（不盖在画面上，像抖音详情页那样）。
  const descHeight = descMode === 'down' ? Math.round(Math.min(playbackHeight * 0.46, 520)) : 0;
  const mediaTargetHeight = comments && !commentsClosing ? height * 0.3 : Math.max(120, playbackHeight - descHeight);
  const mediaLayoutKey = `${width}:${height}:${mediaTargetHeight}`;
  const [settledMediaKey, setSettledMediaKey] = useState('');
  const allowZoom = !comments && settledMediaKey === mediaLayoutKey;
  const pager = useRef<PagerHandle | null>(null); const control = useRef<MediaControl | null>(null);
  const commitPlayback = useCallback((page: number) => {
    const { ids, toQueue } = playbackWindow.current;
    const workId = ids[page];
    if (!workId || workId === idRef.current) return;
    control.current?.silence?.();
    videoPlayback.select({ id: workId, playing: true, rate: preferences.rate, loop: !preferences.auto });
    moveTo(toQueue?.[page] ?? page);
  }, [videoPlayback, moveTo, preferences.rate, preferences.auto]);
  const current = info.id === id ? info : previews[id] ?? emptyInfo;
  const requestedPhoto = photoPage?.id === id ? photoPage.index : session?.point?.kind === 'gallery' ? session.point.value : 0;
  const photo = current.data && 'images' in current.data ? Math.max(0, Math.min(current.photos - 1, requestedPhoto)) : requestedPhoto;
  const gallery = current.data ? 'images' in current.data : current.work?.kind !== 'video' && Boolean(current.work);
  // 只有带条子的图集才给条子腾位置：文案底边往上抬一小截（条子 + 起手空隙），
  // 没有条子的视频不抬，文案照样贴着底边。起手区就是这个高度，从文案底边一直到页面底边。
  const hasStrip = gallery && current.photos > 1;
  const captionLayout = { bottom: chrome.captionBottom + (hasStrip ? 22 : 0), left: chrome.left, right: Math.max(70, insets.right + 62) };
  // 「全屏观看」跟着画幅走：横屏视频放进竖屏是 contain 居中，上下留黑边。
  // 这里用「距页顶」定位——媒体区从页顶 0 开始，画面下沿就是 gap + shown，
  // 再往下 15dp。不用 bottom：那要把整页高度反推一遍，页高一动就会算偏，按钮就压回画面里。
  const fullscreenTop = useMemo(() => {
    const size = current.data && 'candidates' in current.data ? current.data.size : current.data && 'images' in current.data ? current.data.images[photo]?.size : undefined;
    if (!size || !(size.width > 0) || !(size.height > 0) || !(width > 0) || !(mediaTargetHeight > 0)) return Math.round(mediaTargetHeight * 0.62);
    const shown = size.height * Math.min(width / size.width, mediaTargetHeight / size.height);
    const gapBelow = Math.max(0, (mediaTargetHeight - shown) / 2);
    return Math.round(gapBelow + shown + 15);
  }, [current.data, photo, mediaTargetHeight, width]);
  const boostable = !gallery || current.hasLive;
  const boosted = playbackStateId.current === id && (edgeHeld || boostLocked) && boostable;
  const mediaPaused = playbackStateId.current === id && paused && !(edgeHeld && boostable);
  // 清屏状态下换到下一条作品：先把整套控件亮两三秒，再退回去。不亮的话切过来一片干净，像没反应。
  const clearNow = useRef(clearScreen); clearNow.current = clearScreen;
  const [graceClear, setGraceClear] = useState('');
  useEffect(() => {
    if (!clearNow.current) return;
    setGraceClear(id);
    const timer = setTimeout(() => setGraceClear(''), 2600);
    return () => clearTimeout(timer);
  }, [id]);
  const chromeHidden = (clearScreen && graceClear !== id) || edgeHeld;
  // 长按打开的「播放选项」面板不算暂停：抖音里长按菜单弹出时画面照常播。
  const playing = focused && visible && foreground && height > 0 && side === 'feed' && !importing && !loading && (panel === null || panel === 'options') && !groupId;
  const interactive = playing && !comments && !seeking;
  const videoRate = boosted ? 2 : preferences.rate;
  const wantsVideo = playing && !mediaPaused && !seeking;
  useLayoutEffect(() => {
    videoPlayback.select(id ? { id, playing: wantsVideo, rate: videoRate, loop: !preferences.auto || clearZoomed } : null);
  }, [videoPlayback, id, wantsVideo, videoRate, preferences.auto, clearZoomed, version]);
  useLayoutEffect(() => () => videoPlayback.select(null), [videoPlayback]);
  boostActive.current = interactive && !pinching;
  // 取链要比首帧早：当前页详情一到就开始预热相邻作品，别等画面出来才排队。
  const canPrefetch = !landscapeOpen && playing && Boolean(current.data) && !current.error;
  const nextId = swipeQueue.ids[pageIndex + 1]; const previousId = swipeQueue.ids[pageIndex - 1];
  const requestedFrame = frameRequest?.from === id ? frameRequest : null;
  const requestedTarget = requestedFrame?.direction === 1 ? nextId : requestedFrame ? previousId : undefined;
  const lastVisible = useRef(id);
  const previousVideo = useRef('');
  useLayoutEffect(() => {
    if (lastVisible.current !== id) { previousVideo.current = lastVisible.current; lastVisible.current = id; }
  }, [id]);
  const retainPrevious = !landscapeOpen && (lastVisible.current === previousId || previousVideo.current === previousId);
  const nativeWarmId = requestedTarget ?? nextId ?? previousId;
  const canWarmVideo = !landscapeOpen && playing && (Boolean(requestedTarget) || Boolean(current.error) ||
    (readyId === id && (gallery || bufferReadyId === id || Boolean(frameState[id]))));
  const attemptedSkip = requestedFrame !== null && skipped.has(requestedFrame.target);
  const waitingForNeighbor = playing && requestedTarget && !frameState[requestedTarget];
  const neighborError = requestedTarget && previews[requestedTarget]?.error;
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
    photoHeld.current = '';
    setDescMode('none'); setViewer(false);
  }, [id]);
  useLayoutEffect(() => {
    pendingAuto.current = null;
    if (pendingTimer.current) clearTimeout(pendingTimer.current);
    setFrameRequest(null);
  }, [id, version]);
  useEffect(() => {
    if (requestedFrame && (!interactive || landscapeOpen || pinching || panel || viewer ||
        (requestedFrame.auto && (paused || !preferences.auto || descMode !== 'none' || photoHeld.current === id)))) cancelWait();
  }, [requestedFrame, interactive, landscapeOpen, pinching, panel, viewer, paused, preferences.auto, descMode, id, photo, cancelWait]);
  useEffect(() => { const subscription = AppState.addEventListener('change', state => {
    setForeground(state === 'active');
    if (state !== 'active') { videoPlayback.select(null); setEdgeHeld(false); setBoostLocked(false); setBoostTarget(false); setPinching(false); exitPinchClear(); }
  }); return () => subscription.remove(); }, [videoPlayback, exitPinchClear]);
  useEffect(() => { if (!visible || !focused) { setComments(false); setPanel(null); setEdgeHeld(false); setBoostLocked(false); setBoostTarget(false); setPinching(false); exitPinchClear(); setGroupId(null); } }, [visible, focused, exitPinchClear]);
  useEffect(() => { onTemporaryClear?.(edgeHeld && visible && focused && foreground && side === 'feed'); return () => onTemporaryClear?.(false); }, [edgeHeld, visible, focused, foreground, side, onTemporaryClear]);
  useEffect(() => { onClearScreen?.(pinchClear && visible && focused && foreground && side === 'feed'); return () => onClearScreen?.(false); }, [pinchClear, visible, focused, foreground, side, onClearScreen]);
  useEffect(() => { onOverlay?.(side !== 'feed'); return () => onOverlay?.(false); }, [side, onOverlay]);
  // 横屏页开着时，底部导航要让开：它是盖在 feed 之上的一层，盖不到外面那条栏。
  useEffect(() => { onFullscreen?.(landscapeOpen && visible && focused); return () => onFullscreen?.(false); }, [landscapeOpen, visible, focused, onFullscreen]);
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
      // 从长按菜单开出来的清屏也一样：先退回非清屏，绝不能一步退到退出。
      if (preferences.clear) { setPreferences({ clear: false }); return true; }
      if (side !== 'feed') { closeSide(); return true; }
      // 文案展开着的时候，返回键先把它收回去，而不是退出去。
      if (descMode !== 'none') { setDescMode('none'); return true; }
      if (comments) { setCommentCloseRequest(value => value + 1); return true; }
      if (panel) { setPanel(null); return true; }
      // 详情页（从作者主页、历史页等进来的）只回上一层，不做退出确认。
      if (onBack) { disarmExit(); onBack(); return true; }
      // 和抖音一致：首页第一次返回只提示，两秒内再按一次才真的退出。
      if (exitArmed.current) { disarmExit(); BackHandler.exitApp(); return true; }
      exitArmed.current = true; setExitTip(true);
      if (exitTimer.current) clearTimeout(exitTimer.current);
      exitTimer.current = setTimeout(() => { exitTimer.current = null; exitArmed.current = false; setExitTip(false); }, 2000);
      return true;
    }); return () => subscription.remove();
  }, [side, visible, focused, comments, panel, disarmExit, pinchClear, clearZoomed, exitPinchClear, onBack, descMode, preferences.clear, setPreferences]);
  const authorPan = usePanGesture({ enabled: side === 'author', activeOffsetX: [-10, 10], failOffsetY: [-14, 14],
    onUpdate: e => { 'worklet'; x.value = -width + Math.max(0, Math.min(width, e.translationX)); },
    onDeactivate: e => { 'worklet'; if (!e.canceled && swipeStep(e.translationX, e.velocityX, width) === -1) scheduleOnRN(closeSide); else x.value = withTiming(-width); },
  });
  const feedStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const authorStyle = useAnimatedStyle(() => ({ transform: [{ translateX: width + x.value }] }));
  const heightStyle = useAnimatedStyle(() => ({ height: mediaHeight.value }));
  // 往下展开时画面不再定死：文案滚多少，画面就顺势往上收多少，最多收完整个画面高度。
  const descShift = useSharedValue(0);
  const mediaShiftStyle = useAnimatedStyle(() => ({ transform: [{ translateY: -descShift.value }] }));
  const descScroll = useAnimatedScrollHandler({
    onScroll: event => {
      'worklet';
      const y = event.contentOffset.y;
      descShift.value = Math.max(0, Math.min(mediaTargetHeight, y));
      if (y < -50) runOnJS(setDescMode)('none');
    },
  });
  useEffect(() => { if (descMode !== 'down') descShift.value = 0; }, [descMode, descShift]);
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
  const swipePhoto = useCallback((index: number) => { photoHeld.current = id; changePhoto(index); }, [id, changePhoto]);
  const togglePause = useCallback(() => setPaused(value => !value), []);
  const holdOptions = useCallback(() => { exitPinchClear(); setPanel('options'); }, [exitPinchClear]);
  const next = useCallback(() => {
    if (!session || comments || panel || !playing || paused) return false;
    if (landscapeOpenRef.current) {
      // 横屏页里播完：只跳横屏视频，中间的竖屏直接跳过；后面没有横屏的就原地重播。
      if (!landscapeRequest) jumpLandscape(1);
      return false;
    }
    // 放大（清屏里第二次张开停住）时只在这个作品里循环；单纯清屏照常往下翻。
    if (clearZoomed || (requestedFrame && !requestedFrame.auto)) return false;
    // 手势没落定（半滑、回弹、双指）时先不翻：让片子在原地重播，等下一次播完再翻。
    if (pinching || moving || pager.current?.isMoving?.()) return false;
    if (nextId) {
      if (visualFrames.current[nextId]) return pager.current?.go(pageIndex + 1) ?? false;
      pendingAuto.current = id;
      requestFrame(id, nextId, 1, true);
      // 邻页首帧一直不来也不能把画面钉在片尾。
      if (pendingTimer.current) clearTimeout(pendingTimer.current);
      pendingTimer.current = setTimeout(() => {
        pendingTimer.current = null;
        if (pendingAuto.current !== id) return;
        cancelWait();
      }, 2000);
      return true;
    }
    if (session.index === session.ids.length - 1 && channel === 'recommendation') { void refresh(); return true; }
    return false;
  }, [session, comments, panel, playing, paused, clearZoomed, pinching, moving, nextId, pageIndex, id, requestFrame, channel, refresh, jumpLandscape, landscapeRequest, requestedFrame, cancelWait]);
  useEffect(() => {
    if (paused || !preferences.auto) { pendingAuto.current = null; return; }
    if (pinching || moving || !playing || !pendingAuto.current) return;
    if (pendingAuto.current === id && nextId && requestedFrame?.auto && requestedFrame.direction === 1 && !frameState[nextId]) return;
    const pending = pendingAuto.current; pendingAuto.current = null;
    if (pendingTimer.current) { clearTimeout(pendingTimer.current); pendingTimer.current = null; }
    // 翻不出去就别停在片尾：原地重播，等下一次播完再试。
    if (pending === id && preferences.auto && !next()) videoPlayback.replay(id);
  }, [pinching, moving, playing, paused, id, preferences.auto, next, nextId, requestedFrame, frameState, videoPlayback]);
  // 单图、实况和文章同样有停留时间。展开阅读或手动操作期间不自动切走。
  const galleryFrame = current.data && 'images' in current.data ? current.data.images[photo] : undefined;
  const galleryDuration = galleryFrame?.duration && galleryFrame.duration > 0 ? Math.min(10_000, Math.max(1_200, galleryFrame.duration)) : 3000;
  const galleryAction = galleryStep(photo, current.photos, preferences.auto, Boolean(nextId));
  useEffect(() => {
    if (!gallery || !galleryFrame || readyId !== id || !interactive || paused || moving || pinching ||
        panel || viewer || clearZoomed || descMode !== 'none' || requestedFrame || landscapeRequest ||
        galleryAction === null || photoHeld.current === id) return;
    const timer = setTimeout(() => {
      if (idRef.current !== id || photoHeld.current === id) return;
      if (galleryAction !== 'next') return changePhoto(galleryAction);
      if (landscapeOpenRef.current) { jumpLandscape(1); return; }
      if (nextId) requestFrame(id, nextId, 1, true);
    }, galleryDuration);
    return () => clearTimeout(timer);
  }, [gallery, galleryFrame, readyId, id, interactive, paused, moving, pinching, panel, viewer, clearZoomed,
    descMode, requestedFrame, landscapeRequest, galleryAction, changePhoto, nextId, jumpLandscape, requestFrame, galleryDuration]);
  useEffect(() => {
    if (!requestedFrame || !interactive || pinching || moving || panel || viewer || landscapeOpen) return;
    if (requestedFrame.auto && (!gallery || paused || !preferences.auto || descMode !== 'none' || photoHeld.current === id)) return;
    const page = pendingPage(requestedFrame, swipeQueue.ids, pageIndex, frameState);
    if (page !== null) pager.current?.go(page);
  }, [requestedFrame, interactive, pinching, moving, panel, viewer, landscapeOpen, gallery, paused, preferences.auto,
    swipeQueue.ids, frameState, pageIndex, descMode, id]);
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
  // 名字右边跟真抖音一样落发布日期：同一年只写「11月21日」，往年补上年份。
  const publishedAt = current.data?.publishedAt;
  const publishLabel = publishedAt ? (() => { const date = new Date(publishedAt * 1000); const month = date.getMonth() + 1; const day = date.getDate(); return ` · ${date.getFullYear() === new Date().getFullYear() ? '' : `${date.getFullYear()}年`}${month}月${day}日`; })() : '';
  // 详情里的标题最全（文章类作品还带标题 + 正文），列表里那份可能只有 hashtag，所以优先用详情。
  const description = current.data?.title || current.work?.title || '抖音作品';
  // 原文是逐段分行的，段落之间要留空行；接口给的是一行一个换行符，这里还原成段落排布。
  const captionText = useMemo(() => description.replace(/\r\n?/g, '\n').split('\n').map(line => line.trim()).filter(Boolean).join('\n\n'), [description]);
  const albumImages: AlbumFrame[] = current.data && 'images' in current.data ? current.data.images : noAlbum;
  // 图集也要能横屏：按当前这张的宽高判定，竖图不给入口、翻到横图再给；
  // 进了横屏之后翻到竖图也不退出，接受两边留黑边。
  const galleryLandscape = gallery && Boolean(albumImages[photo]?.size && isLandscapeSize(albumImages[photo].size));
  // 底部条子：横拖＝临时拉出缩略图界面并一路跟手（手指压着哪张，大图就换到哪张），松手收回 feed；
  // 轻点条子上某一段＝直接在 feed 里跳到那一张，不进浏览页。
  const viewerThumbSize = useMemo(() => Math.max(26, Math.min(44, Math.floor((width - 40 - (Math.max(1, albumImages.length) - 1) * 6) / Math.max(1, albumImages.length)))), [albumImages.length, width]);
  const stripRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const stripBox = useRef({ content: 0, view: 0, offset: 0, limit: 0, ready: false });
  const photoRef = useRef(photo); photoRef.current = photo;
  const stripPitch = viewerThumbSize + 6;
  const syncStripLimit = () => {
    const box = stripBox.current;
    box.limit = Math.max(0, box.content - box.view);
    if (box.ready || box.view <= 0 || box.content <= 0) return;
    box.ready = true;
    // 刚拉出来时把当前那张摆在顺手的位置：尽量居中，条子不够长就贴边。
    const next = Math.max(0, Math.min(box.limit, 16 + photoRef.current * stripPitch + viewerThumbSize / 2 - box.view / 2));
    box.offset = next; stripRef.current?.scrollTo({ x: next, animated: false });
  };
  const beginAlbumScrub = useCallback(() => {
    if (albumImages.length < 2) return;
    photoHeld.current = id; stripBox.current.ready = false; setViewer(true);
  }, [albumImages.length, id]);
  const moveAlbumScrub = useCallback((x: number) => {
    const box = stripBox.current; const count = albumImages.length;
    if (count < 2) return;
    const index = Math.max(0, Math.min(count - 1, Math.floor((x + box.offset - 16) / stripPitch)));
    // 条子本身不跟手滑：只有选中的那张快贴到屏幕边了，才把它往里带一点。
    const left = 16 + index * stripPitch - box.offset; const right = left + viewerThumbSize;
    let next = box.offset;
    if (left < 6) next = box.offset - (6 - left); else if (right > box.view - 6) next = box.offset + (right - (box.view - 6));
    next = Math.max(0, Math.min(box.limit, next));
    if (next !== box.offset) { box.offset = next; stripRef.current?.scrollTo({ x: next, animated: false }); }
    if (index === photoRef.current) return;
    photoRef.current = index;
    swipePhoto(index);
    viewerList.current?.scrollToOffset({ offset: index * width, animated: false });
  }, [albumImages.length, stripPitch, swipePhoto, viewerThumbSize, width]);
  const endAlbumScrub = useCallback(() => { setViewer(false); }, []);
  const tapAlbumAt = useCallback((x: number) => {
    const count = Math.min(current.photos, 20);
    if (count < 2) return;
    const segment = (width - 24 - 4 * (count - 1)) / count;
    const index = Math.max(0, Math.min(count - 1, Math.floor((x - 12) / (segment + 4))));
    photoHeld.current = id; changePhoto(index);
  }, [current.photos, width, id, changePhoto]);
// 「展开」并到原文案最后一行的行尾，不另占一排：按文案真实宽度量一遍分行，第三行截短后接“… 展开”。
  const measured = useRef('');
  const [capBoxWidth, setCapBoxWidth] = useState(0);
  // 量出来的分行只对「这条作品 + 这段文案」有效：换了作品、或者详情回来把文案换了，之前量的一律作废重量。
  // 以前是全局一份：上一条是短文案时，这一条长文案永远等不到重新量，就直接铺满不折叠了。
  const [capState, setCapState] = useState<{ key: string; lines: string[]; trim: number }>({ key: '', lines: [], trim: 6 });
  const capKey = `${id}\u0000${captionText}`;
  const capLines = capState.key === capKey ? capState.lines : [];
  const capTrim = capState.key === capKey ? capState.trim : 6;
  const capTextWidth = Math.min(capBoxWidth || Math.max(120, width - captionLayout.left - captionLayout.right), Math.max(160, width - 40));
  const capJoin = capLines.join('\n');
  // 两档按高度分：文案完整显示不超过画面下半部分（短文案）→ 往上顺势展开；
  // 再长就放不下了（长文案）→ 画面往上让位，文案铺在下面并可滚动。
  // 往上那档必须真的放得下：从文案底边到顶部频道栏之间才是可用空间，放不下就不能往上铺，
  // 否则文字会一路爬到顶部频道栏上面、盖住画面（之前长文案展开成那样就是这么来的）。
  const upRoom = Math.min(Math.round(playbackHeight * 0.45), Math.max(120, playbackHeight - captionLayout.bottom - (insets.top + 72)));
  // 段落之间有空行，实际高度差不多是「行数 × 2 − 1」行，按这个估。
  const capSpan = Math.max(1, capLines.length * 2 - 1);
  // 折叠是默认态：只有量出来确实三行以内才直接铺全文，其余（短的也包括）一律先收起，点「展开」才看得到全文。
  // 还没量出来之前不猜「往上」：只有极短的才直接铺，稍长的一律先按长文案那档收起，量完再定。
  const capTier = capLines.length === 0 ? (description.length <= 24 ? 0 : 2) : capLines.length <= 3 ? 0 : capSpan * 24 <= upRoom ? 1 : 2;
  const longDesc = capTier > 0;
  const capHead = capLines.length > 3 ? capLines.slice(0, 2).join('\n') : '';
  const capTail = capLines.length > 3 ? `${capLines[2].slice(0, Math.max(0, capLines[2].length - capTrim)).replace(/[\s，。、；：!?！？]+$/, '')}…` : '';
  const collapsedCaption = capLines.length > 3 ? `${capHead}\n${capTail} 展开` : `${captionText.replace(/\s+/g, ' ').slice(0, 60).replace(/[\s，。、；：!?！？]+$/, '')}… 展开`;
  const measureCaption = useCallback((lines: string[]) => {
    const joined = lines.join('\n'); const stamp = `${capKey}\u0000${joined}`;
    if (measured.current === stamp) return;
    measured.current = stamp; setCapState({ key: capKey, lines, trim: 6 });
  }, [capKey]);
  // 折叠态再量一遍：只要「 展开」被挤到第四行，就把末行继续削短几个字，直到它留在第三行里。
  const fitCaption = useCallback((lines: string[]) => {
    if (capLines.length > 3 && lines.length > 3 && capTrim < 44) setCapState({ key: capKey, lines: capLines, trim: capTrim + 4 });
  }, [capKey, capLines, capTrim]);
  // 往下展开的那档没有「收起」：点文案不收起，只有点画面、返回键或往下拉才退回折叠态。
  // 点画面：文案展开着就先收回去，没展开才当成暂停/播放。
  const handleTap = useCallback(() => {
    if (requestedFrame) { cancelWait(); return; }
    if (descMode !== 'none') { setDescMode('none'); return; }
    setPaused(value => !value);
  }, [descMode, requestedFrame, cancelWait]);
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
      {descMode === 'down' ? <Animated.ScrollView style={StyleSheet.absoluteFill} contentContainerStyle={{ paddingBottom: Math.max(28, chrome.bottom + 34) }} showsVerticalScrollIndicator={false} scrollEventThrottle={16} onScroll={descScroll}>
        <Pressable accessibilityLabel="收起文案" onPress={() => setDescMode('none')} style={{ height: mediaTargetHeight + 10 }} />
        <Text style={[styles.descPanelText, styles.descPanelPad]}>{captionText}{publishLabel ? <Text style={styles.publish}>{`\n\n${publishLabel.replace(/^ · /, '')}`}</Text> : null}</Text>
      </Animated.ScrollView> : <View style={[styles.caption, captionLayout]} onLayout={event => { const boxWidth = Math.round(event.nativeEvent.layout.width); if (boxWidth > 0 && boxWidth !== capBoxWidth) setCapBoxWidth(boxWidth); }} pointerEvents="box-none"><Pressable onPress={() => openSide('author')}><Text style={styles.author}>@{author}<Text style={styles.publish}>{publishLabel}</Text></Text></Pressable>
        {descMode === 'up' ? <Text pointerEvents="none" style={styles.description}>{captionText}<Text accessibilityLabel="收起文案" onPress={() => setDescMode('none')} style={styles.moreInline}> 收起</Text></Text>
          : capTier > 0 ? <Pressable accessibilityLabel="展开文案" onPress={() => setDescMode(capTier === 2 ? 'down' : 'up')}>
          <Text style={styles.description} numberOfLines={3}>{collapsedCaption}</Text>
        </Pressable> : <Text pointerEvents="none" style={styles.description}>{captionText}</Text>}
        <View pointerEvents="none" style={styles.captionMeasure}>
        {capTier > 0 && capJoin !== captionText && <Text style={[styles.description, { width: capTextWidth }]} onTextLayout={event => measureCaption(event.nativeEvent.lines.map(line => line.text.replace(/[\r\n]+/g, "")).filter(text => text.length > 0))}>{captionText}</Text>}
        {capTier > 0 && capLines.length > 3 && <Text style={[styles.description, { width: capTextWidth }]} onTextLayout={event => fitCaption(event.nativeEvent.lines.map(line => line.text.replace(/[\r\n]+/g, "")))}>{collapsedCaption}</Text>}
        </View>

      </View>}
      {descMode !== 'down' && <View style={[styles.toolbar, toolbarLayout]}>
        <Pressable accessibilityLabel="打开作者页" onPress={() => openSide('author')} style={styles.avatar}>{current.data?.authorAvatar && !avatarFailed ? <Image source={{ uri: current.data.authorAvatar, headers: mediaHeaders }} style={{ width: 42, height: 42, borderRadius: 21 }} onError={() => setAvatarFailed(true)} /> : <Text style={ui.text}>{author.slice(0, 1)}</Text>}</Pressable>
        <View style={styles.tool}><IconButton name="heart" label="切换本机喜欢" size={34} color={liked ? '#fc2f56' : '#fff'} onPress={() => { if (current.work) setMark(id, 'liked', !liked); }} /><Text style={styles.toolLabel}>{countLabel(current.data?.statistics?.likes, '喜欢')}</Text></View>
        <View style={styles.tool}><IconButton name="chatbubble-ellipses" label="打开游客评论预览" size={33} onPress={openComments} /><Text style={styles.toolLabel}>{countLabel(current.data?.statistics?.comments, '评论')}</Text></View>
        <View style={styles.tool}><IconButton name="star" label="切换本机收藏，长按管理收藏夹" size={34} color={saved ? '#ffc345' : '#fff'} onPress={() => { if (current.work) setMark(id, 'saved', !saved); }} onLongPress={() => { if (current.work) setGroupId(id); }} /><Text style={styles.toolLabel}>{countLabel(current.data?.statistics?.favorites, '收藏')}</Text></View>
        <View style={styles.tool}><IconButton name="arrow-redo" label="分享公开作品链接" size={33} onPress={() => setPanel('share')} /><Text style={styles.toolLabel}>{countLabel(current.data?.statistics?.shares, '分享')}</Text></View>
      </View>}
      {descMode !== 'down' && gallery && current.photos > 1 && <View pointerEvents="none" style={[styles.albumBar, { bottom: chrome.bottom }]}>{Array.from({ length: Math.min(current.photos, 20) }, (_, index) => <View key={index} style={[styles.segment, index <= photo && styles.segmentActive]} />)}</View>}
    </>}
    {paused && !edgeHeld && !comments && <View pointerEvents="none" style={styles.pause}><Ionicons name="play" size={68} color="#ffffffbb" /></View>}
    {edgeHeld && boostable && <View pointerEvents="none" style={[styles.boostDrop, boostTarget && styles.boostDropArmed]}><Ionicons name={boostLocked ? 'lock-open-outline' : 'lock-closed-outline'} size={24} color="#fff" /><Text style={ui.text}>{boostTarget ? boostLocked ? '松手恢复正常' : '松手锁定 2×' : boostLocked ? '下滑恢复正常' : '下滑锁定 2×'}</Text></View>}
    {boostLocked && boostable && !edgeHeld && !comments && !chromeHidden && <Pressable accessibilityRole="button" accessibilityLabel="解除二倍速锁定" onPress={() => setBoostLocked(false)} style={[styles.boostBadge, { top: chrome.top + 52 }]}><Ionicons name="lock-closed" size={11} color="#ffffffc9" /><Text style={styles.boostLabel}>2× 已锁定</Text></Pressable>}
    {current.error && !edgeHeld && <View style={styles.failure}><Text style={ui.text}>{current.error}</Text><Button title="重试取链" onPress={retry} /></View>}
    {!gallery && <SeekRail native={native} enabled={playing && !comments && !pinching && !edgeHeld} seconds={time.seconds} duration={time.duration} paused={paused} clear={chromeHidden} bottom={chrome.bottom}
      onBegin={() => { setSeeking(true); setEdgeHeld(false); }} onCancel={() => setSeeking(false)}
      onCommit={seconds => { control.current?.seek?.(seconds); setPaused(false); setSeeking(false); }} />}
    {/* 横屏作品才给「全屏观看」：视频按真实画面尺寸判、图集按当前这张判，宽大于高才出（方形、竖屏都不出）。 */}
    {(gallery ? galleryLandscape : current.landscape) && !chromeHidden && !comments && !landscapeOpen && <View pointerEvents="box-none" style={[styles.fullscreenRow, { top: fullscreenTop }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="全屏观看" onPress={() => { if (gallery) openLandscapeGallery(); else control.current?.fullscreen?.(); }} style={styles.fullscreenButton}>
        <View style={styles.fullscreenGlyph}><View style={styles.fullscreenDash} /></View>
        <Text style={styles.fullscreenText}>全屏观看</Text>
      </Pressable>
    </View>}
  </View>;
  return <View style={styles.root} onLayout={event => { const { width, height } = event.nativeEvent.layout; setViewport(previous => previous.width === width && previous.height === height ? previous : { width, height }); }}>
    {viewer && albumImages.length > 1 && <Modal visible transparent statusBarTranslucent animationType="fade" onRequestClose={() => setViewer(false)}>
      <View style={styles.viewerRoot}>
        <StatusBar hidden />
        <FlatList ref={viewerList} data={albumImages} horizontal pagingEnabled scrollEnabled={false} showsHorizontalScrollIndicator={false}
          keyExtractor={(item, index) => `${index}:${item.candidates[0] ?? ''}`}
          initialScrollIndex={photo} getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
          // 拖动时大图要立刻换到手指压着的那张：整本图集一次全挂载，扫到哪张都不用等渲染。
          initialNumToRender={albumImages.length} maxToRenderPerBatch={albumImages.length} windowSize={albumImages.length + 1} removeClippedSubviews={false}
          onScrollToIndexFailed={() => {}} style={StyleSheet.absoluteFill}
          renderItem={({ item }) => <View style={{ width, height: '100%', alignItems: 'center', justifyContent: 'center' }}>{item.candidates[0] ? <Image source={{ uri: item.candidates[0], headers: mediaHeaders }} resizeMode="contain" style={{ width, height: '100%' }} /> : <Text style={ui.text}>这张图暂不可用</Text>}</View>} />
        <View pointerEvents="none" style={[styles.viewerBottom, { paddingBottom: Math.max(40, insets.bottom + 18) }]}>
          <ScrollView ref={stripRef} horizontal scrollEnabled={false} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.viewerStrip}
            onLayout={event => { stripBox.current.view = event.nativeEvent.layout.width; syncStripLimit(); }}
            onContentSizeChange={contentWidth => { stripBox.current.content = contentWidth; syncStripLimit(); }}>
              {albumImages.map((item, index) => <View key={index} style={[styles.viewerThumb, { width: viewerThumbSize, height: viewerThumbSize }, index === photo && styles.viewerThumbActive]}>
                {item.candidates[0] ? <Image source={{ uri: item.candidates[0], headers: mediaHeaders }} style={styles.viewerThumbImage} /> : <View style={[styles.viewerThumbImage, { backgroundColor: '#333' }]} />}
              </View>)}
            </ScrollView>
          <Text style={styles.viewerCount}>{photo + 1} / {albumImages.length}</Text>
        </View>
      </View>
    </Modal>}
    {focused && visible && <StatusBar barStyle="light-content" hidden={chromeHidden} />}
    <Animated.View style={[StyleSheet.absoluteFill, styles.feed, feedStyle]}>
      {session?.ids.length ? playbackHeight > 0 ? <FeedPager key={version} ref={pager} ids={swipeQueue.ids} index={pageIndex} width={width} height={playbackHeight}
        enabled={interactive} gallery={gallery} boostable={boostable} photo={photo} photos={current.photos} photoX={photoX} x={x} frames={frames}
        onCommit={commitPlayback} onSettle={videoPlayback.preview} onWaitForFrame={waitForGestureFrame} onPhoto={swipePhoto} onSide={setSide} onPrepare={setPrepared} onChannelSwipe={onChannel ? swipeChannel : undefined} onMotion={motion}
        onAlbumScrubStart={beginAlbumScrub} onAlbumScrubMove={moveAlbumScrub} onAlbumScrubEnd={endAlbumScrub} onAlbumTapAt={tapAlbumAt} scrubZoneHeight={captionLayout.bottom} verticalPaging={descMode !== 'down'}
        onTap={handleTap} onLike={like} onHold={holdOptions} onBoost={setEdgeHeld} onBoostTarget={setBoostTarget} onBoostLock={toggleBoostLock} onPinch={setPinching}
        clearActive={clearScreen} onClearEnter={() => { setClearZoomed(false); setPinchClear(true); }} onClearExit={exitPinchClear} zoomResetToken={zoomReset} onZoom={setClearZoomed} zoomPan={clearZoomed}
        renderMedia={(workId, active) => <Animated.View style={[styles.media, heightStyle, mediaShiftStyle]}><MediaSlot id={workId} current={active} retained={focused && visible && (active || (retainPrevious && workId === previousId))} active={active && playing}
          preload={workId === nativeWarmId && canWarmVideo} preloadRequest={workId === requestedTarget ? requestedFrame?.request ?? 0 : 0}
          paused={mediaPaused} boosted={boosted} rate={preferences.rate} point={active ? session.point : null}
          photo={active ? photo : 0} photoX={photoX} width={width} height={mediaTargetHeight} allowZoom={allowZoom} revision={revision} control={control} videoPlayback={videoPlayback} surfaceToken={surfaceToken} liveOff={landscapeOpen && gallery}
          onFullscreen={openLandscape} onPlayer={followLandscapePlayer}
          onInfo={receiveInfo} onTime={receiveTime} onReady={ready} onVisual={reportFrame} onBufferReady={bufferReady} onEnd={next} onPause={pause} /></Animated.View>}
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
      {(waitingForNeighbor || noPlayableNeighbor) && <View pointerEvents="none" style={[styles.neighborWait, { bottom: chrome.bottom + 12 }]}>
        {!neighborError && !noPlayableNeighbor && <ActivityIndicator size="small" color="#fff" />}<Text style={styles.neighborWaitText}>{noPlayableNeighbor ? '这个方向没有可播放的作品' : neighborError ? '暂时无法加载，滑动重试' : '正在加载相邻作品 · 轻触取消'}</Text>
      </View>}
      {!comments && !chromeHidden && <View pointerEvents="box-none" style={[styles.header, { top: chrome.top, left: Math.max(5, insets.left), right: Math.max(5, insets.right) }]}>
        {onBack ? <IconButton name="chevron-back" size={22} color="#ffffffb3" label="返回内容库" onPress={onBack} /> : <View style={ui.icon} />}
        {onChannel ? <View style={styles.channels}>{homeChannels.map(([key, label]) => <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: key === channel }} style={styles.channelTab} onPress={() => selectChannel(key)}><Text style={[styles.channel, key === channel && styles.channelActive]}>{label}</Text>{key === channel && <View style={styles.channelUnderline} />}</Pressable>)}</View> : <Text style={ui.text}>{title || '回看'}</Text>}
        {onSearch ? <IconButton name="search-outline" label="搜索我的内容" size={23} color="#ffffffe6" onPress={onSearch} /> : <View style={ui.icon} />}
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
          </View><Text style={ui.muted}>播放速度</Text><View style={styles.speedOptions}>{rates.map(rate => <Button style={[styles.speedButton, (window.width < 350 || window.fontScale > 1.1) && styles.wideSpeedButton]} key={rate} title={`${rate}×`} selected={preferences.rate === rate} onPress={() => { setBoostLocked(false); setPreferences({ rate }); }} />)}</View>
            <Text style={ui.muted}>喜欢和收藏仅修改本机。评论目前只提供游客有限预览。</Text>
          </>}
    </ActionSheet>
    {groupId && <FolderSheet workId={groupId} onClose={() => setGroupId(null)} />}
    <LandscapePlayer visible={landscapeOpen} player={landscapeSwitching ? null : landscapePlayer} workId={id}
      poster={gallery ? undefined : landscapePoster ?? current.data?.coverUrl ?? current.work?.coverUrl ?? undefined}
      images={gallery ? albumImages.map(item => item.candidates[0] ?? '') : undefined} photo={photo}
      lives={gallery ? albumImages.map(item => item.liveCandidates) : undefined}
      caption={captionText} author={author} authorAvatar={current.data?.authorAvatar} publishLabel={publishLabel}
      liked={liked} saved={saved} counts={current.data?.statistics} paused={paused} rate={preferences.rate} auto={preferences.auto}
      onTogglePause={togglePause}
      onLike={() => { if (current.work) setMark(id, 'liked', !liked); }}
      onSave={() => { if (current.work) setMark(id, 'saved', !saved); }}
      onRate={value => setPreferences({ rate: value })}
      onToggleAuto={() => setPreferences({ auto: !preferences.auto })}
      onSwipe={jumpLandscape}
      onPhoto={swipePhoto}
      onScrub={{ begin: () => setSeeking(true), cancel: () => setSeeking(false), commit: seconds => { control.current?.seek?.(seconds); setPaused(false); setSeeking(false); } }}
      onClose={closeLandscape} />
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
  channels: { flexDirection: 'row', alignItems: 'center', flex: 1, maxWidth: 216 }, channelTab: { flex: 1, alignItems: 'center', height: 44, justifyContent: 'center', paddingBottom: 5 },
  channel: { color: '#ffffff70', fontSize: 14.5, lineHeight: 20, fontWeight: '500', textShadowColor: '#0003', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2 }, channelActive: { color: '#ffffffd9', fontSize: 15, fontWeight: '600' },
  channelUnderline: { position: 'absolute', bottom: 5, alignSelf: 'center', width: 18, height: 2, borderRadius: 2, backgroundColor: '#ffffffbf' },
  caption: { position: 'absolute', left: 12, right: 78, zIndex: 2 },
  author: { color: '#fff', fontSize: 17, lineHeight: 23, fontWeight: '600', marginBottom: 8, textShadowColor: '#0005', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2 },
  description: { color: '#ffffffe6', fontSize: 15.5, lineHeight: 22, textShadowColor: '#0005', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2 }, note: { color: '#ddd', fontSize: 10, marginTop: 5 },
  more: { color: '#ffffffb0', fontSize: 12, marginTop: 4 }, moreInline: { color: '#ffffff9e', fontSize: 14.5 }, captionMeasure: { position: 'absolute', opacity: 0, left: 0, top: 0 },
  fullscreenRow: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 3 },
  fullscreenButton: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 13, paddingVertical: 7, borderRadius: 17, backgroundColor: '#0000004d', borderWidth: StyleSheet.hairlineWidth, borderColor: '#ffffff2e' },
  fullscreenGlyph: { width: 18, height: 12, borderRadius: 3, borderWidth: 1.2, borderColor: '#ffffffa6', alignItems: 'center', justifyContent: 'center' },
  fullscreenDash: { width: 8, height: 1.6, borderRadius: 1, backgroundColor: '#ffffffb3' },
  fullscreenText: { color: '#ffffffb8', fontSize: 13, fontWeight: '500' },
  descPanel: { position: 'absolute', left: 14, right: 14, zIndex: 6, paddingTop: 2, paddingBottom: 2 },
  descPanelText: { color: '#ffffff', fontSize: 16.5, lineHeight: 27, paddingBottom: 18 },
  descPanelPad: { paddingHorizontal: 14 },
  descCollapseButton: { alignSelf: 'flex-end' },
  viewerRoot: { flex: 1, backgroundColor: '#000' },
  viewerCount: { color: '#ffffffd9', fontSize: 13, fontWeight: '500', textAlign: 'center', marginTop: 10 },
  viewerBottom: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingTop: 10, alignItems: 'center' },
  authorPublish: { color: '#ffffff8a', fontSize: 12.5, fontWeight: '400' },
  publish: { color: '#ffffff8a', fontSize: 12.5, fontWeight: '400' },
  viewerText: { paddingHorizontal: 14, paddingTop: 8, gap: 8 },
  viewerDescription: { color: '#ffffffe6', fontSize: 13, lineHeight: 19, paddingRight: 4 },
  viewerTextScroll: { maxHeight: 132 },
  viewerStrip: { gap: 6, paddingVertical: 2, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', flexGrow: 1 },
  viewerThumb: { width: 44, height: 44, borderRadius: 4, overflow: 'hidden', borderWidth: 1.5, borderColor: '#ffffff26' },
  viewerThumbActive: { borderWidth: 2, borderColor: '#fff' },
  viewerThumbImage: { width: '100%', height: '100%' },
  toolbar: { position: 'absolute', right: 7, alignItems: 'center', zIndex: 2 }, avatar: { width: 46, height: 46, borderRadius: 23, borderWidth: 1.5, borderColor: '#fff', alignItems: 'center', justifyContent: 'center', backgroundColor: '#52626a', marginBottom: 6 },
  tool: { alignItems: 'center' }, toolLabel: { color: '#ffffffe6', fontSize: 12, lineHeight: 17, fontWeight: '400', textShadowColor: '#0005', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 2 },
  pause: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' },
  boostDrop: { position: 'absolute', bottom: 8, left: '22%', right: '22%', minHeight: 68, borderRadius: 18, backgroundColor: '#ffffff1a', alignItems: 'center', justifyContent: 'center', gap: 5 }, boostDropArmed: { backgroundColor: '#ffffff40', borderWidth: 1, borderColor: '#ffffff80' },
  boostBadge: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 12, paddingVertical: 5, paddingHorizontal: 9, backgroundColor: '#0005', zIndex: 4 }, boostLabel: { color: '#ffffffc9', fontSize: 12 },
  albumBar: { position: 'absolute', left: 0, right: 0, flexDirection: 'row', gap: 4, paddingVertical: 9, paddingHorizontal: 12 },
  segments: { position: 'absolute', bottom: 7, left: 12, right: 12, flexDirection: 'row', gap: 4 }, segment: { height: 3, borderRadius: 2, backgroundColor: '#ffffff44', flex: 1 }, segmentActive: { backgroundColor: '#ffffffbb' },
  failure: { position: 'absolute', top: '37%', left: 35, right: 35, alignItems: 'center', gap: 18 }, error: { position: 'absolute', top: 65, alignSelf: 'center', backgroundColor: '#222d', zIndex: 8 }, heart: { position: 'absolute', top: '40%', alignSelf: 'center', zIndex: 6 },
  authorHeader: { height: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  speedOptions: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  speedButton: { flexGrow: 1, flexBasis: '14%', minWidth: 44, paddingHorizontal: 2, minHeight: 44 },
  wideSpeedButton: { flexBasis: '30%' },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, panelHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, queueItem: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 12, marginBottom: 3, borderRadius: 5 },
});
