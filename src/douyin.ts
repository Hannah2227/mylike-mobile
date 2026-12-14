import { allowedCover } from './library-format.ts';

const DETAIL_HOST = 'api.amemv.com';
const MOBILE_AGENT =
  'Mozilla/5.0 (Linux; Android 13; 2210132C Build/TKQ1.220829.002) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Mobile Safari/537.36';
const WORK_ID = /^[1-9]\d{15,19}$/;
const REQUEST_TIMEOUT = 12_000;

export const mediaHeaders = {
  'User-Agent': MOBILE_AGENT,
  Referer: 'https://www.douyin.com/',
};

type RecordValue = Record<string, unknown>;
type Presentation = {
  author?: string; authorAvatar?: string; authorSecUid?: string; publishedAt?: number;
  statistics?: { likes?: number; comments?: number; favorites?: number; shares?: number };
};
type VideoResult = Presentation & {
  id: string;
  title: string;
  candidates: string[];
  coverUrl?: string;
  author?: string;
  size?: { width: number; height: number };
};

type GalleryResult = Presentation & {
  id: string;
  title: string;
  images: { candidates: string[]; size?: { width: number; height: number }; liveCandidates: string[]; duration?: number }[];
  musicCandidates: string[];
  coverUrl?: string;
  author?: string;
};

export type MediaResult = VideoResult | GalleryResult;

class DouyinError extends Error {}
export class MediaUnavailableError extends DouyinError {}
export class EmptyMediaDetailError extends DouyinError {}

function object(value: unknown): RecordValue | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as RecordValue)
    : undefined;
}

function httpsUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url;
  } catch {
    // Ignore invalid URLs returned by the platform.
  }
  return undefined;
}

function mediaUrls(...lists: unknown[]): string[] {
  const candidates = new Set<string>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const value of list) {
      // Keep the exact signed URL returned by the platform.
      if (typeof value === 'string' && httpsUrl(value)) candidates.add(value);
    }
  }
  return [...candidates].slice(0, 8);
}

function firstCover(...lists: unknown[]): string | undefined {
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const value of list) {
      const url = allowedCover(value);
      if (url) return url;
    }
  }
}

