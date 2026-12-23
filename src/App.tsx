import { useState, useEffect, Suspense, lazy } from 'react';
import { ThemeContext, useTheme, useThemeProvider } from '@/hooks/useTheme';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Header } from '@/components/Header';
import { CrashNotice } from '@/edge-states/CrashNotice';
import { Route, Switch, useLocation } from 'wouter';
import { Home } from '@/pages/Home';
import { TrackerHome } from '@/pages/TrackerHome';
import { useFeatureFlag, useFlagsReady } from '@/hooks/useFeatureFlag';
import { LoadingSkeleton } from '@/edge-states/LoadingSkeleton';
import { BootSkeleton } from '@/edge-states/BootSkeleton';
import { fetchList } from '@/lib/api';
import { DETAIL_FETCHERS, takeBootDetail, takeBootList, type DetailType } from '@/lib/route-boot';
import { getFilterConfig } from '@/lib/filters';
import { useFilters } from '@/hooks/useFilters';
import { trackPageView } from '@/lib/analytics';
import { deriveStats } from '@/types';
import type { DisplayItem } from '@/types';
import type { FetchOptions } from '@/lib/api';

const Detail = lazy(() => import('@/pages/Detail').then(m => ({ default: m.Detail })));
const About = lazy(() => import('@/pages/About').then(m => ({ default: m.About })));

