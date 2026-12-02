import { useEvent } from 'expo';
import { useVideoPlayer } from 'expo-video';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { AppState } from 'react-native';
import { mediaHeaders } from './douyin';

type MusicProps = {
  enabled: boolean;
  stopMusic: RefObject<(() => void) | null>;
};

function appIsForeground() {
  return AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
}

export function GalleryMusic({ candidates, enabled, stopMusic, onUnavailable }: MusicProps & {
  candidates: string[];
  onUnavailable: () => void;
}) {
  const [index, setIndex] = useState(0);
  const uri = candidates[index];
  if (!uri) return null;
  return <Track key={uri} uri={uri} enabled={enabled} stopMusic={stopMusic} onFailure={() => {
    if (index === candidates.length - 1) onUnavailable();
    setIndex((current) => current === index ? current + 1 : current);
  }} />;
}

function Track({ uri, enabled, stopMusic, onFailure }: MusicProps & { uri: string; onFailure: () => void }) {
  const source = useMemo(() => ({ uri, headers: mediaHeaders }), [uri]);
  // Keep all feed audio in expo-video's audio session. Releasing the last
  // expo-audio player can deactivate the session under the incoming video.
  const player = useVideoPlayer(source, value => {
    value.loop = true;
    value.audioMixingMode = 'mixWithOthers';
    value.staysActiveInBackground = false;
  });
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const [foreground, setForeground] = useState(appIsForeground);
  const wanted = useRef(false);
  const issued = useRef(false);
  const failure = useRef(onFailure);
  failure.current = onFailure;
  const shouldPlay = enabled && foreground;
  const stop = useCallback(() => {
    wanted.current = false;
    if (!issued.current) return;
    issued.current = false;
    player.pause();
  }, [player]);

  useLayoutEffect(() => {
    stopMusic.current = stop;
    return () => {
      stop();
      if (stopMusic.current === stop) stopMusic.current = null;
    };
  }, [stop, stopMusic]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      const next = state === 'active';
      if (!next) stop();
      setForeground(next);
    });
    return () => subscription.remove();
  }, [stop]);

  useLayoutEffect(() => {
    wanted.current = shouldPlay && appIsForeground();
    if (!wanted.current) stop();
  }, [shouldPlay, stop]);

  useLayoutEffect(() => {
    if (!wanted.current || issued.current || !appIsForeground() || status !== 'readyToPlay') return;
    issued.current = true;
    player.play();
  }, [shouldPlay, status, player]);

  useEffect(() => {
    if (!shouldPlay || !wanted.current || status !== 'error') return;
    stop();
    failure.current();
  }, [shouldPlay, status, stop]);

  useEffect(() => {
    if (!shouldPlay) return;
    const timeout = setTimeout(() => {
      if (!wanted.current || player.playing || player.currentTime > 0) return;
      stop();
      failure.current();
    }, 12_000);
    return () => clearTimeout(timeout);
  }, [shouldPlay, player, stop]);

  return null;
}