function displayText(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
function videoSize(value: RecordValue | undefined) {
  const width = value?.width; const height = value?.height;
  return typeof width === 'number' && typeof height === 'number' && Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 && width <= 16_384 && height <= 16_384 ? { width, height } : undefined;
}

export function parseMediaDetail(body: string, id: string): MediaResult {
  let payload: RecordValue | undefined;
  try {
    // Preserve bare 19-digit work IDs before JSON.parse rounds them to Numbers.
    const safeBody = body.replace(
      /"aweme_id"\s*:\s*(\d{16,})(?=\s*[,}])|"(?:[^"\\]|\\.)*"/g,
      (token, digits: string | undefined) => (digits ? `"aweme_id":"${digits}"` : token),
    );
    payload = object(JSON.parse(safeBody));
  } catch {
    throw new DouyinError('详情响应不是 JSON，可能是验证页或接口限制。');
  }
  if (payload?.status_code !== 0 && payload?.status_code !== '0') {
    const code = payload?.status_code;
    const status = typeof code === 'number' || (typeof code === 'string' && /^-?\d+$/.test(code))
      ? String(code)
      : '缺失';
    if (status === '2053') throw new MediaUnavailableError('抖音返回此作品当前不可访问。');
    throw new DouyinError(`抖音未返回成功状态（status_code: ${status}）。`);
  }
  const detail = object(payload.aweme_detail);
  if (!detail || Object.keys(detail).length === 0) {
    const filter = object(payload.filter_detail);
    if (filter && (filter.aweme_id == null || filter.aweme_id === id) &&
      (filter.aweme_id === id || displayText(filter.filter_reason) || displayText(filter.detail_msg))) {
      throw new MediaUnavailableError('抖音说明此作品当前不可访问。');
    }
    if (!filter && (payload.aweme_detail === null || detail)) throw new EmptyMediaDetailError('详情响应没有作品数据，游客请求可能未获放行。');
    throw new DouyinError('详情响应没有作品数据，游客请求可能未获放行。');
  }
  if (detail.aweme_id !== id) throw new DouyinError('详情返回了不同的作品 ID，已停止播放。');
  const title = typeof detail.desc === 'string' && detail.desc.trim() ? detail.desc.trim() : '抖音视频';
  const author = displayText(object(detail.author)?.nickname);
  const authorInfo = object(detail.author);
  const authorAvatar = mediaUrls(object(authorInfo?.avatar_thumb)?.url_list, object(authorInfo?.avatar_medium)?.url_list, object(authorInfo?.avatar_168x168)?.url_list)[0];
  const authorSecUid = typeof authorInfo?.sec_uid === 'string' && /^MS4wLjAB[A-Za-z0-9_-]{8,248}$/.test(authorInfo.sec_uid) ? authorInfo.sec_uid : undefined;
  const statistics: NonNullable<Presentation['statistics']> = {};
  const counts = object(detail.statistics);
  for (const [key, field] of [['likes','digg_count'],['comments','comment_count'],['favorites','collect_count'],['shares','share_count']] as const) {
    const value = counts?.[field]; if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) statistics[key] = value;
  }
  const createTime = typeof detail.create_time === 'number' && Number.isFinite(detail.create_time) && detail.create_time > 0 ? Math.round(detail.create_time) : undefined;
  const musicInfo = object(detail.music);
  const matchedSound = object(musicInfo?.matched_pgc_sound);
  const musicCandidates = mediaUrls(
    object(musicInfo?.play_url)?.url_list, musicInfo?.url_list, object(matchedSound?.play_url)?.url_list,
  );
  const common = { id, title, ...(author && { author }), ...(authorAvatar && { authorAvatar }), ...(authorSecUid && { authorSecUid }), ...(createTime && { publishedAt: createTime }), ...(Object.keys(statistics).length && { statistics }) };
  // 「文章」类作品（media_type 43 / aweme_type 163）没有可播的时长，只会给一张封面和一段正文，
  // 按视频处理就是纯黑屏，这里当成单张图集来显示：封面 + 文章标题和正文。
  const articleInfo = object(detail.article_info);
  if (articleInfo) {
    const articleVideo = object(detail.video);
    const coverList = mediaUrls(
      object(articleVideo?.cover)?.url_list,
      object(articleVideo?.origin_cover)?.url_list,
      object(articleVideo?.dynamic_cover)?.url_list,
    );
    if (coverList.length) {
      const heading = displayText(articleInfo.article_title) || '';
      let body = '';
      const raw = typeof articleInfo.article_content === 'string' ? articleInfo.article_content : '';
      if (raw) {
        try {
          const parsed = object(JSON.parse(raw));
          body = displayText(parsed?.markdown) || displayText(parsed?.long_article_abstract) || '';
        } catch { body = ''; }
      }
      const cleaned = body.replace(/^#{1,6}\s*/gm, '').replace(/\*\*/g, '').replace(/\n{3,}/g, '\n\n').trim();
      const text = [heading.trim(), cleaned].filter(Boolean).join('\n');
      // 文章也带配乐（detail.music），以前这里写死空数组，背景音乐就永远不响。
      return { ...common, ...(text ? { title: text } : {}), images: [{ candidates: coverList, liveCandidates: [] }], musicCandidates, coverUrl: coverList[0] };
    }
  }
  const video = object(detail.video);
  const videoCover = firstCover(object(video?.cover)?.url_list, object(video?.origin_cover)?.url_list);
  if (Array.isArray(detail.images) && detail.images.length > 0) {
    let coverUrl = videoCover;
    const images = detail.images.map((value) => {
      const image = object(value);
      const video = object(image?.video);
      const displayUrls = object(image?.display_image)?.url_list;
      coverUrl ??= firstCover(image?.url_list, displayUrls);
      // 接口没有「每张图停留多久」这种字段：图片项里只有实况片段的 video.duration，单位是毫秒。
      const imageMs = typeof image?.duration === 'number' ? image.duration : 0;
      const videoMs = typeof video?.duration === 'number' ? video.duration : 0;
      const duration = Math.min(30_000, imageMs > 0 ? (imageMs < 60 ? imageMs * 1000 : imageMs) : videoMs);
      // 每张图的原始宽高：图集要不要给「全屏观看」就看当前这张是不是横的。
      const size = videoSize(image) ?? videoSize(object(image?.display_image));
      return {
        candidates: mediaUrls(image?.url_list, displayUrls),
        ...(size && { size }),
        ...(duration > 0 && { duration }),
        liveCandidates: mediaUrls(
          object(video?.play_addr_h264)?.url_list,
          object(video?.play_addr)?.url_list,
          object(video?.play_addr_lowbr)?.url_list,
          object(image?.live_image)?.url_list,
          video?.url_list,
          Array.isArray(image?.urls) ? object(image.urls[0])?.url_list : undefined,
        ),
      };
    });
    if (!images.some((image) => image.candidates.length))
      throw new MediaUnavailableError('已取到图集详情，但没有可用的 HTTPS 图片地址。');
    return { ...common, images, musicCandidates, ...(coverUrl && { coverUrl }) };
  }
  const candidates = mediaUrls(object(video?.play_addr_h264)?.url_list, object(video?.play_addr)?.url_list);
  if (!candidates.length) throw new MediaUnavailableError('已取到详情，但没有可用的 HTTPS 视频地址。');
  const size = videoSize(video) ?? videoSize(object(video?.play_addr_h264)) ?? videoSize(object(video?.play_addr));
  return { ...common, candidates, ...(size && { size }), ...(videoCover && { coverUrl: videoCover }) };
}

export async function resolveMedia(id: string, signal?: AbortSignal): Promise<MediaResult> {
  if (!WORK_ID.test(id)) throw new DouyinError('作品 ID 无效。');
  if (signal?.aborted) throw new DouyinError('已取消取链。');

  const url = `https://${DETAIL_HOST}/aweme/v1/aweme/detail/` +
    `?aweme_id=${id}&aid=6383&device_platform=web&version_code=190500&version_name=19.5.0`;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, REQUEST_TIMEOUT);
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { 'User-Agent': MOBILE_AGENT, Accept: 'application/json, text/plain, */*' },
      credentials: 'omit',
      signal: controller.signal,
    });
    if (!response.ok) {
      const message = `详情请求被拒绝（HTTP ${response.status}）。`;
      if (response.status === 404 || response.status === 410) throw new MediaUnavailableError(message);
      throw new DouyinError(message);
    }
    const body = await response.text();
    if (!body.trim()) throw new DouyinError('详情响应为空。');
    return parseMediaDetail(body, id);
  } catch (error) {
    if (signal?.aborted) throw new DouyinError('已取消取链。');
    if (controller.signal.aborted) throw new DouyinError('详情请求超时（12 秒）。');
    if (error instanceof DouyinError) throw error;
    throw new DouyinError('详情请求失败，请检查手机能否访问抖音。');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

export function redactMediaUrls(message: string): string {
  return message.replace(/https?:\/\/[^\s"'<>]+/gi, '[媒体地址]').slice(0, 300);
}

