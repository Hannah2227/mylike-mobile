import Ionicons from '@expo/vector-icons/Ionicons';
import { VideoView, type VideoPlayer } from 'expo-video';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, Image, Pressable, StatusBar, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { GestureDetector, GestureHandlerRootView, useCompetingGestures, usePanGesture, usePinchGesture, useSimultaneousGestures } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { CommentSheet } from '../CommentSheet';
import { LiveClip } from '../LiveClip';
import { mediaHeaders } from '../douyin';
import { rates } from './model';
import { panClamp, pinchClearIntent, pinchTransform, type PinchOrigin } from './pinch';
import { clock, SeekRail } from './SeekRail';
import { ShareActions } from './WorkActions';

// 屏幕方向：整包重打之前原生里没有这个模块，调用会失败——那就退化成竖屏全屏，控件照常能用。
async function lockOrientation(landscape: boolean) {
  try {
    const module = require('expo-screen-orientation') as typeof import('expo-screen-orientation');
    await module.lockAsync(landscape ? module.OrientationLock.LANDSCAPE : module.OrientationLock.PORTRAIT_UP);
  } catch { /* 原生模块不在：保持竖屏 */ }
}
function countLabel(value: number | undefined, fallback: string) { return value === undefined ? fallback : value >= 10000 ? `${(value / 10000).toFixed(1)}万` : String(value); }
// 空数组用同一个常量，避免每次渲染都换引用把实况组件重建。
const noLive: string[] = [];
function Tool({ icon, label, text, color, onPress }: { icon: React.ComponentProps<typeof Ionicons>['name']; label: string; text: string; color: string; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={6} style={styles.tool}><Ionicons name={icon} size={22} color={color} /><Text style={styles.toolText}>{text}</Text></Pressable>;
}

// 横屏观看页：盖在 feed 之上的一整屏。画面用的是 feed 当前页的同一个播放器（进度、声音都不断），
// 控件按我们软件的实际取舍：没有关注和配乐碟片，倍速从长按菜单里提出来，另加清屏和连播。
export function LandscapePlayer({ visible, player, workId, poster, caption, author, authorAvatar, publishLabel, liked, saved, counts, paused, rate, auto, images, photo, lives, onTogglePause, onLike, onSave, onRate, onToggleAuto, onScrub, onSwipe, onPhoto, onClose }: {
  visible: boolean; player: VideoPlayer | null; workId: string; poster?: string; caption: string; author: string; authorAvatar?: string; publishLabel: string;
  liked: boolean; saved: boolean; counts?: { likes?: number; comments?: number; favorites?: number; shares?: number };
  paused: boolean; rate: number; auto: boolean;
  // 图集：给图片地址列表和当前第几张，画面就交给图片，播放器相关的控件自动让位。
  // lives 是每张图对应的实况片段地址，有就叠在静态图上播。
  images?: string[]; photo?: number; lives?: string[][];
  onTogglePause: () => void; onLike: () => void; onSave: () => void; onRate: (value: number) => void; onToggleAuto: () => void;
  onScrub: { begin: () => void; cancel: () => void; commit: (seconds: number) => void };
  onSwipe: (direction: 1 | -1) => boolean;
  onPhoto: (index: number) => void;
  onClose: () => void;
}) {
  const window = useWindowDimensions(); const insets = useSafeAreaInsets();
  const width = window.width; const height = window.height;
  // 图集模式：这一层只负责按张显示图片，进度、倍速、暂停都不适用。
  const total = images?.length ?? 0;
  const gallery = total > 0;
  const index = total > 0 ? Math.max(0, Math.min(total - 1, photo ?? 0)) : 0;
  const photoUri = gallery ? images?.[index] : undefined;
  // 实况图：这一张带片段就叠一层视频上来，静态图当底。
  const liveCandidates = (gallery ? lives?.[index] : undefined) ?? noLive;
  const live = liveCandidates.length > 0;
  const stopLive = useRef<(() => void) | null>(null);
  const [clear, setClear] = useState(false); const [zoomed, setZoomed] = useState(false);
  const [comments, setComments] = useState(false); const [rateOpen, setRateOpen] = useState(false); const [shareOpen, setShareOpen] = useState(false);
  const [zoomReset, setZoomReset] = useState(0);
  // 清屏状态下单击：短暂露出文案和进度，不暂停（暂停交给双击）。
  const [peek, setPeek] = useState(false); const [peekToken, setPeekToken] = useState(0);
  // 进清屏、换作品时先整套露两三秒，然后才彻底清屏。
  const [grace, setGrace] = useState(0); const [showGrace, setShowGrace] = useState(false);
  const [readyPlayer, setReadyPlayer] = useState<VideoPlayer | null>(null);
  const [progress, setProgress] = useState({ seconds: 0, duration: 0 });
  const panelWidth = Math.min(420, Math.max(280, Math.round(width * 0.42)));
  // 不清屏就整套常显，不再自动隐退；清屏下只认「刚进来/刚换片」的那几秒，或者单击临时露一下。
  const showControls = visible && !comments && !rateOpen && !shareOpen && (!clear || showGrace || peek);
  const ready = player !== null && readyPlayer === player;

  useEffect(() => {
    if (!visible) return;
    void lockOrientation(true);
    return () => { void lockOrientation(false); };
  }, [visible]);
  useEffect(() => {
    if (visible) return;
    setClear(false); setZoomed(false); setComments(false); setRateOpen(false); setShareOpen(false); setReadyPlayer(null); setPeek(false); setShowGrace(false);
  }, [visible]);
  // 短暂显示：2.6 秒后自己收回去，连续单击就重新计时。
  useEffect(() => {
    if (!peek) return;
    const timer = setTimeout(() => setPeek(false), 2600);
    return () => clearTimeout(timer);
  }, [peek, peekToken]);
  useEffect(() => { if (!clear) setPeek(false); }, [clear]);
  // 换作品、进清屏：都先给整套控件两三秒，再让它退干净。
  useEffect(() => { if (visible) setGrace(value => value + 1); }, [workId, visible]);
  useEffect(() => { if (clear) setGrace(value => value + 1); }, [clear]);
  useEffect(() => {
    if (!grace) return;
    setShowGrace(true);
    const timer = setTimeout(() => setShowGrace(false), 2600);
    return () => clearTimeout(timer);
  }, [grace]);
  // 进度和时间直接读播放器：全屏期间 feed 的状态更新不一定及时，读原生最准。
  useEffect(() => {
    if (!player) { setProgress({ seconds: 0, duration: 0 }); return; }
    const read = () => {
      const seconds = player.currentTime; const duration = player.duration;
      setProgress(previous => ({ seconds: Number.isFinite(seconds) ? seconds : previous.seconds, duration: Number.isFinite(duration) && duration > 0 ? duration : previous.duration }));
    };
    read();
    const timer = setInterval(read, 250);
    return () => clearInterval(timer);
  }, [player]);
  // 首帧事件没来（画面早就渲染过）时，播放器就绪后也照样放出来，别一直停在封面上。
  useEffect(() => {
    if (!player) return;
    const timer = setTimeout(() => { if (player.status === 'readyToPlay') setReadyPlayer(player); }, 1200);
    return () => clearTimeout(timer);
  }, [player]);

  // 双指捏合清屏 + 放大：状态机和 feed 里那套一样（pinch.ts），只是没有翻页和二倍速。
  const scale = useSharedValue(1); const zoomX = useSharedValue(0); const zoomY = useSharedValue(0);
  const multi = useSharedValue(false); const hadMulti = useSharedValue(false); const cancelled = useSharedValue(false); const clearSent = useSharedValue(false);
  const zoomedValue = useSharedValue(false); const clearValue = useSharedValue(false);
  const beginClear = useSharedValue(false); const entering = useSharedValue(false); const exiting = useSharedValue(false);
  const zoomDragging = useSharedValue(false); const zoomOriginX = useSharedValue(0); const zoomOriginY = useSharedValue(0);
  const panBaseX = useSharedValue(0); const panBaseY = useSharedValue(0);
  const lastFocalX = useSharedValue(0); const lastFocalY = useSharedValue(0);
  const generation = useSharedValue(0);
  const pinchOrigin = useSharedValue<PinchOrigin>({ scale: 1, x: 0, y: 0, focalX: 0, focalY: 0 });
  useEffect(() => { clearValue.value = clear; }, [clear, clearValue]);
  const enterClear = useCallback(() => setClear(true), []);
  const exitClear = useCallback(() => setClear(false), []);
  const reportZoom = useCallback((value: boolean) => setZoomed(value), []);
  const tapScreen = useCallback(() => {
    // 清屏里单击改成「露一下整套控件」，再单击又收回去；不清屏时控件一直亮着，单击不做事。暂停仍然交给双击。
    if (clear) { setPeek(value => !value); setPeekToken(value => value + 1); return; }
  }, [clear]);
  const doubleTapScreen = useCallback(() => { if (gallery) return; onTogglePause(); }, [gallery, onTogglePause]);
  const handleBack = useCallback(() => {
    // 面板优先：评论、倍速、分享开着的时候，返回先关面板，不能一步退回竖屏。
    if (comments) { setComments(false); return; }
    if (rateOpen) { setRateOpen(false); return; }
    if (shareOpen) { setShareOpen(false); return; }
    if (zoomed) { setZoomReset(token => token + 1); return; }
    if (clear) { setClear(false); return; }
    onClose();
  }, [comments, rateOpen, shareOpen, zoomed, clear, onClose]);
  useEffect(() => {
    if (!visible) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { handleBack(); return true; });
    return () => subscription.remove();
  }, [visible, handleBack]);
  useEffect(() => {
    cancelAnimation(scale); cancelAnimation(zoomX); cancelAnimation(zoomY);
    scale.value = 1; zoomX.value = 0; zoomY.value = 0; zoomDragging.value = false;
    if (zoomedValue.value) { zoomedValue.value = false; reportZoom(false); }
  }, [zoomReset]);
  function beginMulti() {
    'worklet'; if (cancelled.value || multi.value) return;
    hadMulti.value = true; multi.value = true; generation.value++;
    clearSent.value = false; beginClear.value = clearValue.value; entering.value = false; exiting.value = false;
  }
  const pinch = usePinchGesture({
    onTouchesDown: e => { 'worklet'; if (e.numberOfTouches === 1 && !multi.value) { cancelled.value = false; hadMulti.value = false; } if (e.numberOfTouches >= 2) beginMulti(); },
    onActivate: e => {
      'worklet'; beginMulti(); if (!multi.value) return;
      generation.value++; cancelAnimation(scale); cancelAnimation(zoomX); cancelAnimation(zoomY);
      pinchOrigin.value = { scale: scale.value, x: zoomX.value, y: zoomY.value, focalX: e.focalX, focalY: e.focalY };
      lastFocalX.value = e.focalX; lastFocalY.value = e.focalY;
    },
    onUpdate: e => {
      'worklet'; if (!multi.value || cancelled.value) return;
      // 只剩一根手指时捏合手势还会甩出几帧，焦点会塌到那根手指上，跟着算画面就被拽走。
      if (e.numberOfPointers < 2) {
        pinchOrigin.value = { scale: scale.value, x: zoomX.value, y: zoomY.value, focalX: e.focalX, focalY: e.focalY };
        lastFocalX.value = e.focalX; lastFocalY.value = e.focalY; return;
      }
      // 焦点在一帧里被大幅改写，同样不是用户拖出来的，只换基准。
      if (Math.abs(e.focalX - lastFocalX.value) > width * 0.08 || Math.abs(e.focalY - lastFocalY.value) > height * 0.08) {
        pinchOrigin.value = { scale: scale.value, x: zoomX.value, y: zoomY.value, focalX: e.focalX, focalY: e.focalY };
        lastFocalX.value = e.focalX; lastFocalY.value = e.focalY; return;
      }
      lastFocalX.value = e.focalX; lastFocalY.value = e.focalY;
      // 先看是不是要进出清屏；判定之后这一次手势继续跟着手指缩放，不会停住。
      if (!clearSent.value) {
        const intent = pinchClearIntent(e.scale, clearValue.value);
        if (intent === 1) { clearSent.value = true; entering.value = true; scheduleOnRN(enterClear); }
        else if (intent === -1) { clearSent.value = true; exiting.value = true; scheduleOnRN(exitClear); }
      }
      if (exiting.value) return;
      const value = pinchTransform(e.scale, e.focalX, e.focalY, pinchOrigin.value, width, height);
      scale.value = value.scale; zoomX.value = value.x; zoomY.value = value.y;
    },
    onFinalize: () => {
      'worklet'; if (!multi.value) return;
      const done = () => { multi.value = false; };
      const reset = (duration: number) => {
        const token = ++generation.value;
        zoomX.value = withTiming(0, { duration }); zoomY.value = withTiming(0, { duration });
        scale.value = withTiming(1, { duration }, finished => {
          if (finished && token === generation.value) { if (zoomedValue.value) { zoomedValue.value = false; scheduleOnRN(reportZoom, false); } done(); }
        });
      };
      if (cancelled.value) { if (beginClear.value) done(); else reset(120); return; }
      if (exiting.value) { reset(140); return; }
      // 第一次双指（把画面带进清屏）：松手缩回原尺寸，但留在清屏里。
      if (entering.value) { reset(160); return; }
      // 第二次双指（清屏里放大）：停在手指松开时的大小和位置，之后可以拖动。
      if (beginClear.value && scale.value > 1.02) { if (!zoomedValue.value) { zoomedValue.value = true; scheduleOnRN(reportZoom, true); } done(); return; }
      if (scale.value > 1) { reset(160); return; }
      done();
    },
  });
  // 放大之后，单指只用来挪画面：横竖都跟手，碰到边缘就停住。
  const panZoom = usePanGesture({ enabled: zoomed, minDistance: 2, maxPointers: 1,
    onActivate: e => {
      'worklet'; if (multi.value || hadMulti.value || cancelled.value || scale.value <= 1.02) return;
      generation.value++; zoomDragging.value = true; cancelAnimation(zoomX); cancelAnimation(zoomY);
      zoomOriginX.value = zoomX.value; zoomOriginY.value = zoomY.value;
      // 双指抬起后手指可能已经移动了很多，这段不能算进拖动，否则松手瞬间画面会跳。
      panBaseX.value = e.translationX; panBaseY.value = e.translationY;
    },
    onUpdate: e => {
      'worklet'; if (!zoomDragging.value || multi.value || cancelled.value) return;
      const next = panClamp(zoomOriginX.value, zoomOriginY.value, e.translationX - panBaseX.value, e.translationY - panBaseY.value, scale.value, width, height);
      zoomX.value = next.x; zoomY.value = next.y;
    },
    onDeactivate: () => { 'worklet'; zoomDragging.value = false; },
    onFinalize: () => { 'worklet'; zoomDragging.value = false; },
  });
  // 单击/双击交给画面层自己的 Pressable：RNGH 的 tap 会抢走控件层按钮的触摸，
  // 表现就是「清屏」这些按钮点不动。双击用时间差认，单击立刻生效。
  const lastTapAt = useRef(0);
  const screenPress = useCallback(() => {
    const now = Date.now();
    if (now - lastTapAt.current <= 280) { lastTapAt.current = 0; doubleTapScreen(); return; }
    lastTapAt.current = now; tapScreen();
  }, [tapScreen, doubleTapScreen]);
  const swipeNext = useCallback(() => { onSwipe(1); }, [onSwipe]);
  const swipePrevious = useCallback(() => { onSwipe(-1); }, [onSwipe]);
  // 图集里左右滑切图：到头就停住，不绕回去。
  const photoTotal = useSharedValue(0);
  useEffect(() => { photoTotal.value = total; }, [total, photoTotal]);
  const photoStep = useCallback((step: 1 | -1) => {
    if (total < 2) return;
    const next = Math.max(0, Math.min(total - 1, index + step));
    if (next !== index) onPhoto(next);
  }, [total, index, onPhoto]);
  const swipeDX = useSharedValue(0); const swipeDY = useSharedValue(0); const swipeVX = useSharedValue(0); const swipeVY = useSharedValue(0);
  // 上下滑换片子（向上滑看下一条横屏、向下滑回上一条）；图集里横向滑切张。
  // 放大时单指留给挪画面，不参与换片。
  const swipe = usePanGesture({ enabled: !zoomed && !comments && !rateOpen && !shareOpen, minDistance: 16, maxPointers: 1,
    onActivate: () => { 'worklet'; swipeDX.value = 0; swipeDY.value = 0; swipeVX.value = 0; swipeVY.value = 0; },
    onUpdate: e => { 'worklet'; swipeDX.value = e.translationX; swipeDY.value = e.translationY; swipeVX.value = e.velocityX; swipeVY.value = e.velocityY; },
    onFinalize: e => {
      'worklet'; if (e.canceled) return;
      const dx = swipeDX.value; const dy = swipeDY.value; const vx = swipeVX.value; const vy = swipeVY.value;
      if (Math.abs(dx) > Math.abs(dy)) {
        // 横向：只有图集认。视频横着划不当操作，避免误触切条。
        if (photoTotal.value < 2) return;
        if (dx <= -40 || vx <= -650) { scheduleOnRN(photoStep, 1); return; }
        if (dx >= 40 || vx >= 650) scheduleOnRN(photoStep, -1);
        return;
      }
      if (dy <= -42 || vy <= -650) { scheduleOnRN(swipeNext); return; }
      if (dy >= 42 || vy >= 650) scheduleOnRN(swipePrevious);
    },
  });
  const singleFinger = useCompetingGestures(panZoom, swipe); const gesture = useSimultaneousGestures(pinch, singleFinger);
  const zoomStyle = useAnimatedStyle(() => ({ transform: [{ translateX: zoomX.value }, { translateY: zoomY.value }, { scale: scale.value }] }));

  if (!visible) return null;
  return <GestureHandlerRootView style={styles.root}>
    <StatusBar hidden />
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.clip]}>
      <Animated.View style={[StyleSheet.absoluteFill, zoomStyle]}>
        {poster ? <Image source={{ uri: poster, headers: mediaHeaders }} resizeMode="contain" style={StyleSheet.absoluteFill} /> : null}
        {/* 图集：当前这张整幅 contain 铺在黑底上。竖图在横屏里必然有两条黑边，这在预期之内。 */}
        {photoUri ? <Image source={{ uri: photoUri, headers: mediaHeaders }} resizeMode="contain" style={StyleSheet.absoluteFill} /> : null}
        {/* 实况图：静态图守着底，片段来了就叠上去循环播；download 期间底图一直在，不会闪黑。 */}
        {live ? <LiveClip key={`${workId}:${index}`} candidates={liveCandidates} playing repeat paused={paused} rate={1}
          stopVideo={stopLive} showDiagnostic={false} /> : null}
        {player ? <VideoView player={player} nativeControls={false} contentFit="contain" surfaceType="textureView" allowsVideoFrameAnalysis={false}
          style={[StyleSheet.absoluteFill, { opacity: ready ? 1 : 0 }]} onFirstFrameRender={() => setReadyPlayer(player)} /> : null}
      </Animated.View>
    </View>
    <GestureDetector gesture={gesture}><Animated.View style={StyleSheet.absoluteFill}>
      {/* 点击层放在手势层里面：手势照样能认（滑动/捏合），点击也不会被抢。 */}
      <Pressable accessibilityRole="button" accessibilityLabel="画面" style={StyleSheet.absoluteFill} onPress={screenPress} />
    </Animated.View></GestureDetector>
        {paused && !gallery && !comments && !rateOpen && !shareOpen && <View pointerEvents="none" style={styles.paused}><Ionicons name="play" size={64} color="#ffffffbb" /></View>}
    {showControls && <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { paddingLeft: Math.max(18, insets.left + 10), paddingRight: Math.max(18, insets.right + 10), paddingTop: Math.max(10, insets.top + 6), paddingBottom: Math.max(8, insets.bottom + 4) }]}>
      <View pointerEvents="box-none" style={styles.head}>
        <View pointerEvents="none" style={styles.top}>
          <Text numberOfLines={2} style={styles.caption}>{caption}</Text>
          <View style={styles.authorRow}>
            {authorAvatar ? <Image source={{ uri: authorAvatar, headers: mediaHeaders }} style={styles.avatar} /> : <View style={[styles.avatar, styles.avatarFallback]}><Text style={styles.avatarText}>{author.slice(0, 1)}</Text></View>}
            <Text numberOfLines={1} style={styles.author}>@{author}<Text style={styles.publish}>{publishLabel}</Text></Text>
          </View>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="退出全屏" onPress={onClose} style={styles.close}><Ionicons name="close" size={22} color="#fff" /></Pressable>
      </View>
      <View style={styles.spacer} />
      <View style={styles.bottom}>
        {!gallery && <View style={styles.rail}><SeekRail enabled seconds={progress.seconds} duration={progress.duration} paused={paused} clear={false} always thumb
          onBegin={onScrub.begin} onCancel={onScrub.cancel} onCommit={onScrub.commit} /></View>}
        <View style={styles.row}>
          <View style={styles.left}>
            {gallery ? <Text style={styles.time}>{index + 1} / {total}</Text> : <>
              <Pressable accessibilityRole="button" accessibilityLabel={paused ? '播放' : '暂停'} onPress={onTogglePause} hitSlop={8}><Ionicons name={paused ? 'play' : 'pause'} size={24} color="#fff" /></Pressable>
              <Text style={styles.time}>{clock(progress.seconds)} / {clock(progress.duration)}</Text>
            </>}
          </View>
          <View style={styles.right}>
            <Tool icon="heart" label="切换本机喜欢" text={countLabel(counts?.likes, '喜欢')} color={liked ? '#fc2f56' : '#fff'} onPress={onLike} />
            <Tool icon="chatbubble-ellipses" label="打开评论预览" text={countLabel(counts?.comments, '评论')} color="#fff" onPress={() => setComments(true)} />
            <Tool icon="star" label="切换本机收藏" text={countLabel(counts?.favorites, '收藏')} color={saved ? '#ffc345' : '#fff'} onPress={onSave} />
            <Tool icon="arrow-redo" label="分享公开作品链接" text={countLabel(counts?.shares, '分享')} color="#fff" onPress={() => setShareOpen(true)} />
            {!gallery && <Pressable accessibilityRole="button" accessibilityLabel="播放速度" onPress={() => setRateOpen(true)} hitSlop={6}><Text style={styles.textButton}>{rate}× 倍速</Text></Pressable>}
            <Pressable accessibilityRole="button" accessibilityLabel={clear ? '关闭清屏' : '打开清屏'} onPress={() => { if (clear) { setPeek(false); setShowGrace(false); setClear(false); return; } setClear(true); }} hitSlop={6}><Text style={[styles.textButton, clear && styles.textButtonOn]}>清屏{clear ? '开' : '关'}</Text></Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="自动连播" onPress={onToggleAuto} hitSlop={6}><Text style={[styles.textButton, auto && styles.textButtonOn]}>连播{auto ? '开' : '关'}</Text></Pressable>
          </View>
        </View>
      </View>
    </View>}
    {comments && <><Pressable accessibilityLabel="关闭评论" style={StyleSheet.absoluteFill} onPress={() => setComments(false)} /><CommentSheet workId={workId} height={height} width={panelWidth} side="right" onClose={() => setComments(false)} /></>}
    {rateOpen && <><Pressable accessibilityLabel="关闭倍速" style={StyleSheet.absoluteFill} onPress={() => setRateOpen(false)} />
      <View style={styles.panel}><Text style={styles.panelTitle}>播放速度</Text><View style={styles.panelRow}>{rates.map(value => <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: value === rate }} onPress={() => { onRate(value); setRateOpen(false); }} style={[styles.chip, value === rate && styles.chipOn]}><Text style={styles.chipText}>{value}×</Text></Pressable>)}</View></View></>}
    {shareOpen && <><Pressable accessibilityLabel="关闭分享" style={StyleSheet.absoluteFill} onPress={() => setShareOpen(false)} />
      <View style={styles.panel}><View style={styles.panelHead}><Text style={styles.panelTitle}>分享作品</Text><Pressable accessibilityRole="button" accessibilityLabel="关闭分享" onPress={() => setShareOpen(false)} hitSlop={8}><Ionicons name="close" size={20} color="#fff" /></Pressable></View>
        <ShareActions key={workId} id={workId} title={caption.slice(0, 80) || '抖音作品'} gallery={false} onShared={() => setShareOpen(false)} /></View></>}
  </GestureHandlerRootView>;
}
const styles = StyleSheet.create({
  root: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#000', zIndex: 20 },
  clip: { overflow: 'hidden' },
  paused: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' },
  head: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
  top: { flexShrink: 1, gap: 8 },
  caption: { color: '#fff', fontSize: 15, lineHeight: 21, textShadowColor: '#0006', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 },
  authorRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  avatar: { width: 30, height: 30, borderRadius: 15 },
  avatarFallback: { backgroundColor: '#52626a', alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#fff', fontSize: 13 },
  author: { color: '#fff', fontSize: 14, fontWeight: '600', flexShrink: 1 },
  publish: { color: '#ffffff8a', fontSize: 12, fontWeight: '400' },
  close: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#ffffff26', alignItems: 'center', justifyContent: 'center' },
  spacer: { flex: 1 },
  bottom: { gap: 2 },
  rail: { height: 30, justifyContent: 'flex-end' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  left: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  right: { flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 },
  time: { color: '#fff', fontSize: 13 },
  tool: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  toolText: { color: '#fff', fontSize: 13 },
  textButton: { color: '#fff', fontSize: 13, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 14, backgroundColor: '#ffffff1f', overflow: 'hidden' },
  textButtonOn: { backgroundColor: '#fc2f56' },
  panel: { position: 'absolute', alignSelf: 'center', bottom: 92, minWidth: 280, maxWidth: '82%', backgroundColor: '#262630', borderRadius: 14, padding: 16, gap: 12 },
  panelHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  panelTitle: { color: '#fff', fontSize: 15, fontWeight: '600' },
  panelRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, backgroundColor: '#30333f' },
  chipOn: { backgroundColor: '#fc2f56' },
  chipText: { color: '#fff', fontSize: 14 },
});
