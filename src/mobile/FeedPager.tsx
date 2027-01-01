import { forwardRef, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { GestureDetector, useCompetingGestures, useExclusiveGestures, useLongPressGesture, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useDerivedValue, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { boostDropTarget } from './boost';
import { albumSwipeStep, snapSpring } from './motion';
import { swipeStep } from './model';
import { SlidingWorkPager } from './SlidingWorkPager';
import { pinchClearIntent, pinchTransform, panClamp, type PinchOrigin } from './pinch';
import type { PageTouch, PagerHandle, WorkPagerProps } from './player-types';

// The ancestor moves the three-page window; horizontal/hold/pinch take a
// temporary input lease and never write its vertical position.
function FeedPage({ workId, position, active, touch, config }: {
  workId: string; position: number; active: boolean; touch: PageTouch; config: WorkPagerProps;
}) {
  const { width, height, enabled, gallery, boostable, photo, photos, photoX, x, onBoost, onBoostTarget, onBoostLock, onPinch, onMotion, onPrepare, onLike, onTap, onHold, clearActive, onClearEnter, onClearExit, zoomResetToken, onZoom, zoomPan } = config;
  const swipeChannels = Boolean(config.onChannelSwipe);
  const { native, phase, owner } = touch;
  const scale = useSharedValue(1); const zoomX = useSharedValue(0); const zoomY = useSharedValue(0);
  const multi = useSharedValue(false); const hadMulti = useSharedValue(false); const cancelled = useSharedValue(false); const clearSent = useSharedValue(false);
  const zoomed = useSharedValue(false);
  // 这一次双指手势是从哪儿开始的、以及它自己是不是那个“进入/退出清屏”的手势。
  const beginClear = useSharedValue(false); const entering = useSharedValue(false); const exiting = useSharedValue(false);
  const zoomDragging = useSharedValue(false); const zoomOriginX = useSharedValue(0); const zoomOriginY = useSharedValue(0);
  // 手指落点与手势真正激活之间会累积一段位移（双指手势里尤其明显），
  // 记下激活瞬间的累计值当作零点，后面只取增量，松手才不会跳。
  const panBaseX = useSharedValue(0); const panBaseY = useSharedValue(0);
  // 上一帧的捏合焦点，用来识别“松开一根手指”造成的焦点跳变。
  const lastFocalX = useSharedValue(0); const lastFocalY = useSharedValue(0);
  const generation = useSharedValue(0); const locked = useSharedValue(false); const panning = useSharedValue(false);
  // 底部条子起手区：整条铺满屏宽，从文案下面的空隙一直到页面底边。
  // 在这里横拖＝拉出缩略图界面并一路跟手；轻点＝在 feed 里跳到点到的那一张。都不切频道、不在 feed 里拖图。
  const scrubZone = height - (config.scrubZoneHeight ?? 60);
  const canScrub = gallery && photos > 1 && Boolean(config.onAlbumScrubStart);
  const scrubbing = useSharedValue(false);
  const currentPhoto = useSharedValue(active ? photo : 0); const originX = useSharedValue(0); const albumDrag = useSharedValue(false);
  const boosting = useSharedValue(false); const boostStart = useSharedValue(0); const boostTarget = useSharedValue(false); const holdDistance = useSharedValue(10);
  const pinchOrigin = useSharedValue<PinchOrigin>({ scale: 1, x: 0, y: 0, focalX: 0, focalY: 0 });
  const allowed = useDerivedValue(() => enabled && active && phase.value === 0);
  // 放大状态单指挪画面，平时单指翻页，两套手势不同时生效。
  const pagingAllowed = useDerivedValue(() => allowed.value && !zoomPan);
  const zoomAllowed = useDerivedValue(() => allowed.value && zoomPan);
  const latest = useRef({ active, enabled, config }); latest.current = { active, enabled, config };
  const alive = useRef(true);
  const commitPhoto = useCallback((next: number, token: number) => {
    if (alive.current && latest.current.active && latest.current.enabled && generation.value === token) latest.current.config.onPhoto(next);
  }, [generation]);
  const commitSide = useCallback((token: number) => {
    if (alive.current && latest.current.active && latest.current.enabled && generation.value === token) latest.current.config.onSide('author');
  }, [generation]);
  const commitChannel = useCallback((step: -1 | 1, token: number) => {
    if (alive.current && latest.current.active && latest.current.enabled && generation.value === token) latest.current.config.onChannelSwipe?.(step);
  }, [generation]);
  // 条子起手区：横拖拉出缩略图界面、之后每个位移都报给外面，松手收回；轻点报一个落点 x。
  const beginAlbumScrub = useCallback(() => {
    if (alive.current && latest.current.active && latest.current.enabled) latest.current.config.onAlbumScrubStart?.();
  }, []);
  const moveAlbumScrub = useCallback((x: number) => {
    if (alive.current && latest.current.active && latest.current.enabled) latest.current.config.onAlbumScrubMove?.(x);
  }, []);
  const endAlbumScrub = useCallback(() => {
    if (alive.current && latest.current.active && latest.current.enabled) latest.current.config.onAlbumScrubEnd?.();
  }, []);
  const tapAlbumAt = useCallback((x: number) => {
    if (alive.current && latest.current.active && latest.current.enabled) latest.current.config.onAlbumTapAt?.(x);
  }, []);
  useLayoutEffect(() => {
    generation.value++; cancelled.value = true; locked.value = false; panning.value = false; scrubbing.value = false;
    cancelAnimation(scale); cancelAnimation(zoomX); cancelAnimation(zoomY); scale.value = 1; zoomX.value = 0; zoomY.value = 0;
    multi.value = false; hadMulti.value = false; boosting.value = false; boostTarget.value = false; holdDistance.value = 10; clearSent.value = false;
    beginClear.value = false; entering.value = false; exiting.value = false; zoomDragging.value = false;
    if (zoomed.value) { zoomed.value = false; onZoom(false); }
    if (owner.value === position) {
      cancelAnimation(photoX); cancelAnimation(x); x.value = 0; owner.value = -1;
      onBoost(false); onBoostTarget(false); onPinch(false); onMotion(phase.value !== 0);
    }
  }, [active, enabled, width, generation, cancelled, locked, panning, scrubbing, scale, zoomX, zoomY, multi, hadMulti, boosting, boostTarget, holdDistance, owner, position, photoX, x, onBoost, onBoostTarget, onPinch, onMotion, phase, zoomed, onZoom, beginClear, entering, exiting, zoomDragging]);
  // 返回键要求“先退出放大、再退出清屏”：外层把 token 加一，这里把画面收回原尺寸。
  useEffect(() => {
    cancelAnimation(scale); cancelAnimation(zoomX); cancelAnimation(zoomY);
    scale.value = 1; zoomX.value = 0; zoomY.value = 0; zoomDragging.value = false;
    if (zoomed.value) { zoomed.value = false; onZoom(false); }
  }, [zoomResetToken]);
  useLayoutEffect(() => {
    if (!active) return;
    if (currentPhoto.value !== photo || !panning.value && !locked.value) { cancelAnimation(photoX); currentPhoto.value = photo; photoX.value = -photo * width; }
  }, [active, photo, width, currentPhoto, photoX, panning, locked]);
  useEffect(() => { alive.current = true; return () => {
    alive.current = false; generation.value++; cancelAnimation(scale); cancelAnimation(zoomX); cancelAnimation(zoomY);
    if (owner.value === position) { cancelAnimation(photoX); cancelAnimation(x); owner.value = -1; onBoost(false); onBoostTarget(false); onPinch(false); onMotion(phase.value !== 0); }
  }; }, [generation, scale, zoomX, zoomY, owner, position, photoX, x, onBoost, onBoostTarget, onPinch, onMotion, phase]);
  function release() {
    'worklet'; if (owner.value !== position) return;
    owner.value = -1; scheduleOnRN(onMotion, phase.value !== 0);
  }
  function beginMulti() {
    'worklet'; if (!allowed.value || cancelled.value || multi.value) return;
    hadMulti.value = true; multi.value = true; generation.value++; locked.value = false; panning.value = false;
    cancelAnimation(photoX); cancelAnimation(x); photoX.value = -currentPhoto.value * width; x.value = 0; owner.value = position;
    boosting.value = false; boostTarget.value = false; holdDistance.value = 10; clearSent.value = false;
    beginClear.value = clearActive; entering.value = false; exiting.value = false;
    scheduleOnRN(onBoost, false); scheduleOnRN(onBoostTarget, false); scheduleOnRN(onPrepare, false); scheduleOnRN(onPinch, true); scheduleOnRN(onMotion, true);
  }
  const pinch = usePinchGesture({ enabled: allowed, simultaneousWith: native,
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
        lastFocalX.value = e.focalX; lastFocalY.value = e.focalY;
        return;
      }
      // 焦点在一帧里被大幅改写，同样不是用户拖出来的，只换基准。
      if (Math.abs(e.focalX - lastFocalX.value) > width * 0.08 || Math.abs(e.focalY - lastFocalY.value) > height * 0.08) {
        pinchOrigin.value = { scale: scale.value, x: zoomX.value, y: zoomY.value, focalX: e.focalX, focalY: e.focalY };
        lastFocalX.value = e.focalX; lastFocalY.value = e.focalY;
        return;
      }
      lastFocalX.value = e.focalX; lastFocalY.value = e.focalY;
      // 双指捏放先看是不是要进出清屏；判定之后这一次手势继续跟着手指缩放，不会停住。
      if (!clearSent.value) {
        const intent = pinchClearIntent(e.scale, clearActive);
        if (intent === 1) { clearSent.value = true; entering.value = true; scheduleOnRN(onClearEnter); }
        else if (intent === -1) { clearSent.value = true; exiting.value = true; scheduleOnRN(onClearExit); }
      }
      if (exiting.value) return;
      const value = pinchTransform(e.scale, e.focalX, e.focalY, pinchOrigin.value, width, height);
      scale.value = value.scale; zoomX.value = value.x; zoomY.value = value.y;
    },
    onFinalize: () => {
      'worklet'; if (!multi.value) return;
      const done = () => { multi.value = false; release(); scheduleOnRN(onPinch, false); };
      const reset = (duration: number) => {
        const token = ++generation.value;
        zoomX.value = withTiming(0, { duration }); zoomY.value = withTiming(0, { duration });
        scale.value = withTiming(1, { duration }, finished => {
          if (finished && token === generation.value) {
            if (zoomed.value) { zoomed.value = false; scheduleOnRN(onZoom, false); }
            done();
          }
        });
      };
      // 手势被中途取消：能收就收回原尺寸，别把画面留在半放大状态。
      if (cancelled.value) { if (beginClear.value) done(); else reset(120); return; }
      if (exiting.value) { reset(140); return; }
      // 第一次双指（把画面带进清屏）：松手缩回原尺寸，但留在清屏里。
      if (entering.value) { reset(160); return; }
      // 第二次双指（清屏里放大）：停在手指松开时的大小和位置，之后可以拖动。
      if (beginClear.value && scale.value > 1.02) {
        if (!zoomed.value) { zoomed.value = true; scheduleOnRN(onZoom, true); }
        done(); return;
      }
      if (scale.value > 1) { reset(160); return; }
      done();
    },
  });
  function dragHorizontal(translation: number) {
    'worklet';
    if (albumDrag.value) {
      const delta = originX.value + translation + currentPhoto.value * width;
      const edge = currentPhoto.value === 0 && delta > 0 || currentPhoto.value >= photos - 1 && delta < 0;
      photoX.value = -currentPhoto.value * width + Math.max(-width, Math.min(width, delta * (edge ? 0.22 : 1)));
    } else if (!swipeChannels) {
      const next = Math.max(-width, Math.min(0, originX.value + translation));
      if (x.value === 0 && next < 0) scheduleOnRN(onPrepare, true);
      x.value = next;
    }
  }
  const pan = usePanGesture({ enabled: pagingAllowed, activeOffsetX: [-8, 8], failOffsetY: [-11, 11], maxPointers: 1, block: native,
    onActivate: e => {
      'worklet'; if (multi.value || hadMulti.value || cancelled.value) return;
      // 从底部条子起手：拉出缩略图界面，之后这次手势全程跟手，不切频道也不在 feed 里翻图。
      if (canScrub && e.y > scrubZone) { scrubbing.value = true; scheduleOnRN(beginAlbumScrub); return; }
      generation.value++; cancelAnimation(photoX); cancelAnimation(x); owner.value = position; locked.value = false; panning.value = true; albumDrag.value = gallery;
      originX.value = gallery ? photoX.value : x.value;
      panBaseX.value = e.translationX;
      dragHorizontal(0);
      scheduleOnRN(onMotion, true);
    },
    onUpdate: e => {
      'worklet'; if (scrubbing.value) { scheduleOnRN(moveAlbumScrub, e.x); return; }
      if (!panning.value || locked.value || multi.value || hadMulti.value || cancelled.value) return;
      dragHorizontal(e.translationX - panBaseX.value);
    },
    onDeactivate: e => {
      'worklet'; if (scrubbing.value) { scrubbing.value = false; scheduleOnRN(endAlbumScrub); return; }
      if (!panning.value || multi.value || hadMulti.value || cancelled.value) return;
      panning.value = false; locked.value = true; const token = ++generation.value;
      const dragX = e.translationX - panBaseX.value;
      const step = e.canceled ? 0 : swipeStep(dragX, e.velocityX, width);
      if (albumDrag.value) {
        const outside = step < 0 && currentPhoto.value === 0 || step > 0 && currentPhoto.value >= photos - 1;
        if (swipeChannels && step && outside) {
          photoX.value = -currentPhoto.value * width;
          locked.value = false; release(); scheduleOnRN(commitChannel, step, token); return;
        }
        const distance = originX.value + dragX + currentPhoto.value * width;
        const delta = e.canceled ? 0 : albumSwipeStep(distance, e.velocityX, width);
        const next = Math.max(0, Math.min(photos - 1, currentPhoto.value + delta));
        const destination = -next * width;
        const remaining = Math.abs(destination - photoX.value);
        const duration = remaining < 0.5 ? 0 : 55 + 85 * Math.min(1, remaining / Math.max(1, width));
        photoX.value = withTiming(destination, { duration, easing: Easing.out(Easing.quad) }, done => {
          if (token !== generation.value) return; locked.value = false;
          if (done) { currentPhoto.value = next; scheduleOnRN(commitPhoto, next, token); release(); }
        });
      } else if (swipeChannels) {
        locked.value = false; release();
        if (step) scheduleOnRN(commitChannel, step, token);
      } else {
        const step = e.canceled ? 0 : swipeStep(x.value, e.velocityX, width); const target = step > 0 ? -width : 0;
        x.value = withSpring(target, snapSpring(target - x.value, e.velocityX, width), done => {
          if (token !== generation.value) return; locked.value = false;
          if (done) { release(); if (step > 0) scheduleOnRN(commitSide, token); else { scheduleOnRN(onPrepare, false); scheduleOnRN(onMotion, false); } }
        });
      }
    },
    onFinalize: () => { 'worklet'; if (scrubbing.value) { scrubbing.value = false; scheduleOnRN(endAlbumScrub); return; } if (panning.value && !multi.value && !locked.value) { panning.value = false; photoX.value = -currentPhoto.value * width; x.value = 0; release(); scheduleOnRN(onPrepare, false); scheduleOnRN(onMotion, false); } },
  });
  // 放大之后，单指只用来挪画面：横竖都跟手，碰到边缘就停住。
  const panZoom = usePanGesture({ enabled: zoomAllowed, minDistance: 2, maxPointers: 1, block: native,
    onActivate: e => {
      'worklet'; if (multi.value || hadMulti.value || cancelled.value || scale.value <= 1.02) return;
      generation.value++; owner.value = position; panning.value = true; locked.value = false; zoomDragging.value = true;
      cancelAnimation(zoomX); cancelAnimation(zoomY);
      zoomOriginX.value = zoomX.value; zoomOriginY.value = zoomY.value;
      // 双指抬起后手指可能已经移动了很多，这段不能算进拖动，否则松手瞬间画面会跳。
      panBaseX.value = e.translationX; panBaseY.value = e.translationY;
      scheduleOnRN(onMotion, true);
    },
    onUpdate: e => {
      'worklet'; if (!zoomDragging.value || multi.value || cancelled.value) return;
      const next = panClamp(zoomOriginX.value, zoomOriginY.value, e.translationX - panBaseX.value, e.translationY - panBaseY.value, scale.value, width, height);
      zoomX.value = next.x; zoomY.value = next.y;
    },
    onDeactivate: () => { 'worklet'; if (!zoomDragging.value) return; zoomDragging.value = false; panning.value = false; locked.value = false; release(); },
    onFinalize: () => { 'worklet'; if (!zoomDragging.value) return; zoomDragging.value = false; panning.value = false; release(); },
  });
  const double = useTapGesture({ enabled: allowed, numberOfTaps: 2, maxDelay: 240, maxDistance: 10, block: native,
    onActivate: () => { 'worklet'; if (!locked.value && !multi.value && !hadMulti.value && !cancelled.value) scheduleOnRN(onLike); } });
  const single = useTapGesture({ enabled: allowed, maxDuration: 250, maxDistance: 10, block: native,
    onActivate: e => { 'worklet'; if (locked.value || multi.value || hadMulti.value || cancelled.value) return; if (canScrub && e.y > scrubZone) { scheduleOnRN(tapAlbumAt, e.x); return; } scheduleOnRN(onTap); } });
  const hold = useLongPressGesture({ enabled: allowed, minDuration: 450, maxDistance: holdDistance, numberOfPointers: 1, shouldCancelWhenOutside: false, block: native,
    onActivate: e => {
      'worklet'; if (locked.value || multi.value || hadMulti.value || cancelled.value) return;
      owner.value = position; scheduleOnRN(onMotion, true);
      if (e.x < width * 0.25 || e.x > width * 0.75) { boosting.value = true; boostStart.value = e.y; boostTarget.value = false; holdDistance.value = (width + height) * 2; scheduleOnRN(onBoost, true); }
      else scheduleOnRN(onHold);
    },
    onTouchesMove: e => {
      'worklet'; if (!boosting.value || !boostable || multi.value || e.numberOfTouches !== 1) return; const point = e.allTouches[0]; if (!point) return;
      const armed = boostDropTarget(boostStart.value, point.y, height, boostTarget.value);
      if (armed !== boostTarget.value) { boostTarget.value = armed; scheduleOnRN(onBoostTarget, armed); }
    },
    onFinalize: e => {
      'worklet'; if (owner.value !== position || multi.value) return;
      if (boosting.value) {
        const commit = !e.canceled && !cancelled.value && boostable && !hadMulti.value && boostDropTarget(boostStart.value, e.y, height, boostTarget.value);
        boosting.value = false; boostTarget.value = false; holdDistance.value = 10;
        if (commit) scheduleOnRN(onBoostLock, workId); scheduleOnRN(onBoost, false); scheduleOnRN(onBoostTarget, false);
      }
      if (!panning.value && !locked.value) release();
    },
  });
  const taps = useExclusiveGestures(double, single); const singleFinger = useCompetingGestures(pan, panZoom, hold, taps); const gesture = useSimultaneousGestures(pinch, singleFinger);
  const zoomStyle = useAnimatedStyle(() => ({ transform: [{ translateX: zoomX.value }, { translateY: zoomY.value }, { scale: scale.value }] }));
  return <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: 'hidden' }]}><Animated.View style={[StyleSheet.absoluteFill, zoomStyle]}>{config.renderMedia(workId, active)}</Animated.View></View>
    <GestureDetector gesture={gesture}><Animated.View style={StyleSheet.absoluteFill} /></GestureDetector>
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>{config.renderChrome(workId, active, native)}</View>
  </View>;
}

export const FeedPager = forwardRef<PagerHandle, WorkPagerProps>(function FeedPager(config, ref) {
  const renderPage = useCallback((workId: string, position: number, active: boolean, touch: PageTouch) =>
    <FeedPage workId={workId} position={position} active={active} touch={touch} config={config} />, [config]);
  return <SlidingWorkPager ref={ref} ids={config.ids} index={config.index} width={config.width} height={config.height} enabled={config.enabled} frames={config.frames}
    onCommit={config.onCommit} onSettle={config.onSettle} onWaitForFrame={config.onWaitForFrame} onMotion={config.onMotion} renderPage={renderPage} verticalPaging={config.verticalPaging !== false} />;
});
