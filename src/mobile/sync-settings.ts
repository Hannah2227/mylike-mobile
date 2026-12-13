import { File, Paths } from 'expo-file-system';

// 同步范围：喜欢、收藏，或两者都同步。未选中的那一类保持手机上的原样。
export type SyncScope = 'both' | 'likes' | 'favorites';
export const syncScopes: { key: SyncScope; label: string }[] = [
  { key: 'both', label: '喜欢和收藏' },
  { key: 'likes', label: '只同步喜欢' },
  { key: 'favorites', label: '只同步收藏' },
];

export type SyncSettings = {
  enabled: boolean;
  scope: SyncScope;
  baseUrl: string;
  likesVersion: string;
  favoritesVersion: string;
  lastSyncAt: number;
  lastCollectAt: number;
};

// 首次安装默认只同步喜欢；已有配置文件里的选择不受影响。
const defaults: SyncSettings = { enabled: true, scope: 'likes', baseUrl: '', likesVersion: '', favoritesVersion: '', lastSyncAt: 0, lastCollectAt: 0 };
const fileName = 'mylike-sync.json';
let cache: SyncSettings | null = null;

function settingsFile() {
  return new File(Paths.document, fileName);
}

export async function readSyncSettings(): Promise<SyncSettings> {
  if (cache) return cache;
  try {
    const file = settingsFile();
    if (!file.exists) return (cache = { ...defaults });
    const stored = JSON.parse(await file.text());
    if (!stored || typeof stored !== 'object') return (cache = { ...defaults });
    // 旧版文件没有 scope 字段时按原来“两类都同步”处理，不悄悄改变老用户的习惯。
    const scope: SyncScope = stored.scope === 'likes' || stored.scope === 'favorites' ? stored.scope : 'both';
    return (cache = { ...defaults, ...stored, scope });
  } catch {
    return (cache = { ...defaults });
  }
}

export async function writeSyncSettings(patch: Partial<SyncSettings>): Promise<SyncSettings> {
  const next = { ...(await readSyncSettings()), ...patch };
  cache = next;
  try {
    await settingsFile().write(JSON.stringify(next));
  } catch {
    /* 写失败时下次启动重新探测即可 */
  }
  return next;
}