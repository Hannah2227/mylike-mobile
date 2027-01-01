import { deepEqual, equal, rejects, throws } from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { SQLiteDatabase } from 'expo-sqlite';
import { decodeLibrary } from '../src/library-format.ts';
import { duplicateCount, librarySchema, mergeLibrary } from '../src/library-data.ts';
import { accountsSchema, addAccount, readAccounts, selectAccount } from '../src/mobile/accounts-data.ts';
import type { QueryDb } from '../src/mobile/local-data.ts';
import { homeSessionKey, parseSession, shuffled, type Session } from '../src/mobile/model.ts';
import { createStore } from '../src/mobile/store-core.ts';
import { createTransitionWork } from '../src/mobile/transition-work.ts';

const A = '7637322941528689935'; const B = '7637322941528689936'; const C = '7637322941528689937';
const travel = 'a'.repeat(64); const photos = 'b'.repeat(64); const empty = 'c'.repeat(64);
const video = { id: A, title: '海边%_视频', author: '作者甲', kind: 'video', publishedAt: '2026-05-08T10:00:00Z', coverUrl: null };
const album = { ...video, id: B, title: '实况图集', kind: 'live-gallery', publishedAt: '2026-06-08T10:00:00Z' };
const picture = { ...video, id: C, title: '静态图集', author: '作者乙', kind: 'gallery', publishedAt: null };
const likes = () => decodeLibrary(JSON.stringify({ format: 'mylike.library', version: 2, exportedAt: '2026-11-12T04:00:00Z', source: { kind: 'douyin.likes', label: '我的喜欢' }, order: 'desktop-liked', items: [video, album] }));
const favorites = () => decodeLibrary(JSON.stringify({ format: 'mylike.library', version: 3, exportedAt: '2026-11-12T05:00:00Z', source: { kind: 'douyin.favorites', label: '我的收藏' }, order: 'desktop-favorites', items: [video, picture], folders: [
  { id: travel, title: '旅行', workIds: [A] }, { id: photos, title: '摄影', workIds: [A, C] }, { id: empty, title: '空夹', workIds: [] },
] }));

