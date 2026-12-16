import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { backend } from '../services/backend';
import AuctionCard from '../components/AuctionCard';
import usePageTitle from '../hooks/usePageTitle';
import useWatchlistToggle from '../hooks/useWatchlistToggle';
import { useLiveRefresh, useRealtimeEvent } from '../hooks/useRealtime';
import { watchAuctionList } from '../services/realtime';
import { applyListMessage } from '../utils/liveUpdates';
import { formatDateTime } from '../utils/formatTime';
import { getErrorCode } from '../utils/errorHandler';
import { idOf, sameId } from '../utils/ids';

const PAGE_LIMIT = 12;
/** How often the list is loaded again while there is no live connection. */
const REFRESH_MS = 30000;
/** The filters in the order they are shown. `all` sends no status to the server. */
const FILTERS = ['live', 'upcoming', 'sold', 'ended', 'all'];
const DEFAULT_FILTER = 'live';
/** Never shown to the public, even when a live message turns a card into one. */
const HIDDEN_STATUSES = ['cancelled', 'draft'];

/**
 * True when the server says there is no such dealer page: no dealer with this id, or
 * an id that cannot be one (the page sends nothing else the server could refuse).
 * @param {*} err
 * @returns {boolean}
 */
function isMissing(err) {
  const status = err?.response?.status;
  return getErrorCode(err) === 'DEALER_NOT_FOUND' || status === 404 || status === 400;
}

function CheckIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4 shrink-0">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.7-9.3a1 1 0 00-1.4-1.4L9 10.58 7.7 9.3a1 1 0 00-1.4 1.4l2 2a1 1 0 001.4 0l4-4z"
      />
    </svg>
  );
}

/**
 * A verified dealer's public page (route: /dealers/:id): who they are (business
 * name, when they were verified, since when they are on the site, how many sales
 * they completed) and their auctions as the cards of the auctions page, filtered by
 * status and paged. The filter and the page live in the address (`?status=&page=`),
 * so a link to "this dealer's sold cars" can be shared. The list is kept current by
 * the same live messages the auctions page listens to, and loaded again every 30
 * seconds while there is no live connection.
 */
