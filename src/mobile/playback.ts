type Player = {
  status: string;
  muted: boolean;
  loop: boolean;
  playbackRate: number;
  currentTime: number;
  duration: number;
  play(): void;
  pause(): void;
};

type Selection = { id: string; playing: boolean; rate: number; loop: boolean };
type Entry = {
  player: Player;
  position: { current: number };
  checkpoint(seconds: number, duration: number): void;
  started: boolean;
  ended: boolean;
};

// Native players are prepared by their slots. Only the feed's committed
// selection can start one, and every native event is scoped to that instance.
export function createFeedPlayback() {
  const players = new Map<string, Entry>();
  let selection: Selection | null = null;
  let owner: Entry | undefined;
  let finished: Entry | undefined;

  function stop() {
    const previous = owner;
    if (!previous) return;
    owner = undefined;
    const { player, position, checkpoint } = previous;
    player.pause();
    player.muted = true;
    if (Number.isFinite(player.currentTime)) position.current = player.currentTime;
    checkpoint(position.current, player.duration);
  }

  function reconcile() {
    const target = selection?.playing ? players.get(selection.id) : undefined;
    if (target !== owner) stop();
    if (!target || !selection || target === finished) return;

    const { player, position } = target;
    if (owner === target) {
      if (player.loop !== selection.loop) player.loop = selection.loop;
      if (player.playbackRate !== selection.rate) player.playbackRate = selection.rate;
      return;
    }
    if (player.status !== 'readyToPlay') return;
    // A cold source may become ready just before its duration is available.
    if (!target.started && position.current > 0 && !(player.duration > 0)) return;
    if (target.ended) {
      position.current = 0;
      player.currentTime = 0;
      target.ended = false;
    } else if (!target.started && position.current > 0) {
      const resume = resumeSeekTarget(position.current, player.currentTime, player.duration);
      if (resume !== null) player.currentTime = resume;
    }

    owner = target;
    target.started = true;
    if (player.loop !== selection.loop) player.loop = selection.loop;
    player.muted = false;
    player.play();
    // Changing the rate can itself start AVPlayer. Do it only for the owner.
    if (player.playbackRate !== selection.rate) player.playbackRate = selection.rate;
  }

  return {
    select(value: Selection | null) {
      if (selection?.id !== value?.id || selection?.playing !== value?.playing) finished = undefined;
      selection = value;
      reconcile();
    },
    register(id: string, player: Player, position: Entry['position'], checkpoint: Entry['checkpoint']) {
      const old = players.get(id);
      if (old && old === owner) stop();
      if (old && old === finished) finished = undefined;
      const entry: Entry = { player, position, checkpoint, started: false, ended: false };
      players.set(id, entry);
      reconcile();
      return () => {
        if (players.get(id) !== entry) return;
        if (owner === entry) stop();
        if (finished === entry) finished = undefined;
        players.delete(id);
      };
    },
    ready(id: string, player: Player) {
      if (!owner && selection?.id === id && players.get(id)?.player === player) reconcile();
    },
    owns(player: Player) { return owner?.player === player; },
    looping() { return Boolean(selection?.loop); },
    // 片尾翻不出去时（手势没落定、列表末尾、邻页首帧没来）原地重播，别把画面钉在暂停态。
    replay(id: string) {
      const entry = players.get(id);
      if (!entry || selection?.id !== id || !selection.playing) return false;
      const { player, position } = entry;
      if (owner && owner !== entry) stop();
      if (finished === entry) finished = undefined;
      entry.ended = false; entry.started = true;
      position.current = 0;
      player.currentTime = 0;
      if (player.loop !== selection.loop) player.loop = selection.loop;
      owner = entry;
      player.muted = false;
      player.play();
      if (player.playbackRate !== selection.rate) player.playbackRate = selection.rate;
      return true;
    },
    seek(id: string, seconds: number) {
      const entry = players.get(id);
      if (!entry || selection?.id !== id || !Number.isFinite(seconds)) return;
      const { player, position, checkpoint } = entry;
      const limit = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : seconds;
      const target = Math.max(0, Math.min(limit, seconds));
      player.currentTime = target;
      position.current = target;
      entry.ended = false;
      if (finished === entry) finished = undefined;
      checkpoint(target, player.duration);
    },
    end(player: Player) {
      if (!owner || owner.player !== player || selection?.loop) return false;
      owner.ended = true;
      finished = owner;
      stop();
      return true;
    },
  };
}

export type FeedPlayback = ReturnType<typeof createFeedPlayback>;

// Avoid a redundant seek when a prepared item is already near its bookmark.
export function resumeSeekTarget(saved: number, current: number, duration: number): number | null {
  const wanted = Number.isFinite(saved) ? Math.max(0, saved) : 0;
  const total = Number.isFinite(duration) && duration > 0 ? duration : 0;
  // 上次正好停在片尾（或记录比时长还长）：从 0 重新开始，否则一进来就“播完”，
  // 看上去像播放失败，还会立刻被自动连播翻走。
  if (total > 0 && wanted >= total - 1) return current > 0.5 ? 0 : null;
  const target = total > 0 ? Math.min(wanted, Math.max(0, total - 0.05)) : wanted;
  if (total > 0 && current >= total - 0.005) return target;
  return Number.isFinite(current) && Math.abs(current - target) <= 0.12 ? null : target;
}

export function hasPreloadHeadroom(seconds: number, bufferedPosition: number, duration: number, rate: number) {
  if (!(seconds > 0)) return false;
  const remaining = duration > seconds ? duration - seconds : Infinity;
  return Number.isFinite(bufferedPosition) && bufferedPosition - seconds >= Math.min(rate, remaining) - 0.05;
}