function connect(path = ':memory:', initialize = true) {
  const sqlite = new DatabaseSync(path);
  if (initialize) sqlite.exec(librarySchema);
  type Value = string | number | null;
  const params = (values: unknown[]) => (Array.isArray(values[0]) ? values[0] : values) as Value[];
  const native = {
    execAsync: async (sql: string) => { sqlite.exec(sql); },
    runAsync: async (sql: string, ...values: unknown[]) => sqlite.prepare(sql).run(...params(values)),
    getFirstAsync: async (sql: string, ...values: unknown[]) => { const row = sqlite.prepare(sql).get(...params(values)); return row ? { ...row } : null; },
    getAllAsync: async (sql: string, ...values: unknown[]) => sqlite.prepare(sql).all(...params(values)).map(row => ({ ...row })),
    withExclusiveTransactionAsync: async (action: (tx: unknown) => Promise<void>) => {
      sqlite.exec('BEGIN IMMEDIATE');
      try { await action(native); sqlite.exec('COMMIT'); } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  } as unknown as SQLiteDatabase;
  const store = createStore({ open: async () => native, mergeLibrary, countDuplicates: duplicateCount });
  return { sqlite, native, store, query: native as unknown as QueryDb };
}

async function* pieces(text: string, size = 1) {
  const bytes = Buffer.from(text);
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}

test('streamed desktop exports preserve UTF-8, escaping, duplicate IDs and folder membership across chunks', async () => {
  const db = connect();
  try {
    const title = '😀中文\\",[]{}';
    const file = JSON.stringify({ format: 'mylike.library', version: 3, exportedAt: '2026-11-12T05:00:00Z',
      source: { kind: 'douyin.favorites', label: title }, order: 'desktop-favorites',
      items: [{ ...video, title }, album, video], folders: [
        { id: empty, title, workIds: [] }, { id: travel, title, workIds: [...Array(402).fill(A), B] },
      ] });
    for (const size of [1, 2, 7, 256 * 1024]) {
      equal(await db.store.importFile(pieces(file, size), async summary => {
        equal(summary.count, 2); equal(summary.folders, 2); equal(summary.added, size === 1 ? 2 : 0);
        return true;
      }), true);
    }
    equal((await db.store.work(A))?.title, title);
    deepEqual(await db.store.queueIds({ source: 'favorites', folderId: travel }), [B, A]);
    const broken = file.replace('"' + B + '"]}', '"' + C + '"]}');
    await rejects(db.store.importFile(pieces(broken, 32), async () => true));
  } finally { db.sqlite.close(); }
});

async function* desktopLikes(count: number, truncated = false) {
  yield Buffer.from('{"format":"mylike.library","version":2,"exportedAt":"2026-11-12T04:00:00Z","source":{"kind":"douyin.likes","label":"测试"},"order":"desktop-liked","items":[');
  for (let i = 0; i < count; i += 500) {
    const works = Array.from({ length: Math.min(500, count - i) }, (_, j) => JSON.stringify({
      ...video, id: String(7600000000000000000n + BigInt(i + j)), coverUrl: 'https://p.douyinpic.com/' + 'a'.repeat(240),
    }));
    yield Buffer.from((i ? ',' : '') + works.join(','));
  }
  if (!truncated) yield Buffer.from(']}\n');
}

test('cancelled or truncated imports roll back even after multiple SQL batches', async () => {
  const db = connect();
  try {
    await db.store.importCollection(likes());
    await rejects(db.store.importFile(desktopLikes(501, true), async () => true));
    async function* interrupted() {
      yield* desktopLikes(501, true);
      throw new Error('cancel');
    }
    await rejects(db.store.importFile(interrupted(), async () => true), /cancel/);
    equal(await db.store.importFile(desktopLikes(501), async () => false), false);
    deepEqual(await db.store.queueIds({ source: 'all' }), [A, B]);
  } finally { db.sqlite.close(); }
});

test('desktop favorites stream a single large folder without loading its entire ID list', async () => {
  const db = connect();
  const count = process.env.MYLIKE_STRESS ? 320000 : 1201;
  async function* favoritesFile() {
    let header = true;
    for await (const chunk of desktopLikes(count, true)) {
      if (header) {
        yield Buffer.from(chunk.toString().replace('"version":2', '"version":3')
          .replace('douyin.likes', 'douyin.favorites').replace('desktop-liked', 'desktop-favorites'));
        header = false;
      } else yield chunk;
    }
    yield Buffer.from('],"folders":[{"id":"' + travel + '","title":"全量","workIds":[');
    for (let i = 0; i < count; i += 500) {
      const ids = Array.from({ length: Math.min(count - i, 500) }, (_, j) => '"' + (7600000000000000000n + BigInt(i + j)) + '"');
      yield Buffer.from((i ? ',' : '') + ids.join(','));
    }
    yield Buffer.from(']}]}');
  }
  try {
    equal(await db.store.importFile(favoritesFile(), async preview => preview.count === count && preview.folders === 1), true);
    const result = await db.store.page({ source: 'favorites', folderId: travel });
    equal(result.total, count);
    equal(result.items[0].id, String(7600000000000000000n + BigInt(count - 1)));
  } finally { db.sqlite.close(); }
});

test('full desktop export, ordered paging and bookmark restore', async () => {
  const db = connect();
  const count = process.env.MYLIKE_STRESS ? 320000 : 1201;
  try {
    equal(await db.store.importFile(desktopLikes(count), async summary => summary.added === count), true);
    const ids = await db.store.queueIds({ source: 'all' });
    equal(ids.length, count);
    const last = (await db.store.page({ source: 'likes' }, count - 1)).items[0];
    equal(last.sourceOrder, count - 1);
    equal(last.id, ids[count - 1]);
    await db.store.writeBookmarkQueue('full', { ids, index: count - 1, mode: 'ordered', point: null });
    equal(parseSession(await db.store.readBookmark('full'))?.index, count - 1);
  } finally { db.sqlite.close(); }
});

test('desktop v2/v3 decoding, actual SQL import, source duplicates, folders and search filters work together', async () => {
  const db = connect(); const { store } = db;
  try {
    await store.importCollection(likes()); equal(await store.duplicateCount(likes()), 2); equal(await store.duplicateCount(favorites()), 0);
    await store.importCollection(favorites()); deepEqual(await store.counts(), { all: 3, likes: 2, favorites: 2 });
    // 「全部」按抖音真实顺序：喜欢清单的名次在前（A=0、B=1），收藏没有名次，垫在最后。
    deepEqual(await store.queueIds({ source: 'all' }), [A, B, C]);
    deepEqual(await store.queueIds({ source: 'all', search: '%' }), [A]);
    deepEqual(await store.queueIds({ source: 'all', search: '作者乙' }), [C]);
    deepEqual(await store.queueIds({ source: 'all', filter: 'gallery' }), [B, C]);
    deepEqual(await store.queueIds({ source: 'all', period: { year: 2026, month: 5 } }), [A]);
    deepEqual(await store.queueIds({ source: 'all', period: { year: 2026 } }), [A, B]);
    deepEqual(await store.queueIds({ source: 'all', period: 'unknown' }), [C]);
    deepEqual(await store.queueIds({ source: 'favorites', folderId: travel }), [A]);
    equal((await store.folders()).find(folder => folder.id === empty)?.count, 0);
    deepEqual((await store.groups(A)).sort(), [travel, photos].sort());
    await store.mark(A, 'liked', false); await store.mark(A, 'saved', false);
    await store.editFolder(travel, '本机改名'); await store.editFolder(photos, null);
    await store.importCollection(likes()); await store.importCollection(favorites());
    equal(await store.duplicateCount(favorites()), 2); equal((await store.work(A))?.liked, false); equal((await store.work(A))?.saved, false);
    equal((await store.folders()).find(folder => folder.id === travel)?.title, '本机改名');
    equal((await store.folders()).some(folder => folder.id === photos), false);
    deepEqual(await store.queueIds({ source: 'favorites', folderId: 'unfiled' }), [C]);
    throws(() => decodeLibrary('{broken json'), /./); deepEqual(await store.counts(), { all: 3, likes: 1, favorites: 1 });
  } finally { db.sqlite.close(); }
});

test('failed imports roll back works, source relationships and folders, and a subsequent retry succeeds', async () => {
  const db = connect();
  try {
    await db.store.importCollection(likes());
    db.sqlite.exec(`CREATE TRIGGER fail_import BEFORE INSERT ON library_folder_works WHEN NEW.work_id='${C}' BEGIN SELECT RAISE(ABORT,'simulated disk failure'); END;`);
    await rejects(db.store.importCollection(favorites()), /simulated disk failure/);
    deepEqual(await db.store.counts(), { all: 2, likes: 2, favorites: 0 });
    deepEqual(await db.store.folders(), []); equal(await db.store.work(C), null); equal(await db.store.duplicateCount(favorites()), 0);
    db.sqlite.exec('DROP TRIGGER fail_import'); await db.store.importCollection(favorites());
    deepEqual(await db.store.counts(), { all: 3, likes: 2, favorites: 2 });
  } finally { db.sqlite.close(); }
});

test('live video covers refresh library rows without adding works or replacing a cover with an invalid URL', async () => {
  const db = connect();
  const url = 'https://p3.douyinpic.com/current.webp?signature=a%2Fb';
  try {
    await db.store.importCollection(likes());
    const revisions: number[] = [];
    const unsubscribe = db.store.subscribeCovers(() => revisions.push(db.store.coverRevision()));
    await db.store.updateCover(A, url);
    equal((await db.store.page({ source: 'likes' })).items.find(item => item.id === A)?.coverUrl, url);
    equal(db.store.coverRevision(), 1);
    await db.store.updateCover(A, url);
    await db.store.updateCover(A, 'https://other.test/cover.jpg');
    await db.store.updateCover(C, url);
    equal((await db.store.work(A))?.coverUrl, url);
    equal(await db.store.work(C), null);
    equal(db.store.coverRevision(), 1);
    deepEqual(revisions, [1]);
    unsubscribe();
    const next = 'https://p3.douyinpic.com/current.webp?signature=fresh';
    await db.store.updateCover(A, next);
    equal((await db.store.page({ source: 'all' })).items.find(item => item.id === A)?.coverUrl, next);
    deepEqual(revisions, [1]);
  } finally { db.sqlite.close(); }
});

test('the All channel saves its prepared queue without replacing Recommendation or Likes', async () => {
  const db = connect(); const { store } = db;
  const recommendation = homeSessionKey('recommendation'); const all = homeSessionKey('all'); const liked = homeSessionKey('likes');
  try {
    await store.importCollection(likes()); await store.importCollection(favorites());
    equal(await store.readBookmark(all), null);
    await store.writeBookmarkQueue(recommendation, { ids: [A, B, C], index: 1, mode: 'shuffle', point: { kind: 'gallery', value: 2 } });
    await store.writeBookmarkQueue(liked, { ids: [B, A], index: 0, mode: 'ordered', point: null });
    const filtered = await store.queueIds({ source: 'all', filter: 'gallery' });
    await store.writeBookmarkQueue(all, { ids: filtered, index: 0, mode: 'shuffle', point: null });
    deepEqual(parseSession(await store.readBookmark(all))?.ids, [B, C]);
    deepEqual(parseSession(await store.readBookmark(recommendation)), { ids: [A, B, C], index: 1, mode: 'shuffle', point: { kind: 'gallery', value: 2 } });
    deepEqual(parseSession(await store.readBookmark(liked))?.ids, [B, A]);
  } finally { db.sqlite.close(); }
});

test('large imports cross SQL batch boundaries and random playback uses the complete filtered queue', async () => {
  const db = connect();
  try {
    const file = decodeLibrary(JSON.stringify({ format: 'mylike.library', version: 2, exportedAt: '2026-11-12T04:00:00Z', source: { kind: 'douyin.likes', label: '批量' }, order: 'desktop-liked', items: Array.from({ length: 405 }, (_, index) => ({ ...video, id: String(7637322941528689935n + BigInt(index)) })) }));
    await db.store.importCollection(file); equal(await db.store.duplicateCount(file), 405);
    equal((await db.store.page({ source: 'all' })).items.length, 60);
    const ids = await db.store.queueIds({ source: 'likes', period: { year: 2026, month: 5 } }); equal(ids.length, 405);
    const random = shuffled(ids, ids[0], () => 0.5); equal(random.length, 405); deepEqual([...random].sort(), [...ids].sort());
    await db.store.importCollection(file); deepEqual(await db.store.counts(), { all: 405, likes: 405, favorites: 0 });
  } finally { db.sqlite.close(); }
});

test('real disk reopening preserves accounts, local overrides, video/gallery progress and continuation', async () => {
  const root = resolve('dist/regression-tests'); mkdirSync(root, { recursive: true }); const directory = mkdtempSync(join(root, 'reopen-'));
  const active = new Set<ReturnType<typeof connect>>();
  const open = (name: string) => { const db = connect(join(directory, name)); active.add(db); return db; };
  const close = (db: ReturnType<typeof connect>) => { db.sqlite.close(); active.delete(db); };
  try {
    let registry = open('mylike-accounts.db'); registry.sqlite.exec(accountsSchema);
    equal((await readAccounts(registry.query)).active.database, 'mylike-mobile.db');
    const account = await addAccount(registry.query, 'B', 'second-account'); await selectAccount(registry.query, account.id);
    let a = open('mylike-mobile.db'); let b = open(account.database);
    await a.store.importCollection(likes()); await a.store.importCollection(favorites()); await b.store.importCollection(likes());
    await a.store.mark(A, 'liked', false); await a.store.mark(A, 'saved', false);
    const folder = await a.store.createFolder('本机夹'); await a.store.assignGroups(C, [folder]);
    await a.store.writeState('preferences', { auto: true, rate: 1.5, clear: false }); await a.store.addSearch('A 的搜索');
    const gallery: Session = { ids: [B, A, C], index: 0, mode: 'shuffle', point: { kind: 'gallery', value: 2 } };
    await a.store.writeBookmarkQueue('home:all', gallery);
    await a.store.visit('watch-a', B, gallery.point!, { session: gallery, scope: { source: 'all' }, title: '推荐' });
    await a.store.updateWatchPoint('watch-a', B, { kind: 'gallery', value: 3 });
    await a.store.writeBookmarkPoint('home:all', B, { kind: 'gallery', value: 3 });
    const videoSession: Session = { ids: [A, B], index: 0, mode: 'ordered', point: { kind: 'video', value: 12.5 } };
    await b.store.writeBookmarkQueue('home:likes', videoSession);
    close(a); close(b); close(registry);
    registry = open('mylike-accounts.db'); equal((await readAccounts(registry.query)).active.id, account.id);
    a = open('mylike-mobile.db'); b = open(account.database);
    deepEqual(await a.store.counts(), { all: 3, likes: 1, favorites: 1 }); deepEqual(await b.store.counts(), { all: 2, likes: 2, favorites: 0 });
    deepEqual(await a.store.groups(C), [folder]); equal((await a.store.folders()).find(row => row.id === folder)?.title, '本机夹');
    deepEqual(parseSession(await a.store.readBookmark('home:all'))?.point, { kind: 'gallery', value: 3 });
    deepEqual(parseSession(await b.store.readBookmark('home:likes'))?.point, { kind: 'video', value: 12.5 });
    deepEqual((await a.store.continuation())?.session.point, { kind: 'gallery', value: 3 }); equal(await b.store.continuation(), null);
    equal(JSON.parse((await a.store.readState('preferences'))!).rate, 1.5); equal((await a.store.searches())[0], 'A 的搜索'); deepEqual(await b.store.searches(), []);
    await a.store.importCollection(favorites()); equal((await a.store.work(A))?.saved, false); deepEqual(await a.store.groups(C), [folder]);
    await b.store.clearLibrary(); deepEqual(await a.store.counts(), { all: 3, likes: 1, favorites: 1 });
  } finally {
    for (const db of active) db.sqlite.close();
    // Only generated files in this test's newly created directory; no recursive removal.
    for (const name of readdirSync(directory)) unlinkSync(join(directory, name)); rmdirSync(directory);
  }
});

test('settle-deferred progress reaches history and continuation before reads, in the original account only', async () => {
  const a = connect(); const b = connect();
  const writes = createTransitionWork(() => { throw new Error('unexpected database failure'); });
  try {
    await a.store.importCollection(likes()); await b.store.importCollection(likes());
    const session: Session = { ids: [A, B], index: 0, mode: 'ordered', point: { kind: 'video', value: 1 } };
    await a.store.writeBookmarkQueue('home:all', session);
    await a.store.visit('swipe-a', A, session.point, { session, scope: { source: 'all' }, title: '推荐' });
    const { updateWatchPoint, writeBookmarkPoint, visit } = a.store;
    writes.hold(true);
    writes.enqueue(() => updateWatchPoint('swipe-a', A, { kind: 'video', value: 3 }), 'A');
    writes.enqueue(() => visit('swipe-a', B, { kind: 'gallery', value: 0 }));
    writes.enqueue(() => updateWatchPoint('swipe-a', A, { kind: 'video', value: 4 }), 'A');
    writes.enqueue(() => updateWatchPoint('swipe-a', B, { kind: 'gallery', value: 2 }), 'B');
    writes.enqueue(() => writeBookmarkPoint('home:all', B, { kind: 'gallery', value: 2 }), 'bookmark');
    equal((await a.store.continuation())?.session.index, 0);
    writes.hold(false);
    // No flush await: these reads must already observe the complete store queue.
    const resumed = await a.store.continuation();
    equal(resumed?.session.index, 1); deepEqual(resumed?.session.point, { kind: 'gallery', value: 2 });
    deepEqual(parseSession(await a.store.readBookmark('home:all'))?.point, { kind: 'gallery', value: 2 });
    equal((await a.store.history()).find(row => row.id === A)?.pointValue, 4);
    equal(await b.store.continuation(), null); deepEqual(await b.store.history(), []);
  } finally { await writes.flush(); a.sqlite.close(); b.sqlite.close(); }
});

test('opening the released v1 database keeps its works and old bookmark without guessing like membership', async () => {
  const db = connect(':memory:', false);
  try {
    db.sqlite.exec(`CREATE TABLE library_works(id TEXT PRIMARY KEY NOT NULL,title TEXT NOT NULL,author TEXT NOT NULL,published_at INTEGER,kind TEXT NOT NULL,cover_url TEXT,source_order INTEGER,source_label TEXT NOT NULL,exported_at INTEGER NOT NULL);
      CREATE TABLE review_bookmark(singleton INTEGER PRIMARY KEY CHECK(singleton=1),queue TEXT NOT NULL,work_id TEXT NOT NULL,point_kind TEXT,point_value REAL);`);
    db.sqlite.prepare('INSERT INTO library_works VALUES(?,?,?,?,?,?,?,?,?)').run(A, '旧内容', '原作者', null, 'video', null, 0, '原清单', 1);
    db.sqlite.prepare('INSERT INTO review_bookmark VALUES(1,?,?,?,?)').run(JSON.stringify({ ids: [A], mode: 'ordered' }), A, 'video', 12.75);
    const bookmark = db.sqlite.prepare('SELECT * FROM review_bookmark').get();
    db.sqlite.exec(librarySchema); deepEqual(await db.store.counts(), { all: 1, likes: 0, favorites: 0 });
    deepEqual(await db.store.queueIds({ source: 'all' }), [A]); equal((await db.store.work(A))?.title, '旧内容');
    equal(await db.store.readBookmark('home:all'), null); equal(await db.store.continuation(), null);
    deepEqual(db.sqlite.prepare('SELECT * FROM review_bookmark').get(), bookmark);
    await db.store.importCollection(likes()); deepEqual(await db.store.counts(), { all: 2, likes: 2, favorites: 0 });
    deepEqual(db.sqlite.prepare('SELECT * FROM review_bookmark').get(), bookmark);
  } finally { db.sqlite.close(); }
});

test('clearing cache or the library discards delayed media writes and preserves other accounts', async () => {
  const a = connect(), b = connect();
  const expiry = Date.now() + 60000;
  const value = { id: A, candidates: ['https://example.com/clip'] } as never;
  try {
    for (const { store } of [a, b]) {
      await store.importCollection(likes());
      await store.writeMedia(A, value, expiry);
      equal(await store.mediaBytes() > 0, true);
    }
    const before = a.store.mediaGeneration();
    await a.store.clearMedia();
    await a.store.writeMedia(A, value, expiry, before);
    equal(await a.store.mediaBytes(), 0);
    equal((await a.store.counts()).all, 2);
    const generation = a.store.mediaGeneration();
    await a.store.writeMedia(A, value, expiry);
    await a.store.clearLibrary();
    await a.store.writeMedia(A, value, expiry, generation);
    equal(await a.store.mediaBytes(), 0);
    equal(await a.store.readMedia(A), null);
    deepEqual(await b.store.readMedia(A), value);
  } finally { a.sqlite.close(); b.sqlite.close(); }
});
