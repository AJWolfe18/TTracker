import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { createClient } from '@supabase/supabase-js';
import { getEnvironment, AUTH_STORAGE_KEY } from './shared/environment.js';
import { StoriesTab } from './tabs/StoriesTab.jsx';
import { PardonsTab } from './tabs/PardonsTab.jsx';
import { FeedsTab } from './tabs/FeedsTab.jsx';
import { FrontsTab } from './tabs/FrontsTab.jsx';
import { SkipsTab } from './tabs/SkipsTab.jsx';
import { SocialTab } from './tabs/SocialTab.jsx';
import { JudgeTab } from './tabs/JudgeTab.jsx';
import { ExecutiveOrdersTab } from './tabs/ExecutiveOrdersTab.jsx';
import { ScotusTab } from './tabs/ScotusTab.jsx';

// Main App Component
export function AdminDashboard() {
    const [activeTab, setActiveTab] = useState('home');
    const [stats, setStats] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [lastRefresh, setLastRefresh] = useState(null);
    const [judgeReviewCount, setJudgeReviewCount] = useState(null); // null = unknown (fetch failed)
    const [feedsFilter, setFeedsFilter] = useState('all'); // Feeds tab filter; Home's "Feeds failed" row opens 'failing'
    const refreshIntervalRef = useRef(null);
    const judgeCountTokenRef = useRef(0); // only the newest Judge-count request may set the count

    // Unsaved edits (ADO-547, a front's page in the Fronts tab): the page puts a check in
    // leaveGuardRef. Switching tab, signing out or moving around the Fronts tab asks first in an
    // in-page dialog; closing or reloading the browser tab gets the browser's own prompt.
    const leaveGuardRef = useRef(null);
    const [leavePrompt, setLeavePrompt] = useState(null); // { go } while the dialog is open
    const confirmLeave = useCallback((go, dirty = !!leaveGuardRef.current?.()) => {
        if (dirty) setLeavePrompt({ go });
        else go();
    }, []);
    useEffect(() => {
        const onBeforeUnload = (e) => {
            if (!leaveGuardRef.current?.()) return;
            e.preventDefault();
            e.returnValue = ''; // older browsers only show the prompt with this set
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => window.removeEventListener('beforeunload', onBeforeUnload);
    }, []);
    useEffect(() => {
        if (!leavePrompt) return;
        const onKey = (e) => { if (e.key === 'Escape') setLeavePrompt(null); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [leavePrompt]);

    // Auth state
    const [isAuthenticated, setIsAuthenticated] = useState(false);
    const [password, setPassword] = useState('');
    const [authError, setAuthError] = useState(null);
    const [authLoading, setAuthLoading] = useState(false);
    const [failedAttempts, setFailedAttempts] = useState(0);
    const [lockoutUntil, setLockoutUntil] = useState(null);

    const env = getEnvironment();

    // Check sessionStorage for existing password on mount
    useEffect(() => {
        const saved = sessionStorage.getItem(AUTH_STORAGE_KEY);
        if (saved) {
            setPassword(saved);
            setIsAuthenticated(true);
        }
    }, []);

    // Initialize Supabase client - memoize to prevent recreation on every render
    const supabase = useMemo(() => createClient(
        window.SUPABASE_URL,
        window.SUPABASE_ANON_KEY
    ), []);

    // Handle login attempt
    const handleLogin = async (e) => {
        e.preventDefault();
        setAuthError(null);

        // Rate limiting: block if locked out
        if (lockoutUntil && Date.now() < lockoutUntil) {
            const secs = Math.ceil((lockoutUntil - Date.now()) / 1000);
            setAuthError(`Too many attempts. Try again in ${secs}s.`);
            return;
        }

        setAuthLoading(true);

        try {
            const pw = e.target.elements.password.value;
            // Test the password by calling admin-stats with it
            const { data, error: fnError } = await supabase.functions.invoke('admin-stats', {
                headers: { 'x-admin-password': pw }
            });

            if (fnError) {
                // Supabase client wraps non-2xx as FunctionsHttpError
                if (fnError.context?.status === 401 || fnError.message?.includes('Unauthorized')) {
                    const attempts = failedAttempts + 1;
                    setFailedAttempts(attempts);
                    if (attempts >= 3) {
                        const lockoutMs = Math.min(5000 * Math.pow(2, attempts - 3), 60000);
                        setLockoutUntil(Date.now() + lockoutMs);
                        setAuthError(`Invalid password. Locked out for ${lockoutMs / 1000}s.`);
                    } else {
                        setAuthError('Invalid password');
                    }
                    return;
                }
                throw fnError;
            }

            // Success - store password and show dashboard
            setFailedAttempts(0);
            setLockoutUntil(null);
            sessionStorage.setItem(AUTH_STORAGE_KEY, pw);
            setPassword(pw);
            setIsAuthenticated(true);
            setStats(data);
            setLastRefresh(new Date());
            setLoading(false);
        } catch (err) {
            console.error('Login error:', err);
            setAuthError(err.message || 'Authentication failed');
        } finally {
            setAuthLoading(false);
        }
    };

    // Handle sign out
    const handleSignOut = () => {
        setLeavePrompt(null); // a 401 sign-out can land while the dialog is open
        sessionStorage.removeItem(AUTH_STORAGE_KEY);
        setIsAuthenticated(false);
        setPassword('');
        setStats(null);
        setLoading(true);
        setError(null);
        if (refreshIntervalRef.current) {
            clearInterval(refreshIntervalRef.current);
        }
    };

    // Fetch admin stats
    const fetchStats = useCallback(async () => {
        if (!password) return;

        try {
            setError(null);

            fetchJudgeReviewCount();

            // Call the admin-stats edge function with password header
            const { data, error: fnError } = await supabase.functions.invoke('admin-stats', {
                headers: { 'x-admin-password': password }
            });

            if (fnError) {
                // If 401, password is no longer valid - sign out
                if (fnError.context?.status === 401 || fnError.message?.includes('Unauthorized')) {
                    handleSignOut();
                    setAuthError('Session expired. Please sign in again.');
                    return;
                }
                throw new Error(fnError.message || 'Failed to fetch stats');
            }

            setStats(data);
            setLastRefresh(new Date());
        } catch (err) {
            console.error('Error fetching stats:', err);
            setError(err.message);

            // If edge function fails, try direct queries as fallback
            try {
                await fetchStatsDirect();
            } catch (fallbackErr) {
                console.error('Fallback also failed:', fallbackErr);
            }
        } finally {
            setLoading(false);
        }
    }, [supabase, password]);

    // Judge pairs waiting on a human decision (same list as the Judge tab's "Needs review" view)
    // Called by the stats poll and after Judge-tab actions; a stale poll reply landing after an
    // action's refresh must not put the old count back, so older responses are dropped.
    const fetchJudgeReviewCount = async () => {
        const token = ++judgeCountTokenRef.current;
        try {
            const { data, error: fnError } = await supabase.functions.invoke('admin-judge-log', {
                headers: { 'x-admin-password': password },
                body: { view: 'needs_review', limit: 1 }
            });
            if (fnError || data?.view !== 'needs_review') throw new Error(fnError?.message || 'needs_review view unavailable');
            if (token === judgeCountTokenRef.current) setJudgeReviewCount(data.total_count ?? 0);
        } catch (err) {
            console.error('Error fetching Judge review count:', err);
            if (token === judgeCountTokenRef.current) setJudgeReviewCount(null);
        }
    };

    // Fallback: Direct database queries
    const fetchStatsDirect = async () => {
        const now = new Date();
        const today = now.toISOString().split('T')[0];
        const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();

        const [
            storiesActive,
            storiesNeedsReview,
            storiesEnrichFailed,
            storiesToday,
            articlesToday,
            articlesTotal,
            feedsData,
            pardonsData,
            scotusData,
            eosData,
            budgetData,
            lastFetch
        ] = await Promise.all([
            supabase.from('stories').select('id', { count: 'exact', head: true }).eq('status', 'active'),
            supabase.from('stories').select('id', { count: 'exact', head: true }).eq('needs_review', true),
            supabase.from('stories').select('id', { count: 'exact', head: true }).gt('enrichment_failure_count', 0),
            supabase.from('stories').select('id', { count: 'exact', head: true }).gte('first_seen_at', last24h),
            supabase.from('articles').select('id', { count: 'exact', head: true }).gte('fetched_at', last24h),
            supabase.from('articles').select('id', { count: 'exact', head: true }),
            supabase.from('feed_registry').select('id,is_active,failure_count'),
            supabase.from('pardons').select('id,is_public,needs_review'),
            supabase.from('scotus_cases').select('id,is_public,needs_manual_review'),
            supabase.from('executive_orders').select('id,is_public,needs_manual_review'),
            supabase.from('budgets').select('*').eq('day', today).single(),
            supabase.from('feed_registry').select('last_fetched_at').not('last_fetched_at', 'is', null).order('last_fetched_at', { ascending: false }).limit(1).single()
        ]);

        // Process feeds
        const feeds = feedsData.data || [];
        const feedsActive = feeds.filter(f => f.is_active && f.failure_count < 5).length;
        const feedsFailed = feeds.filter(f => f.is_active && f.failure_count >= 5).length; // active only, same as admin-stats

        // Process pardons
        const pardons = pardonsData.data || [];
        const pardonsDraft = pardons.filter(p => !p.is_public).length;
        const pardonsNeedsReview = pardons.filter(p => p.needs_review).length;

        // Process SCOTUS
        const scotus = scotusData.data || [];
        const scotusDraft = scotus.filter(s => !s.is_public).length;
        const scotusNeedsReview = scotus.filter(s => s.needs_manual_review).length;

        // Process EOs (admin-stats fallback). If migration 092 hasn't landed,
        // eosData.error will be set; render is_public/needs_manual_review as 0.
        const eos = eosData.error ? [] : (eosData.data || []);
        const eosTotal = eos.length;
        const eosPublished = eos.filter(e => e.is_public === true).length;
        const eosDraft = eos.filter(e => e.is_public === false).length;
        const eosNeedsReview = eos.filter(e => e.needs_manual_review === true).length;

        // Pipeline status
        let pipelineStatus = 'unknown';
        let pipelineMessage = 'No recent runs';
        let minutesSinceLastRun = null;

        if (lastFetch.data?.last_fetched_at) {
            const lastRunTime = new Date(lastFetch.data.last_fetched_at);
            minutesSinceLastRun = Math.floor((now.getTime() - lastRunTime.getTime()) / 60000);

            if (minutesSinceLastRun < 150) {
                pipelineStatus = 'ok';
                pipelineMessage = `${minutesSinceLastRun} min ago`;
            } else if (minutesSinceLastRun < 240) {
                pipelineStatus = 'warning';
                pipelineMessage = `${minutesSinceLastRun} min ago (delayed)`;
            } else {
                pipelineStatus = 'error';
                pipelineMessage = `${minutesSinceLastRun} min ago (stale!)`;
            }
        }

        // Build stats object
        const budget = budgetData.data;
        setStats({
            stories: {
                active_count: storiesActive.count ?? 0,
                needs_review: storiesNeedsReview.count ?? 0,
                enrichment_failed: storiesEnrichFailed.count ?? 0,
                created_today: storiesToday.count ?? 0
            },
            articles: {
                total_count: articlesTotal.count ?? 0,
                today_count: articlesToday.count ?? 0
            },
            feeds: {
                total: feeds.length,
                active: feedsActive,
                failed: feedsFailed
            },
            pardons: {
                total: pardons.length,
                published: pardons.filter(p => p.is_public).length,
                draft: pardonsDraft,
                needs_review: pardonsNeedsReview
            },
            scotus: {
                total: scotus.length,
                published: scotus.filter(s => s.is_public).length,
                draft: scotusDraft
            },
            executive_orders: {
                total: eosTotal,
                published: eosPublished,
                draft: eosDraft,
                needs_review: eosNeedsReview
            },
            budget: budget ? {
                day: budget.day,
                spent_usd: budget.spent_usd,
                cap_usd: budget.cap_usd,
                openai_calls: budget.openai_calls,
                percent_used: budget.cap_usd > 0 ? Math.round((budget.spent_usd / budget.cap_usd) * 100) : 0
            } : {
                day: today,
                spent_usd: 0,
                cap_usd: 5.00,
                openai_calls: 0,
                percent_used: 0
            },
            pipeline: {
                status: pipelineStatus,
                message: pipelineMessage,
                minutes_since_last_run: minutesSinceLastRun
            },
            needs_attention: {
                total: (storiesNeedsReview.count ?? 0) + (storiesEnrichFailed.count ?? 0) + pardonsDraft + scotusDraft + feedsFailed + pardonsNeedsReview + scotusNeedsReview + eosNeedsReview,
                breakdown: {
                    stories_need_review: storiesNeedsReview.count ?? 0,
                    stories_enrichment_failed: storiesEnrichFailed.count ?? 0,
                    pardons_need_review: pardonsNeedsReview,
                    pardons_unpublished: pardonsDraft,
                    scotus_unpublished: scotusDraft,
                    scotus_needs_review: scotusNeedsReview,
                    executive_orders_needs_review: eosNeedsReview,
                    feeds_failed: feedsFailed
                }
            },
            timestamp: now.toISOString()
        });
        setLastRefresh(now);
    };

    // Initial fetch and auto-refresh (only when authenticated)
    useEffect(() => {
        if (!isAuthenticated) return;

        fetchStats();

        // Auto-refresh every 5 minutes
        refreshIntervalRef.current = setInterval(fetchStats, 5 * 60 * 1000);

        return () => {
            if (refreshIntervalRef.current) {
                clearInterval(refreshIntervalRef.current);
            }
        };
    }, [fetchStats, isAuthenticated]);

    // Format time since refresh
    const getTimeSinceRefresh = () => {
        if (!lastRefresh) return '';
        const seconds = Math.floor((new Date() - lastRefresh) / 1000);
        if (seconds < 60) return 'just now';
        const minutes = Math.floor(seconds / 60);
        return `${minutes}m ago`;
    };

    // Budget status
    const getBudgetStatus = () => {
        if (!stats?.budget) return { class: 'status-muted', label: 'N/A' };
        const pct = stats.budget.percent_used;
        if (pct >= 80) return { class: 'budget-danger', label: `$${stats.budget.spent_usd.toFixed(2)}/$${stats.budget.cap_usd}` };
        if (pct >= 50) return { class: 'budget-warning', label: `$${stats.budget.spent_usd.toFixed(2)}/$${stats.budget.cap_usd}` };
        return { class: 'budget-ok', label: `$${stats.budget.spent_usd.toFixed(2)}/$${stats.budget.cap_usd}` };
    };

    // Pipeline status
    const getPipelineStatus = () => {
        if (!stats?.pipeline) return { icon: '?', class: 'status-muted', label: 'Unknown' };
        const status = stats.pipeline.status;
        if (status === 'ok') return { icon: '✓', class: 'status-ok', label: stats.pipeline.message };
        if (status === 'warning') return { icon: '!', class: 'status-warning', label: stats.pipeline.message };
        if (status === 'error') return { icon: '✗', class: 'status-error', label: stats.pipeline.message };
        return { icon: '?', class: 'status-muted', label: stats.pipeline.message };
    };

    // Render tabs
    const tabs = [
        { id: 'home', label: 'Home' },
        { id: 'judge', label: 'Judge' },
        { id: 'stories', label: 'Stories' },
        { id: 'pardons', label: 'Pardons' },
        { id: 'scotus', label: 'SCOTUS' },
        { id: 'eos', label: 'Exec Orders' },
        { id: 'fronts', label: 'Fronts' },
        { id: 'feeds', label: 'Feeds' },
        { id: 'skips', label: 'Failures' },
        // Hidden on PROD until the social_posts table and the admin-social function are there (ADO-572).
        ...(env.name === 'Test' ? [{ id: 'social', label: 'Social' }] : [])
    ];

    const budgetStatus = getBudgetStatus();
    const pipelineStatus = getPipelineStatus();
    const attentionTotal = (stats?.needs_attention?.total ?? 0) + (judgeReviewCount ?? 0);
    const pipelineWorkflow = env.isProd ? 'rss-tracker-prod.yml' : 'rss-tracker-test.yml';

    // Login screen
    if (!isAuthenticated) {
        return (
            <div className="login-container">
                <div className="login-card">
                    <h1>{env.label}</h1>
                    <p>Enter the admin password to continue</p>
                    {authError && <div className="login-error">{authError}</div>}
                    <form onSubmit={handleLogin}>
                        <input
                            name="password"
                            type="password"
                            className="login-input"
                            placeholder="Password"
                            autoFocus
                            disabled={authLoading}
                        />
                        <button type="submit" className="login-btn" disabled={authLoading || (lockoutUntil && Date.now() < lockoutUntil)}>
                            {authLoading ? 'Signing in...' : 'Sign in'}
                        </button>
                    </form>
                </div>
            </div>
        );
    }

    return (
        <div>
            {/* Header */}
            <header className={`header ${env.isProd ? 'header-prod' : 'header-test'}`}>
                <h1 className="header-title">{env.label}</h1>
                <div className="header-right">
                    <div className="refresh-indicator">
                        <span>Updated {getTimeSinceRefresh()}</span>
                        <button
                            onClick={() => { setLoading(true); fetchStats(); }}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8', fontSize: '14px' }}
                            disabled={loading}
                        >
                            {loading ? '...' : '↻'}
                        </button>
                    </div>
                    <div className={`budget-indicator ${budgetStatus.class}`}>
                        <span>Budget:</span>
                        <span style={{ fontWeight: 600 }}>{budgetStatus.label}</span>
                    </div>
                    <button className="signout-btn" onClick={() => confirmLeave(handleSignOut)}>Sign out</button>
                </div>
            </header>

            {/* Tab Navigation */}
            <nav className="tab-nav">
                {tabs.map(tab => (
                    <button
                        key={tab.id}
                        className={`tab-btn ${activeTab === tab.id ? 'active' : ''}`}
                        onClick={() => {
                            if (tab.disabled || tab.id === activeTab) return;
                            confirmLeave(() => {
                                // The nav opens Feeds unfiltered; only Home's "Feeds failed" row opens it on 'failing'.
                                if (tab.id === 'feeds') setFeedsFilter('all');
                                setActiveTab(tab.id);
                            });
                        }}
                        disabled={tab.disabled}
                        title={tab.disabled ? 'Coming soon' : ''}
                    >
                        {tab.label}
                    </button>
                ))}
            </nav>

            {/* Main Content */}
            <main className="main-content">
                {error && (
                    <div className="error-banner">
                        <strong>Error loading stats:</strong> {error}
                    </div>
                )}

                {loading && !stats ? (
                    <div className="loading">
                        <div className="spinner"></div>
                        Loading dashboard...
                    </div>
                ) : activeTab === 'home' && stats && (
                    <div className="dashboard-grid">
                        {/* System Health */}
                        <div className="card">
                            <div className="card-header">
                                <h2 className="card-title">
                                    <span>System Health</span>
                                </h2>
                            </div>
                            <div className="card-body">
                                <div className="status-row">
                                    <div className="status-label">
                                        <span className="status-icon">{pipelineStatus.icon === '✓' ? '🟢' : pipelineStatus.icon === '!' ? '🟡' : pipelineStatus.icon === '✗' ? '🔴' : '⚪'}</span>
                                        <span>RSS Pipeline</span>
                                    </div>
                                    <div className={`status-value ${pipelineStatus.class}`}>
                                        {pipelineStatus.label}
                                    </div>
                                </div>
                                <div className="status-row">
                                    <div className="status-label">
                                        <span className="status-icon">{stats.feeds.failed === 0 ? '🟢' : stats.feeds.failed < 3 ? '🟡' : '🔴'}</span>
                                        <span>Active Feeds</span>
                                    </div>
                                    <div className={`status-value ${stats.feeds.failed === 0 ? 'status-ok' : stats.feeds.failed < 3 ? 'status-warning' : 'status-error'}`}>
                                        {stats.feeds.active}/{stats.feeds.total} active
                                    </div>
                                </div>
                                <div className="status-row">
                                    <div className="status-label">
                                        <span className="status-icon">{stats.budget.percent_used < 50 ? '🟢' : stats.budget.percent_used < 80 ? '🟡' : '🔴'}</span>
                                        <span>Daily Budget</span>
                                    </div>
                                    <div className={`status-value ${stats.budget.percent_used < 50 ? 'status-ok' : stats.budget.percent_used < 80 ? 'status-warning' : 'status-error'}`}>
                                        {stats.budget.percent_used}% used
                                    </div>
                                </div>
                                <div className="status-row">
                                    <div className="status-label">
                                        <span className="status-icon">📊</span>
                                        <span>Active Stories</span>
                                    </div>
                                    <div className="status-value status-muted">
                                        {stats.stories.active_count.toLocaleString()}
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Needs Attention */}
                        <div className="card">
                            <div className="card-header">
                                <h2 className="card-title">
                                    <span>Needs Attention</span>
                                    {attentionTotal > 0 && (
                                        <span className="attention-count">{attentionTotal}</span>
                                    )}
                                </h2>
                            </div>
                            <div className="card-body">
                                <div className="attention-item" title="Uncertain Judge pairs waiting for you to merge or dismiss" onClick={() => setActiveTab('judge')}>
                                    <span>Judge pairs to review</span>
                                    <span className={`attention-count ${!judgeReviewCount ? 'zero' : ''}`}>
                                        {judgeReviewCount ?? '—'}
                                    </span>
                                </div>
                                <div className="attention-item" title="Stories flagged for review" onClick={() => setActiveTab('stories')}>
                                    <span>Stories need review</span>
                                    <span className={`attention-count ${stats.needs_attention.breakdown.stories_need_review === 0 ? 'zero' : ''}`}>
                                        {stats.needs_attention.breakdown.stories_need_review}
                                    </span>
                                </div>
                                <div className="attention-item" title="Stories where AI enrichment failed" onClick={() => setActiveTab('stories')}>
                                    <span>Enrichment failures</span>
                                    <span className={`attention-count ${stats.needs_attention.breakdown.stories_enrichment_failed === 0 ? 'zero' : ''}`}>
                                        {stats.needs_attention.breakdown.stories_enrichment_failed}
                                    </span>
                                </div>
                                <div className="attention-item" title="Pardons flagged for review before publish" onClick={() => setActiveTab('pardons')}>
                                    <span>Pardons needs review</span>
                                    <span className={`attention-count ${(stats.needs_attention?.breakdown?.pardons_need_review ?? 0) === 0 ? 'zero' : ''}`}>
                                        {stats.needs_attention?.breakdown?.pardons_need_review ?? 0}
                                    </span>
                                </div>
                                <div className="attention-item" title="Pardons not yet published" onClick={() => setActiveTab('pardons')}>
                                    <span>Pardons unpublished</span>
                                    <span className={`attention-count ${stats.needs_attention.breakdown.pardons_unpublished === 0 ? 'zero' : ''}`}>
                                        {stats.needs_attention.breakdown.pardons_unpublished}
                                    </span>
                                </div>
                                <div className="attention-item" title="SCOTUS cases not yet published" onClick={() => setActiveTab('scotus')}>
                                    <span>SCOTUS unpublished</span>
                                    <span className={`attention-count ${stats.needs_attention.breakdown.scotus_unpublished === 0 ? 'zero' : ''}`}>
                                        {stats.needs_attention.breakdown.scotus_unpublished}
                                    </span>
                                </div>
                                <div className="attention-item" title="SCOTUS cases needing manual review" onClick={() => setActiveTab('scotus')}>
                                    <span>SCOTUS needs review</span>
                                    <span className={`attention-count ${(stats.needs_attention?.breakdown?.scotus_needs_review ?? 0) === 0 ? 'zero' : ''}`}>
                                        {stats.needs_attention?.breakdown?.scotus_needs_review ?? 0}
                                    </span>
                                </div>
                                <div className="attention-item" title="Executive Orders needing manual review" onClick={() => setActiveTab('eos')}>
                                    <span>EOs needs review</span>
                                    <span className={`attention-count ${(stats.needs_attention?.breakdown?.executive_orders_needs_review ?? 0) === 0 ? 'zero' : ''}`}>
                                        {stats.needs_attention?.breakdown?.executive_orders_needs_review ?? 0}
                                    </span>
                                </div>
                                <div className="attention-item" title="Active feeds with 5+ failed fetches in a row" onClick={() => { setFeedsFilter('failing'); setActiveTab('feeds'); }}>
                                    <span>Feeds failed</span>
                                    <span className={`attention-count ${stats.needs_attention.breakdown.feeds_failed === 0 ? 'zero' : ''}`}>
                                        {stats.needs_attention.breakdown.feeds_failed}
                                    </span>
                                </div>
                            </div>
                        </div>

                        {/* Today's Activity */}
                        <div className="card">
                            <div className="card-header">
                                <h2 className="card-title">Today's Activity</h2>
                            </div>
                            <div className="card-body">
                                <div className="activity-stat">
                                    <div className="activity-icon articles">📰</div>
                                    <div>
                                        <div className="activity-number">{stats.articles.today_count}</div>
                                        <div className="activity-label">articles ingested</div>
                                    </div>
                                </div>
                                <div className="activity-stat">
                                    <div className="activity-icon stories">📖</div>
                                    <div>
                                        <div className="activity-number">{stats.stories.created_today}</div>
                                        <div className="activity-label">stories created</div>
                                    </div>
                                </div>
                                <div className="activity-stat">
                                    <div className="activity-icon enriched">🤖</div>
                                    <div>
                                        <div className="activity-number">{stats.budget.openai_calls || 0}</div>
                                        <div className="activity-label">OpenAI calls</div>
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Quick Actions */}
                        <div className="card">
                            <div className="card-header">
                                <h2 className="card-title">Quick Actions</h2>
                            </div>
                            <div className="card-body">
                                <div className="quick-actions">
                                    <button
                                        className="action-btn"
                                        onClick={() => window.open(`https://github.com/AJWolfe18/TTracker/actions/workflows/${pipelineWorkflow}`, '_blank')}
                                    >
                                        🔄 Trigger Pipeline
                                    </button>
                                    <button
                                        className="action-btn"
                                        onClick={() => alert('Manual article submission coming in Phase 2')}
                                        disabled
                                    >
                                        📰 Submit Article
                                    </button>
                                    <button
                                        className="action-btn"
                                        onClick={() => { const ref = (window.SUPABASE_URL || '').match(/\/\/([^.]+)\./)?.[1] || ''; window.open(`https://supabase.com/dashboard/project/${ref}`, '_blank'); }}
                                    >
                                        🗄️ Open Supabase
                                    </button>
                                    <button
                                        className="action-btn"
                                        onClick={() => window.open('https://dev.azure.com/AJWolfe92/TTracker/_backlogs/backlog/TTracker%20Team/Backlog%20items', '_blank')}
                                    >
                                        📋 Open ADO
                                    </button>
                                </div>
                            </div>
                        </div>

                        {/* Content Overview */}
                        <div className="card card-span-2">
                            <div className="card-header">
                                <h2 className="card-title">Content Overview</h2>
                            </div>
                            <div className="card-body">
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '24px' }}>
                                    <div style={{ textAlign: 'center' }}>
                                        <div style={{ fontSize: '32px', fontWeight: '600', color: '#3b82f6' }}>{stats.stories.active_count.toLocaleString()}</div>
                                        <div style={{ color: '#94a3b8', fontSize: '13px' }}>Active Stories</div>
                                    </div>
                                    <div style={{ textAlign: 'center' }}>
                                        <div style={{ fontSize: '32px', fontWeight: '600', color: '#10b981' }}>{stats.articles.total_count.toLocaleString()}</div>
                                        <div style={{ color: '#94a3b8', fontSize: '13px' }}>Total Articles</div>
                                    </div>
                                    <div style={{ textAlign: 'center' }}>
                                        <div style={{ fontSize: '32px', fontWeight: '600', color: '#f59e0b' }}>{stats.pardons.total}</div>
                                        <div style={{ color: '#94a3b8', fontSize: '13px' }}>Pardons ({stats.pardons.published} public)</div>
                                    </div>
                                    <div style={{ textAlign: 'center' }}>
                                        <div style={{ fontSize: '32px', fontWeight: '600', color: '#8b5cf6' }}>{stats.scotus.total}</div>
                                        <div style={{ color: '#94a3b8', fontSize: '13px' }}>SCOTUS Cases ({stats.scotus.published} public)</div>
                                    </div>
                                    <div style={{ textAlign: 'center' }}>
                                        <div style={{ fontSize: '32px', fontWeight: '600', color: '#ec4899' }}>{stats.executive_orders.total}</div>
                                        <div style={{ color: '#94a3b8', fontSize: '13px' }}>Executive Orders</div>
                                    </div>
                                    <div style={{ textAlign: 'center' }}>
                                        <div style={{ fontSize: '32px', fontWeight: '600', color: '#06b6d4' }}>{stats.feeds.total}</div>
                                        <div style={{ color: '#94a3b8', fontSize: '13px' }}>RSS Feeds ({stats.feeds.active} active)</div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {activeTab === 'stories' && (
                    <StoriesTab password={password} supabase={supabase} onReviewChanged={fetchJudgeReviewCount} />
                )}

                {activeTab === 'pardons' && (
                    <PardonsTab password={password} supabase={supabase} />
                )}

                {activeTab === 'feeds' && (
                    <FeedsTab password={password} supabase={supabase} filter={feedsFilter} onFilterChange={setFeedsFilter} onFeedsChanged={fetchStats} />
                )}

                {activeTab === 'fronts' && (
                    <FrontsTab password={password} supabase={supabase} leaveGuardRef={leaveGuardRef} confirmLeave={confirmLeave} />
                )}

                {activeTab === 'skips' && (
                    <SkipsTab password={password} supabase={supabase} />
                )}

                {activeTab === 'social' && (
                    <SocialTab password={password} supabase={supabase} />
                )}

                {activeTab === 'judge' && (
                    <JudgeTab password={password} supabase={supabase} onReviewChanged={fetchJudgeReviewCount} />
                )}

                {activeTab === 'eos' && (
                    <ExecutiveOrdersTab password={password} supabase={supabase} />
                )}

                {activeTab === 'scotus' && (
                    <ScotusTab password={password} supabase={supabase} />
                )}

                {activeTab !== 'home' && activeTab !== 'stories' && activeTab !== 'pardons' && activeTab !== 'scotus' && activeTab !== 'eos' && activeTab !== 'skips' && activeTab !== 'judge' && activeTab !== 'social' && activeTab !== 'feeds' && activeTab !== 'fronts' && (
                    <div className="card">
                        <div className="card-body" style={{ textAlign: 'center', padding: '60px 20px' }}>
                            <div style={{ fontSize: '48px', marginBottom: '16px' }}>🚧</div>
                            <h2 style={{ margin: '0 0 8px', color: '#f8fafc' }}>Coming Soon</h2>
                            <p style={{ color: '#94a3b8', margin: 0 }}>
                                The {tabs.find(t => t.id === activeTab)?.label} tab is under development.
                            </p>
                        </div>
                    </div>
                )}
            </main>

            {leavePrompt && (
                <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) setLeavePrompt(null); }}>
                    <div className="modal-content" role="dialog" aria-modal="true" aria-labelledby="leave-prompt-title" style={{ maxWidth: '440px' }}>
                        <div className="modal-header">
                            <h3 className="modal-title" id="leave-prompt-title">Leave without saving?</h3>
                        </div>
                        <div className="modal-body" style={{ color: '#cbd5e1' }}>
                            This page has changes you have not saved. If you leave now, they are lost.
                        </div>
                        <div className="modal-footer">
                            <button className="btn-secondary" autoFocus onClick={() => setLeavePrompt(null)}>Stay</button>
                            <button className="btn-danger" onClick={() => { const { go } = leavePrompt; setLeavePrompt(null); go(); }}>Leave without saving</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
