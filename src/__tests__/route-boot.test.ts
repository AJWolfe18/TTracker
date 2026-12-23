import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getFilterConfig } from '../lib/filters';
import { BOOT_MAX_AGE_MS } from '../lib/tracker-boot';

vi.mock('@/pages/Detail', () => ({ Detail: () => null }));

type RouteBoot = typeof import('../lib/route-boot');

describe('route boot prefetch (ADO-668)', () => {
  let calls: string[];
  let boot: RouteBoot;

  beforeEach(async () => {
    calls = [];
    vi.stubGlobal('window', { location: { hostname: 'localhost', search: '' } });
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      calls.push(input);
      return { ok: true, status: 200, headers: new Headers({ 'content-range': '0-0/0' }), json: async () => [] };
    }));
    vi.resetModules();
    boot = await import('../lib/route-boot');
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([['/news', 'stories'], ['/eos', 'eos'], ['/scotus', 'scotus'], ['/pardons', 'pardons']])(
    '%s asks for its first page once and hands it over', async (path, tab) => {
      boot.prefetchRoute(path, '', 0);
      expect(calls).toHaveLength(1);
      expect(await boot.takeBootList(tab, 10)).toMatchObject({ items: [], page: 1 });
      expect(boot.takeBootList(tab, 10)).toBeNull();
      expect(calls).toHaveLength(1);
    });

  it('keeps the early request for links that carry only tracking keys', () => {
    expect(boot.parseRoute('/news', '?fbclid=abc&utm_source=x')).toEqual({ list: 'stories' });
  });

  it('skips it when the address asks for another page, a search or a filter', () => {
    expect(boot.parseRoute('/news', '?page=2')).toBeNull();
    expect(boot.parseRoute('/news', '?q=iran')).toBeNull();
    for (const [path, tab] of [['/news', 'stories'], ['/scotus', 'scotus']]) {
      const key = getFilterConfig(tab).dimensions[0].key;
      expect(boot.parseRoute(path, `?${key}=x`)).toBeNull();
    }
  });

  it('hands a story page only to the same type and id', () => {
    boot.prefetchRoute('/scotus/2414', '?fbclid=abc', 0);
    expect(calls[0]).toContain('id=eq.2414');
    expect(boot.takeBootDetail('scotus', '2415', 10)).toBeNull();
    expect(boot.takeBootDetail('eos', '2414', 10)).toBeNull();
    expect(boot.takeBootDetail('scotus', '2414', 10)).not.toBeNull();
  });

  it('decodes ids the way the router does, and survives a broken one', () => {
    expect(boot.parseRoute('/eos/eo_1%20a', '')).toEqual({ detail: 'eos', id: 'eo_1 a' });
    expect(boot.parseRoute('/eos/%E0%A4%A', '')).toBeNull();
  });

  it('is not used once stale', () => {
    boot.prefetchRoute('/news', '', 0);
    expect(boot.takeBootList('stories', BOOT_MAX_AGE_MS + 1)).toBeNull();
  });

  it('asks for nothing on pages without data', () => {
    for (const p of ['/', '/about', '/detail/', '/nope']) boot.prefetchRoute(p, '', 0);
    expect(calls).toHaveLength(0);
  });

  it('a failed early request rejects for the route, so it can ask again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    boot.prefetchRoute('/news', '', 0);
    await expect(boot.takeBootList('stories', 10)).rejects.toThrow('offline');
  });

  it.each(['detail', 'eos', 'scotus', 'pardons'] as const)(
    '%s: a database error rejects so the page asks again, a missing item does not', async (type) => {
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503 })));
      boot.prefetchRoute(`/${type}/1`, '', 0);
      await expect(boot.takeBootDetail(type, '1', 10)).rejects.toThrow('503');
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
      boot.prefetchRoute(`/${type}/1`, '', 0);
      expect(await boot.takeBootDetail(type, '1', 10)).toBeNull();
    });
});
