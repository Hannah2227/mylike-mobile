import type { SQLiteDatabase } from 'expo-sqlite';
import { mergeBatch } from './library-data.ts';
import { decodeHeader, decodeWork, type LibraryHeader, type LibraryImport } from './library-format.ts';

type Summary = LibraryHeader & { count: number; added: number; folders: number };
type Input = AsyncIterable<Uint8Array>;
const invalid = () => new Error('清单不完整或格式有误，请使用桌面端重新导出的文件。');

// Hermes versions differ in support for streaming TextDecoder. Carry at most
// three bytes so each decode receives complete UTF-8 characters.
async function* decoded(input: Input) {
  const decoder = new TextDecoder();
  let tail = new Uint8Array(0);
  for await (const bytes of input) {
    if (!bytes.length) continue;
    let data = bytes;
    if (tail.length) {
      data = new Uint8Array(tail.length + bytes.length);
      data.set(tail);
      data.set(bytes, tail.length);
    }
    let end = data.length - 1;
    while (end > 0 && (data[end] & 0xc0) === 0x80) end--;
    const lead = data[end];
    const length = lead < 128 ? 1 : lead < 224 ? 2 : lead < 240 ? 3 : 4;
    if (data.length - end >= length) end = data.length;
    tail = data.slice(end);
    if (end) yield decoder.decode(data.subarray(0, end));
  }
  if (tail.length) throw invalid();
}

// The desktop writer emits header, items, then folders with workIds.
// Split only at array boundaries and array commas, never inside a JSON
// string or object. JSON.parse handles escaping and validates each record.
function createScanner() {
  let quoted = false, escaped = false, depth = 0, pending = '';
  const arrays: number[] = [];
  function* scan(chunk: string) {
    let start = 0;
    const tokens = /["\\{}\[\],]/g;
    if (escaped && chunk.length) { tokens.lastIndex = 1; escaped = false; }
    for (let match; (match = tokens.exec(chunk));) {
      const token = match[0];
      if (token === '"') { quoted = !quoted; continue; }
      if (quoted) {
        if (token === '\\') escaped = ++tokens.lastIndex > chunk.length;
        continue;
      }
      if (token === '{') { depth++; continue; }
      if (token === '}') { depth--; continue; }
      if (token === '[') arrays.push(depth);
      else if (token === ']') { if (arrays.pop() !== depth) throw invalid(); }
      else if (token !== ',' || depth !== arrays[arrays.length - 1]) continue;
      yield { text: pending + chunk.slice(start, match.index), token };
      pending = '';
      start = tokens.lastIndex;
    }
    pending += chunk.slice(start);
    if (pending.length > 4 * 1024 * 1024) throw invalid();
  }
  function finish() {
    if (quoted || depth || arrays.length || pending.trim() !== '}') throw invalid();
  }
  return { scan, finish };
}

function parse(text: string) {
  try { return JSON.parse(text); } catch { throw invalid(); }
}

export async function importDesktopLibrary(db: SQLiteDatabase, input: Input,
  confirm: (summary: Summary) => Promise<boolean>) {
  const cancelled = new Error('取消导入');
  try {
    await db.withExclusiveTransactionAsync(async tx => {
      const ids = new Set<string>(), folderIds = new Set<string>();
      let batch: LibraryImport | undefined, folder: LibraryImport['folders'][number] | undefined;
      let phase: 'header' | 'items' | 'foldersKey' | 'folders' | 'members' | 'folderEnd' | 'done' = 'header';
      let rows = 0, added = 0, afterComma = false;
      async function flush() {
        if (!batch) throw invalid();
        added += await mergeBatch(batch, tx);
        batch.works = [];
        batch.folders = [];
      }
      const parser = createScanner();
      for await (const chunk of decoded(input)) {
        for (const { text, token } of parser.scan(chunk)) {
          if (phase === 'header') {
            if (token !== '[' || !/"items"\s*:\s*$/.test(text)) throw invalid();
            const header = decodeHeader(parse(text + '[]}'));
            batch = { ...header, works: [], folders: [], duplicateRows: 0 };
            phase = 'items';
          } else if (phase === 'items' && batch) {
            if (token === '[' || !text.trim()) throw invalid();
            const work = decodeWork(parse(text), rows++, batch.version);
            if (!ids.has(work.id)) { ids.add(work.id); batch.works.push(work); }
            if (batch.works.length >= 100 || token === ']') await flush();
            if (token === ']') phase = batch.version === 3 ? 'foldersKey' : 'done';
          } else if (phase === 'foldersKey') {
            if (token !== '[' || !/^\s*,\s*"folders"\s*:\s*$/.test(text)) throw invalid();
            phase = 'folders';
          } else if (phase === 'folders') {
            if (token === ']' && !folderIds.size && !text.trim()) { phase = 'done'; continue; }
            if (token !== '[' || !/"workIds"\s*:\s*$/.test(text)) throw invalid();
            const { id, title } = parse(text + '[]}');
            if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id) || folderIds.has(id) || typeof title !== 'string') throw invalid();
            folderIds.add(id);
            folder = { id, title, workIds: [] };
            afterComma = false;
            phase = 'members';
          } else if (phase === 'members' && folder && batch) {
            if (token === '[') throw invalid();
            if (text.trim() || afterComma || token === ',') {
              const id = parse(text);
              if (!ids.has(id)) throw new Error('收藏夹引用了清单中不存在的作品。');
              folder.workIds.push(id);
            }
            afterComma = token === ',';
            if (folder.workIds.length >= 400 || token === ']') {
              batch.folders.push(folder);
              await flush();
              folder.workIds = [];
            }
            if (token === ']') phase = 'folderEnd';
          } else if (phase === 'folderEnd' && token !== '[' && text.trim() === '}') {
            phase = token === ',' ? 'folders' : 'done';
          } else throw invalid();
        }
      }
      parser.finish();
      if (phase !== 'done' || !batch || !rows) throw invalid();
      const { version, source, sourceLabel, exportedAt } = batch;
      if (!await confirm({ version, source, sourceLabel, exportedAt, count: ids.size, added, folders: folderIds.size })) throw cancelled;
    });
    return true;
  } catch (error) {
    if (error === cancelled) return false;
    throw error;
  }
}
