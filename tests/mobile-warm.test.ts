import { equal } from 'node:assert/strict';
import { test } from 'node:test';
import { warmupAllowed } from '../src/mobile/model.ts';

test('移动预热开着时任何网络都预热，关掉时只认 Wi-Fi', () => {
  equal(warmupAllowed(true, true), true);
  equal(warmupAllowed(true, false), true);
  equal(warmupAllowed(false, true), true);
  equal(warmupAllowed(false, false), false);
});