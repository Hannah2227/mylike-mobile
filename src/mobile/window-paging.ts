// Keep pager positions local after a skip. Only the next two and previous
// one are needed by the pager and the link prefetcher.
export function buildPlaybackWindow(ids: string[], skipped: ReadonlySet<string>, index: number) {
  if (!skipped.size || !ids[index] ||
      (!skipped.has(ids[index - 1]) && !skipped.has(ids[index + 1]) && !skipped.has(ids[index + 2]))) {
    return { ids, index, toQueue: null };
  }
  const positions = [index];
  for (let i = index - 1; i >= 0; i--) {
    if (!skipped.has(ids[i])) { positions.unshift(i); break; }
  }
  const center = positions.length - 1;
  for (let i = index + 1; i < ids.length && positions.length < center + 3; i++) {
    if (!skipped.has(ids[i])) positions.push(i);
  }
  return { ids: positions.map(i => ids[i]), index: center, toQueue: positions };
}

export function windowPages(index: number, count: number) {
  return [index - 1, index, index + 1].filter(value => value >= 0 && value < count);
}
export function windowStep(distance: number, velocity: number, height: number, cancelled = false): -1 | 0 | 1 {
  'worklet';
  if (cancelled || !(height > 0) || !Number.isFinite(distance) || !Number.isFinite(velocity)) return 0;
  const fast = Math.abs(velocity) >= 520;
  if (fast && distance * velocity < 0) return 0;
  if (Math.abs(distance) < height * 0.15 && !(fast && Math.abs(distance) >= 14)) return 0;
  return distance < 0 ? 1 : -1;
}
export function windowDrag(index: number, translation: number, height: number, count: number) {
  'worklet';
  const delta = Math.max(-height, Math.min(height, -translation));
  const edge = index === 0 && delta < 0 || index === count - 1 && delta > 0;
  return index * height + (edge ? Math.sign(delta) * Math.min(64, Math.abs(delta) * 0.18) : delta);
}
export function windowDuration(remaining: number, height: number, changingPage: boolean) {
  'worklet';
  if (Math.abs(remaining) < 0.5) return 0;
  const maxDuration = changingPage ? 40 : 64;
  const distanceRatio = Math.abs(remaining) / Math.max(1, height);
  return Math.max(16, Math.min(maxDuration, distanceRatio * maxDuration));
}

export function galleryStep(index: number, count: number, auto: boolean, hasNext: boolean) {
  if (count < 1) return null;
  if (index + 1 < count) return index + 1;
  if (auto && hasNext) return 'next' as const;
  return count > 1 ? 0 : null;
}

// A delayed gesture stays bound to the original work and direction. A skip
// may change the destination before the first frame arrives.
export function pendingPage(request: { from: string; direction: 1 | -1 } | null,
  ids: readonly string[], index: number, frames: Record<string, boolean>) {
  if (!request || request.from !== ids[index]) return null;
  const page = index + request.direction;
  return ids[page] && frames[ids[page]] ? page : null;
}