export function App() {
  const themeValue = useThemeProvider();
  const [location, navigate] = useLocation();

  useEffect(() => {
    trackPageView(location);
  }, [location]);

  const makeOpenHandler = (prefix: string) => (id: string | number) => {
    navigate(`/${prefix}/${id}`);
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  return (
    <ThemeContext.Provider value={themeValue}>
      {/* A crashed route keeps the header; navigating to another route
          tries again (ADO-196) */}
      <ErrorBoundary resetKey={location} fallback={<RouteCrash />}>
        <Suspense fallback={<LoadingSkeleton />}>
          <Switch>
            <Route path="/about">
              <About />
            </Route>
            <Route path="/eos/:id">
              {(params) => <DetailRoute type="eos" id={params.id} onOpenItem={makeOpenHandler('eos')} />}
            </Route>
            <Route path="/scotus/:id">
              {(params) => <DetailRoute type="scotus" id={params.id} onOpenItem={makeOpenHandler('scotus')} />}
            </Route>
            <Route path="/pardons/:id">
              {(params) => <DetailRoute type="pardons" id={params.id} onOpenItem={makeOpenHandler('pardons')} />}
            </Route>
            <Route path="/detail/:id">
              {(params) => <DetailRoute type="detail" id={params.id} onOpenItem={makeOpenHandler('detail')} />}
            </Route>
            <Route path="/eos">
              <TypePage tabType="eos" onOpenItem={makeOpenHandler('eos')} />
            </Route>
            <Route path="/scotus">
              <TypePage tabType="scotus" onOpenItem={makeOpenHandler('scotus')} />
            </Route>
            <Route path="/pardons">
              <TypePage tabType="pardons" onOpenItem={makeOpenHandler('pardons')} />
            </Route>
            <Route path="/news">
              <TypePage tabType="stories" onOpenItem={makeOpenHandler('detail')} />
            </Route>
            <Route path="/">
              <HomeRoute onOpenItem={makeOpenHandler('detail')} />
            </Route>
          </Switch>
        </Suspense>
      </ErrorBoundary>
    </ThemeContext.Provider>
  );
}

function RouteCrash() {
  const { theme, headType } = useTheme();
  return (
    <div style={{ background: theme.bg, color: theme.ink, fontFamily: headType.sans, minHeight: '100vh' }}>
      {/* If the header is what crashed, drop it rather than rethrow to the root */}
      <ErrorBoundary fallback={null}>
        <Header />
      </ErrorBoundary>
      <main id="main-content" style={{ maxWidth: 820, margin: '0 auto', padding: '0 20px' }}>
        <CrashNotice />
      </main>
    </div>
  );
}

// "/" is The Tracker when rap_sheet is on (PRD §12 Q7: the spine IS the
// homepage; the news feed moves to /news), and the classic story feed when off.
// Waits for the flag file so the flag-off surface never flashes first.
function HomeRoute({ onOpenItem }: { onOpenItem: (id: string | number) => void }) {
  const ready = useFlagsReady();
  const trackerHome = useFeatureFlag('rap_sheet');

  // BootSkeleton, not LoadingSkeleton: it is pixel-identical to the static
  // skeleton in index.html, so the flag wait doesn't flash a different layout.
  if (!ready) return <BootSkeleton />;
  if (trackerHome) return <TrackerHome />;
  return <TypePage tabType="stories" onOpenItem={onOpenItem} />;
}

function TypePage({
  tabType,
  onOpenItem,
}: {
  tabType: string;
  onOpenItem: (id: string | number) => void;
}) {
  const config = getFilterConfig(tabType);
  const filters = useFilters(config);
  const [items, setItems] = useState<DisplayItem[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const filtersKey = JSON.stringify(filters.activeFilters);

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    setError(false);

    const opts: FetchOptions = {
      page: filters.page,
      filters: { ...filters.activeFilters },
      signal: ac.signal,
    };
    if (filters.committedSearch) opts.filters!.q = filters.committedSearch;

    // The first, unfiltered page may already be on its way (route-boot.ts); if that failed, ask again
    const isDefaultPage = filters.page === 1 && filtersKey === '{}' && !filters.committedSearch;
    const load = () => fetchList(tabType, opts);
    ((isDefaultPage && takeBootList(tabType)?.catch(load)) || load())
      .then(result => {
        if (ac.signal.aborted) return;
        setItems(result.items);
        setTotal(result.total);
        setTotalPages(result.totalPages);

        if (filters.page > result.totalPages && result.totalPages > 0) {
          filters.setPage(result.totalPages, { silent: true });
        }
      })
      .catch(err => {
        if (err.name !== 'AbortError' && !ac.signal.aborted) setError(true);
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabType, filters.page, filtersKey, filters.committedSearch]);

  const stats = deriveStats(items);

  return (
    <Home
      items={items}
      stats={stats}
      loading={loading}
      error={error}
      onOpenItem={onOpenItem}
      filterConfig={config}
      activeFilters={filters.activeFilters}
      onFilterChange={filters.setFilter}
      onClearFilters={filters.clearAll}
      hasActiveFilters={filters.hasActiveFilters}
      searchQuery={filters.searchQuery}
      onSearchChange={filters.setSearch}
      currentPage={filters.page}
      totalPages={totalPages}
      onPageChange={filters.setPage}
      total={total}
      filteredTotal={total}
    />
  );
}

function DetailRoute({
  type,
  id,
  onOpenItem,
}: {
  type: DetailType;
  id: string;
  onOpenItem: (id: string | number) => void;
}) {
  const [item, setItem] = useState<DisplayItem | null>(null);
  const [detailLoading, setDetailLoading] = useState(true);

  useEffect(() => {
    const ac = new AbortController();
    setItem(null);
    setDetailLoading(true);

    const load = () => DETAIL_FETCHERS[type](id, ac.signal);
    (takeBootDetail(type, id)?.catch(load) ?? load())
      .then(detail => { if (!ac.signal.aborted && detail) setItem(detail); })
      .catch(err => { if (err.name !== 'AbortError' && !ac.signal.aborted) setItem(null); })
      .finally(() => { if (!ac.signal.aborted) setDetailLoading(false); });

    return () => ac.abort();
  }, [type, id]);

  return (
    <Detail
      item={item}
      loading={!item && detailLoading}
      onOpenItem={onOpenItem}
      relatedItems={[]}
    />
  );
}