export default function Dealer() {
  const { id } = useParams();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { renderWatchAction, watchError } = useWatchlistToggle();

  const askedStatus = searchParams.get('status');
  const filter = FILTERS.includes(askedStatus) ? askedStatus : DEFAULT_FILTER;
  const page = Math.max(1, Number.parseInt(searchParams.get('page'), 10) || 1);

  const [dealer, setDealer] = useState(null);
  const [list, setList] = useState(null); // { items, total, page, pages } | null
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [missing, setMissing] = useState(false);
  // A response to an earlier request (another filter or page, an older refresh) is discarded.
  const requestSeq = useRef(0);
  // Loads the visitor is waiting for (first view, a filter, a page) that are under way.
  const awaited = useRef(0);
  const listTop = useRef(null);

  usePageTitle(missing ? t('dealer.notFound.title') : dealer?.businessName);

  // Another dealer: nothing of the previous one stays on screen.
  useEffect(() => {
    setDealer(null);
    setList(null);
    setMissing(false);
    setFailed(false);
  }, [id]);

  /** `quiet`: a refresh behind the scenes, which leaves what is shown alone if it fails. */
  const load = useCallback(
    async ({ quiet = false } = {}) => {
      // A load the visitor is waiting for is already bringing fresh data: a refresh
      // must not replace it (if the refresh failed, the page would show nothing).
      if (quiet && awaited.current > 0) return;
      const seq = ++requestSeq.current;
      if (!quiet) {
        awaited.current += 1;
        setLoading(true);
      }
      try {
        const res = await backend.dealer(id, {
          status: filter === 'all' ? undefined : filter,
          page,
          limit: PAGE_LIMIT,
        });
        if (seq !== requestSeq.current) return;
        setDealer(res.dealer);
        setList(res.auctions);
        setFailed(false);
        setMissing(false);
      } catch (err) {
        if (seq !== requestSeq.current) return;
        if (isMissing(err)) setMissing(true);
        else if (!quiet) setFailed(true);
      } finally {
        if (!quiet) awaited.current -= 1;
        if (seq === requestSeq.current) setLoading(false);
      }
    },
    [filter, id, page]
  );

  useEffect(() => {
    load();
  }, [load]);

  // The address asked for a page past the last one (an old link, or cars that left the list).
  const lastPage = list?.pages || 0;
  const loadedPage = list?.page || 0;
  useEffect(() => {
    if (lastPage > 0 && loadedPage === page && page > lastPage) {
      const next = new URLSearchParams(searchParams);
      if (lastPage > 1) next.set('page', String(lastPage));
      else next.delete('page');
      setSearchParams(next, { replace: true });
    }
  }, [lastPage, loadedPage, page, searchParams, setSearchParams]);

  // Live: the same messages the auctions page listens to. The timer only runs while
  // the live connection is down, or when the server has none.
  const refresh = useCallback(() => {
    if (!missing) load({ quiet: true });
  }, [load, missing]);
  useLiveRefresh(refresh, REFRESH_MS, { enabled: !missing, reloadOnConnect: false });
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => watchAuctionList(() => refreshRef.current()), []);

  // Several messages can come together (a scheduled sale opening): wait a moment and ask once.
  const refreshTimer = useRef(null);
  const refreshSoon = useCallback(() => {
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => refreshRef.current(), 400 + Math.random() * 600);
  }, []);
  useEffect(() => () => clearTimeout(refreshTimer.current), []);

  const itemsRef = useRef([]);
  itemsRef.current = list?.items || [];
  useRealtimeEvent('list:update', (message) => {
    setList((prev) => {
      if (!prev) return prev;
      const items = applyListMessage(prev.items || [], message);
      return items === prev.items ? prev : { ...prev, items };
    });
    // A card whose state changed (sold, ended, paused) may belong under another filter now.
    if (message?.status && itemsRef.current.some((item) => sameId(item, message.auctionId))) refreshSoon();
  });
  // A new auction may or may not be this dealer's: the server is asked.
  useRealtimeEvent('list:new', refreshSoon);

  const changeFilter = (next) => {
    const params = new URLSearchParams(searchParams);
    if (next === DEFAULT_FILTER) params.delete('status');
    else params.set('status', next);
    params.delete('page');
    setSearchParams(params, { replace: true });
  };

  const goToPage = (next) => {
    const params = new URLSearchParams(searchParams);
    if (next > 1) params.set('page', String(next));
    else params.delete('page');
    setSearchParams(params, { replace: true });
    listTop.current?.scrollIntoView({ block: 'start' });
  };

  if (missing) {
    return (
      <section className="mx-auto w-full max-w-xl px-4 py-16">
        <div className="ui-card ui-card-pad space-y-4 text-center">
          <h1 className="break-words text-2xl font-bold text-ink">{t('dealer.notFound.title')}</h1>
          <p className="ui-muted">{t('dealer.notFound.text')}</p>
          <Link to="/auctions" className="ui-btn-primary">{t('dealer.notFound.back')}</Link>
        </div>
      </section>
    );
  }

  if (!dealer) {
    return (
      <section className="mx-auto w-full max-w-xl px-4 py-16 text-center">
        {failed && !loading ? (
          <div role="alert" className="ui-alert-error space-y-3">
            <p>{t('dealer.failedToLoad')}</p>
            <button type="button" onClick={() => load()} className="ui-btn-ghost">{t('dealer.retry')}</button>
          </div>
        ) : (
          <p role="status" className="ui-muted">{t('common.loading')}</p>
        )}
      </section>
    );
  }

  const items = (list?.items || []).filter((item) => !HIDDEN_STATUSES.includes(item.status));
  const pages = list?.pages || 0;
  const shownPage = Math.min(page, Math.max(pages, 1));
  const completedSales = Number(dealer.completedSales) || 0;

  return (
    <div className="mx-auto w-full min-w-0 max-w-full space-y-8 px-4 py-10 sm:px-6 lg:max-w-7xl">
      <header className="ui-card ui-card-pad space-y-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <h1 className="min-w-0 break-words text-2xl font-bold text-ink sm:text-3xl">
            <bdi>{dealer.businessName}</bdi>
          </h1>
          {dealer.verifiedAt && (
            <span className="ui-badge-success shrink-0">
              <CheckIcon />
              {t('dealer.verifiedBadge')}
            </span>
          )}
        </div>
        <ul role="list" className="flex flex-col gap-x-6 gap-y-1 text-sm text-ink-muted sm:flex-row sm:flex-wrap">
          {dealer.verifiedAt && (
            <li>{t('dealer.verifiedOn', { date: formatDateTime(dealer.verifiedAt, i18n.language, { dateStyle: 'long' }) })}</li>
          )}
          {dealer.memberSince && (
            <li>
              {t('dealer.memberSince', {
                date: formatDateTime(dealer.memberSince, i18n.language, { month: 'long', year: 'numeric' }),
              })}
            </li>
          )}
          {/* A dealer who has just joined is not introduced by a zero. */}
          {completedSales > 0 && <li>{t('dealer.completedSales', { count: completedSales })}</li>}
        </ul>
      </header>

      <section ref={listTop} aria-labelledby="dealer-auctions-title" className="scroll-mt-24 space-y-4">
        <h2 id="dealer-auctions-title" className="ui-title text-xl">{t('dealer.auctionsTitle')}</h2>

        <div role="group" aria-label={t('dealer.filterLabel')} className="flex flex-wrap gap-2">
          {FILTERS.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => changeFilter(key)}
              className={filter === key ? 'ui-btn-primary' : 'ui-btn-ghost'}
            >
              {t(`dealer.filter.${key}`)}
            </button>
          ))}
        </div>

        {(failed || watchError) && (
          <div role="alert" className="ui-alert-error">{failed ? t('dealer.failedToLoad') : watchError}</div>
        )}

        <div aria-busy={loading} className={loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
          {items.length === 0 ? (
            <p role="status" className="ui-card ui-card-pad ui-muted text-center">
              {loading ? t('common.loading') : t(`dealer.empty.${filter}`)}
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
              {items.map((auction, index) => (
                <div key={idOf(auction)} className="border-animated h-full min-w-0 rounded-2xl">
                  <AuctionCard
                    index={index}
                    auction={auction}
                    action={renderWatchAction(auction)}
                    onClick={() => navigate(`/auctions/${idOf(auction)}`)}
                  />
                </div>
              ))}
            </div>
          )}
        </div>

        {pages > 1 && (
          <nav aria-label={t('dealer.pagination.label')} className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              className="ui-btn-ghost"
              disabled={loading || shownPage <= 1}
              onClick={() => goToPage(shownPage - 1)}
            >
              {t('dealer.pagination.previous')}
            </button>
            <span className="text-sm text-ink-muted">
              {t('dealer.pagination.status', { page: shownPage, pages })}
            </span>
            <button
              type="button"
              className="ui-btn-ghost"
              disabled={loading || shownPage >= pages}
              onClick={() => goToPage(shownPage + 1)}
            >
              {t('dealer.pagination.next')}
            </button>
          </nav>
        )}
      </section>
    </div>
  );
}
