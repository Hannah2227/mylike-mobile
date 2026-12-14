import { decodeLibrary } from '../library-format';
import type { MobileStore } from './store';
import { discover, downloadExport, fetchManifest, requestCollect } from './sync-client';
import { readSyncSettings, writeSyncSettings, type SyncScope } from './sync-settings';

export type SyncOutcome = {
  status: 'synced' | 'current' | 'offline' | 'error';
  detail: string;
  likes?: number;
  favorites?: number;
};

const COLLECT_INTERVAL = 6 * 60 * 60 * 1000;

// 只比对本次选中的那一类清单，没选中的那份保持手机上的现状不动。
export function sourcesFor(scope: SyncScope): ('likes' | 'favorites')[] {
  return scope === 'likes' ? ['likes'] : scope === 'favorites' ? ['favorites'] : ['likes', 'favorites'];
}

export async function syncLibrary(store: MobileStore): Promise<SyncOutcome> {
  const settings = await readSyncSettings();
  const baseUrl = await discover(settings.baseUrl);
  if (!baseUrl) return { status: 'offline', detail: '没找到同一 Wi-Fi 下的电脑' };
  if (baseUrl !== settings.baseUrl) await writeSyncSettings({ baseUrl });

  const manifest = await fetchManifest(baseUrl).catch(() => null);
  if (!manifest || manifest.format !== 'mylike.sync') return { status: 'error', detail: '电脑端清单服务没有响应' };

  const counts: Record<'likes' | 'favorites', number> = { likes: manifest.likes.count, favorites: manifest.favorites.count };
  let synced = false;

  for (const source of sourcesFor(settings.scope)) {
    const section = manifest[source];
    const version = section?.sha256 || `${section?.count ?? 0}`;
    const known = source === 'likes' ? settings.likesVersion : settings.favoritesVersion;
    // 电脑端给出的分片指纹没变就跳过下载；老版本服务没有 sha256 时退回按条数比对。
    if (version === known) continue;

    if (!section || section.count === 0) {
      await store.clearCollection(source);
      counts[source] = 0;
      await writeSyncSettings(source === 'likes' ? { likesVersion: version } : { favoritesVersion: version });
      synced = true;
      continue;
    }
    const file = decodeLibrary(await downloadExport(baseUrl, source));
    await store.mirrorCollection(file);
    counts[source] = file.works.length;
    await writeSyncSettings(source === 'likes' ? { likesVersion: version } : { favoritesVersion: version });
    synced = true;
  }

  if (synced) await writeSyncSettings({ lastSyncAt: Date.now() });

  // 电脑端采集节奏与同步范围无关：手机上看到新内容仍要电脑去采集。
  const serverRun = manifest.collect?.lastRunAt ? Date.parse(manifest.collect.lastRunAt) : 0;
  const current = await readSyncSettings();
  const lastCollect = Math.max(Number.isFinite(serverRun) ? serverRun : 0, current.lastCollectAt);
  if (Date.now() - lastCollect > COLLECT_INTERVAL) {
    await writeSyncSettings({ lastCollectAt: Date.now() });
    requestCollect(baseUrl);
  }

  return synced
    ? { status: 'synced', detail: summary(settings.scope, counts, true), likes: counts.likes, favorites: counts.favorites }
    : { status: 'current', detail: summary(settings.scope, counts, false), likes: counts.likes, favorites: counts.favorites };
}

function summary(scope: SyncScope, counts: Record<'likes' | 'favorites', number>, synced: boolean) {
  const parts = sourcesFor(scope).map(source => `${counts[source]} 条${source === 'likes' ? '喜欢' : '收藏'}`);
  return synced ? `已同步 ${parts.join('、')}` : `清单已是最新（${parts.join('、')}）`;
}

export function scopeHint(scope: SyncScope) {
  return scope === 'likes' ? '只跟进喜欢，收藏保持手机现状' : scope === 'favorites' ? '只跟进收藏，喜欢保持手机现状' : '喜欢和收藏都以电脑为准';
}