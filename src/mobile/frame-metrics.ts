export function createFrameProbe(now: () => number, report: (value: { prepared: boolean; afterSelectionMs: number }) => void) {
  let selected: number | null = null; let decoded: number | null = null; let reported = false;
  function emit() {
    if (selected === null || decoded === null || reported) return;
    reported = true; report({ prepared: decoded <= selected, afterSelectionMs: Math.max(0, Math.round(decoded - selected)) });
  }
  return {
    select() { if (selected !== null) return; selected = now(); emit(); },
    frame() { decoded ??= now(); emit(); },
  };
}

type EarlyStall = { atSeconds: number; durationMs: number; bufferedAheadSeconds: number | null; buffering: boolean };

export function createEarlyStallProbe(now: () => number, report: (value: EarlyStall) => void) {
  let startedAt: number | null = null;
  let stall: (Omit<EarlyStall, 'durationMs'> & { startedAt: number }) | null = null;
  return {
    advance() { startedAt ??= now(); },
    interrupt(seconds: number, bufferedPosition: number, buffering: boolean) {
      if (startedAt === null || now() - startedAt > 5000) return;
      if (stall) { stall.buffering ||= buffering; return; }
      stall = { startedAt: now(), atSeconds: Math.round(seconds * 100) / 100, buffering,
        bufferedAheadSeconds: bufferedPosition >= 0 ? Math.round(Math.max(0, bufferedPosition - seconds) * 100) / 100 : null };
    },
    resume() {
      if (!stall) return;
      const { startedAt: pauseAt, ...value } = stall;
      stall = null;
      const durationMs = now() - pauseAt;
      if (durationMs >= 120) report({ ...value, durationMs });
    },
    reset() { startedAt = null; stall = null; },
  };
}
