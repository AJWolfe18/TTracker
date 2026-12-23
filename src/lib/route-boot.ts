// Early data for every page except the homepage, which has its own
// (tracker-boot.ts). main.tsx asks for the page's data as soon as the app file
// runs, instead of after React has started and mounted the route. The route
// then takes the request that is already on its way.

import {
  fetchEoDetail,
  fetchList,
  fetchPardonDetail,
  fetchScotusDetail,
  fetchStoryDetail,
  type FetchResult,
} from './api';
import { getFilterConfig } from './filters';
import { BOOT_MAX_AGE_MS } from './tracker-boot';
import type { DisplayItem } from '@/types';

export const DETAIL_FETCHERS = {
  detail: fetchStoryDetail,
  eos: fetchEoDetail,
  scotus: fetchScotusDetail,
  pardons: fetchPardonDetail,
};
export type DetailType = keyof typeof DETAIL_FETCHERS;

const LIST_TABS: Record<string, string> = {
  '/news': 'stories',
  '/eos': 'eos',
  '/scotus': 'scotus',
  '/pardons': 'pardons',
};

let boot: { key: string; startedAt: number; data: Promise<unknown> } | null = null;

function start(key: string, data: Promise<unknown>, now: number): void {
  // The route may never take it; a failure then must not surface as an error
  data.catch(() => {});
  boot = { key, startedAt: now, data };
}

/** Handed out once, and only while fresh: later visits to the route ask again. */
function take<T>(key: string, now: number): Promise<T> | null {
  if (boot?.key !== key) return null;
  const { startedAt, data } = boot;
  boot = null;
  return now - startedAt <= BOOT_MAX_AGE_MS ? (data as Promise<T>) : null;
}

/** What the address shows, or null when the default request would be the wrong one. */
export function parseRoute(pathname: string, search: string):
  { list: string } | { detail: DetailType; id: string } | null {
  const tab = LIST_TABS[pathname];
  if (tab) {
    // Filters, search and paging live in the address; other keys (fbclid, utm_*) don't change the list
    const params = new URLSearchParams(search);
    const listKeys = [...getFilterConfig(tab).dimensions.map(d => d.key), 'page', 'q'];
    return listKeys.some(k => params.has(k)) ? null : { list: tab };
  }
  const match = pathname.match(/^\/(detail|eos|scotus|pardons)\/([^/]+)$/);
  if (!match) return null;
  try {
    return { detail: match[1] as DetailType, id: decodeURIComponent(match[2]) };
  } catch {
    return null;
  }
}

/** Called once from main.tsx, before React starts. */
export function prefetchRoute(pathname: string, search: string, now: number = performance.now()): void {
  const route = parseRoute(pathname, search);
  if (!route) return;
  if ('list' in route) {
    start(`list/${route.list}`, fetchList(route.list, { page: 1 }), now);
  } else {
    start(`${route.detail}/${route.id}`, DETAIL_FETCHERS[route.detail](route.id), now);
    // The page's own code is a separate file: fetch it alongside, not after
    import('@/pages/Detail').catch(() => {});
  }
}

export const takeBootList = (tab: string, now: number = performance.now()) =>
  take<FetchResult>(`list/${tab}`, now);

export const takeBootDetail = (type: DetailType, id: string, now: number = performance.now()) =>
  take<DisplayItem | null>(`${type}/${id}`, now);
