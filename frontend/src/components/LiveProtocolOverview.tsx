import type { LedgerData } from '../contract/client';
import { utcDateTime, utcTimestamp } from '../lib/format';
import { deriveProtocolStats } from '../lib/protocol';

interface Props {
  data: LedgerData;
  onRefresh: () => void | Promise<void>;
  /** Optional compact rendering for reuse inside public pages. */
  showCollateralNote?: boolean;
}

function formatXlm(value: bigint | null): string {
  if (value === null) return 'Unavailable';
  const whole = value / 10_000_000n;
  const frac = (value % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
  return `${whole}${frac ? `.${frac}` : ''} XLM`;
}

function formatCount(value: number | null): string {
  return value === null ? 'Unavailable' : value.toLocaleString();
}

export default function LiveProtocolOverview({ data, onRefresh, showCollateralNote = true }: Props) {
  const stats = deriveProtocolStats(data);
  const loaded = stats.loaded;
  const firstLoad = !loaded && data.loading;
  const failedFirstLoad = !loaded && !!data.error && !data.loading;
  const stale = loaded && !!data.error;

  const metrics: { label: string; value: string; note: string; accent?: boolean }[] = [
    {
      label: 'Registered sellers (observed)',
      value: formatCount(stats.observedSellers),
      note: 'Sellers discovered via commitments and the connected wallet',
    },
    {
      label: 'Total seller collateral',
      value: formatXlm(stats.totalCollateral),
      note: 'Sum of observed seller total_bond',
    },
    {
      label: 'Locked collateral',
      value: formatXlm(stats.lockedCollateral),
      note: 'Reserved from seller bonds against requests that are not yet closed',
      accent: true,
    },
    {
      label: 'Available collateral',
      value: formatXlm(stats.availableCollateral),
      note: 'total_bond − locked_bond across observed sellers',
    },
    {
      label: 'Active commitments',
      value: formatCount(stats.activeCommitments),
      note: `${formatCount(stats.totalCommitments)} observed commitment records in total`,
    },
    {
      label: 'Active requests',
      value: formatCount(stats.activeRequests),
      note: 'Status Active — awaiting delivery evidence',
    },
    {
      label: 'Resolved requests',
      value: formatCount(stats.resolvedRequests),
      note: 'Status Released — terminal state with a closure path',
    },
  ];

  return (
    <section className="live-overview" aria-labelledby="live-overview-title">
      <div className="section-topline">
        <div>
          <p className="eyebrow">Live protocol overview</p>
          <h2 id="live-overview-title">Read directly from the Stellar Testnet contract</h2>
        </div>
        <div className="overview-controls">
          <span className="testnet-badge">Stellar Testnet</span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void onRefresh()}
            disabled={data.loading}
          >
            {data.loading ? 'Refreshing…' : 'Refresh live data'}
          </button>
        </div>
      </div>

      {firstLoad && (
        <div className="overview-state" role="status" aria-live="polite">
          <span className="state-spinner" aria-hidden="true" />
          <div>
            <strong>Reading the deployed contract…</strong>
            <p>Fetching ledger health, commitments, requests, seller bonds and the arbitrator from Soroban RPC.</p>
          </div>
        </div>
      )}

      {failedFirstLoad && (
        <div className="error-box overview-error" role="alert">
          <div>
            <strong>Live protocol data is unavailable.</strong>
            <p>{data.error}</p>
            <p>No values are shown rather than displaying stale or sample statistics as live.</p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void onRefresh()}>
            Retry read
          </button>
        </div>
      )}

      {loaded && (
        <>
          <div className="overview-meta">
            <span>
              <strong>Last successful update:</strong>{' '}
              {data.lastUpdated !== null ? utcDateTime(data.lastUpdated) : 'Unavailable'}
            </span>
            {data.health && (
              <span>
                <strong>Ledger:</strong> {data.health.latestLedger.toLocaleString()} ·{' '}
                {utcTimestamp(data.health.closeTime)} · RPC {data.health.status}
              </span>
            )}
            {data.loading && <span className="overview-refreshing">Refreshing…</span>}
          </div>

          {stale && (
            <div className="overview-stale" role="status">
              <span>
                The latest refresh failed, so these values are the last successful snapshot from{' '}
                {data.lastUpdated !== null ? utcDateTime(data.lastUpdated) : 'an earlier read'}.
                Error: {data.error}
              </span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void onRefresh()}>
                Retry refresh
              </button>
            </div>
          )}

          <div className="metric-grid overview-grid">
            {metrics.map((metric) => (
              <div key={metric.label} className={`metric ${metric.accent ? 'metric-accent' : ''}`}>
                <span className="metric-label">{metric.label}</span>
                <strong className="metric-value">{metric.value}</strong>
                <span className="metric-note">{metric.note}</span>
              </div>
            ))}
          </div>

          {showCollateralNote && (
            <div className="overview-limitations">
              <p>
                <strong>Verified scope and limitation:</strong> the deployed contract exposes per-record
                getters but no global seller/commitment/request counters. This page probes request and
                commitment IDs starting at 1 until the first missing record and reads each commitment&apos;s
                seller. A seller with no commitment is only observable when they are the connected wallet.
                Historical events are not indexed, so no fabricated totals or activity are added.
              </p>
              <p>
                <strong>Status split:</strong> {formatCount(stats.submittedRequests)} submitted (in buyer
                review), {formatCount(stats.disputedRequests)} disputed,{' '}
                {formatCount(stats.inFlightRequests)} not yet closed.
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
