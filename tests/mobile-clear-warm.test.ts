import { equal } from 'node:assert/strict';
import { test } from 'node:test';
import { panClamp, pinchClearIntent } from '../src/mobile/pinch.ts';
import { warmupAllowed } from '../src/mobile/model.ts';

test('双指张开进入清屏，双指捏合退出清屏，中间地带不动作', () => {
  // 没有清屏时：只有明显张开才进入，轻微抖动不算。
  equal(pinchClearIntent(1, false), 0);
  equal(pinchClearIntent(1.1, false), 0);
  equal(pinchClearIntent(1.16, false), 1);
  equal(pinchClearIntent(1.4, false), 1);
  // 已经在清屏时：只有明显捏合才退出。
  equal(pinchClearIntent(1, true), 0);
  equal(pinchClearIntent(0.9, true), 0);
  equal(pinchClearIntent(0.86, true), -1);
  equal(pinchClearIntent(0.6, true), -1);
  // 异常值不触发。
  equal(pinchClearIntent(Number.NaN, false), 0);
  equal(pinchClearIntent(0, true), 0);
});

test('放大后单指拖动跟着走，拖到边界停住', () => {
  // 400×800 的画面放大 2 倍：横向还剩 ±200、纵向还剩 ±400 的余量。
  equal(panClamp(0, 0, 50, 80, 2, 400, 800).x, 50);
  equal(panClamp(0, 0, 50, 80, 2, 400, 800).y, 80);
  equal(panClamp(0, 0, 999, 999, 2, 400, 800).x, 200);
  equal(panClamp(0, 0, 999, 999, 2, 400, 800).y, 400);
  equal(panClamp(0, 0, -999, -999, 2, 400, 800).x, -200);
  // 已经在边上再往里拖，不会越界。
  equal(panClamp(200, 400, 30, 30, 2, 400, 800).x, 200);
  // 没放大就没有可拖的余量。
  equal(panClamp(0, 0, 60, 60, 1, 400, 800).x, 0);
  equal(panClamp(0, 0, 60, 60, 1, 400, 800).y, 0);
  // 异常值不把画面甩飞。
  equal(panClamp(Number.NaN, 0, 10, 10, 2, 400, 800).x, 0);
});

test('移动预热开着时任何网络都预热，关掉时只认 Wi-Fi', () => {
  equal(warmupAllowed(true, true), true);
  equal(warmupAllowed(true, false), true);
  equal(warmupAllowed(false, true), true);
  equal(warmupAllowed(false, false), false);
});