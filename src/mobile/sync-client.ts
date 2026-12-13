import * as Network from 'expo-network';

export const DEFAULT_PORT = 8765;
const PROBE_TIMEOUT = 500;
const MANIFEST_TIMEOUT = 6000;
const DOWNLOAD_TIMEOUT = 40000;

export type ServerInfo = { format: string; host: string; ip: string; port: number; account: { id: string; name: string } | null };
export type Manifest = {
  format: string;
  dataVersion: string;
  account: { id: string; name: string };
  likes: { count: number; sha256?: string | null };
  favorites: { count: number; sha256?: string | null };
  collect?: { lastRunAt: string | null; lastSuccessAt: string | null };
};

async function request(url: string, timeout: number, init?: RequestInit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function probe(baseUrl: string, timeout = PROBE_TIMEOUT): Promise<ServerInfo | null> {
  try {
    const response = await request(`${baseUrl}/discover`, timeout);
    if (!response.ok) return null;
    const info = (await response.json()) as ServerInfo;
    return info?.format === 'mylike.discover' ? info : null;
  } catch {
    return null;
  }
}

export async function discover(savedBaseUrl: string): Promise<string | null> {
  if (savedBaseUrl && (await probe(savedBaseUrl))) return savedBaseUrl;

  let address = '';
  try {
    address = await Network.getIpAddressAsync();
  } catch {
    return null;
  }
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(address) || address.startsWith('127.')) return null;

  const [a, b, c] = address.split('.');
  const self = address.split('.')[3];
  const hosts = Array.from({ length: 254 }, (_, index) => index + 1).filter(number => String(number) !== self);
  for (let offset = 0; offset < hosts.length; offset += 32) {
    const batch = hosts.slice(offset, offset + 32);
    const found = await Promise.all(batch.map(async number => {
      const base = `http://${a}.${b}.${c}.${number}:${DEFAULT_PORT}`;
      return (await probe(base, 450)) ? base : null;
    }));
    const hit = found.find(Boolean);
    if (hit) return hit;
  }
  return null;
}

export async function fetchManifest(baseUrl: string): Promise<Manifest> {
  const response = await request(`${baseUrl}/manifest.json`, MANIFEST_TIMEOUT);
  if (!response.ok) throw new Error(`清单版本读取失败（HTTP ${response.status}）`);
  return (await response.json()) as Manifest;
}

export async function downloadExport(baseUrl: string, source: 'likes' | 'favorites'): Promise<string> {
  const response = await request(`${baseUrl}/export?source=${source}`, DOWNLOAD_TIMEOUT);
  if (!response.ok) throw new Error(`清单下载失败（HTTP ${response.status}）`);
  return await response.text();
}

export function requestCollect(baseUrl: string) {
  void request(`${baseUrl}/collect`, 5000, { method: 'POST' }).catch(() => undefined);
}