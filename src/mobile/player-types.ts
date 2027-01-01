import type { ReactNode } from 'react';
import type { PanGesture } from 'react-native-gesture-handler';
import type { SharedValue } from 'react-native-reanimated';

export type PagerHandle = { go: (index: number) => boolean; isMoving: () => boolean };
export type PagerGesture = PanGesture;
export type PageTouch = { native: PagerGesture; phase: SharedValue<number>; owner: SharedValue<number> };
export type WorkPagerProps = {
  ids: string[]; index: number; height: number; width: number; enabled: boolean; gallery: boolean; boostable: boolean;
  photo: number; photos: number; photoX: SharedValue<number>; x: SharedValue<number>;
  frames: SharedValue<Record<string, boolean>>;
  onCommit: (index: number) => void; onPhoto: (index: number) => void; onSide: (side: 'author') => void; onPrepare: (value: boolean) => void;
  onSettle: (id: string) => void;
  onWaitForFrame: (current: string, target: string, direction: -1 | 1) => void;
  onChannelSwipe?: (step: -1 | 1) => void;
  // 底部条子区域：横拖＝临时拉出缩略图界面并一路跟手（手指压着哪张，大图就换到哪张），松手收回 feed；
  // 轻点条子上某一段＝直接在 feed 里跳到那一张，不进浏览页。
  onAlbumScrubStart?: () => void;
  onAlbumScrubMove?: (x: number) => void;
  onAlbumScrubEnd?: () => void;
  onAlbumTapAt?: (x: number) => void;
  // 条子起手区的高度（从页面底边往上算）：跟着文案底边走，文案压低了这块也跟着压低，不会压到文案最后一行。
  scrubZoneHeight?: number;
  // 长文案往下展开时关掉上下翻页，把竖向手势让给文案滚动。
  verticalPaging?: boolean;
  onMotion: (moving: boolean) => void;
  onTap: () => void; onLike: () => void; onHold: () => void; onBoost: (value: boolean) => void; onBoostTarget: (value: boolean) => void; onBoostLock: (id: string) => void; onPinch: (value: boolean) => void;
  clearActive: boolean; onClearEnter: () => void; onClearExit: () => void;
  zoomResetToken: number; onZoom: (value: boolean) => void; zoomPan: boolean;
  renderMedia: (id: string, active: boolean) => ReactNode;
  renderChrome: (id: string, active: boolean, gesture?: PagerGesture) => ReactNode;
};
