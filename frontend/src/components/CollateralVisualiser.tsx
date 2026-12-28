import { stroopsToXlm } from '../lib/format';

interface Props {
  totalBond: bigint | null;
  lockedBond: bigint | null;
  availableBond: bigint | null;
  reservingRequestCount: number | null;
  title?: string;
  subtitle?: string;
  loading?: boolean;
  compact?: boolean;
}

/**
 * Collateral breakdown for a single seller bond (or a clearly-labelled aggregate).
 * All values must come from contract reads; the component never invents totals.
 */
export default function CollateralVisualiser({
  totalBond,
  lockedBond,
  availableBond,
  reservingRequestCount,
  title = 'Seller collateral breakdown',
  subtitle = 'How the deposited bond is currently allocated.',
  loading = false,
  compact = false,
}: Props) {
  const unavailable =
    totalBond === null || lockedBond === null || availableBond === null || reservingRequestCount === null;

  if (unavailable) {
    return (
      <section className={`collateral-card ${compact ? 'collateral-card-compact' : ''}`}>
        <div className="collateral-head">
          <div>
            <p className="eyebrow">Collateral visualiser</p>
            <h3>{title}</h3>
          </div>
        </div>
        <div className="empty">
          {loading ? 'Loading seller collateral from the contract…' : 'Collateral data is currently unavailable.'}
        </div>
      </section>
    );
  }

  const totalIsZero = totalBond <= 0n;
  const safeTotal = totalBond > 0n ? totalBond : 1n;
  // Basis points avoid floating-point drift while still giving smooth bar widths.
  const lockedBps = Number((lockedBond * 10_000n) / safeTotal);
  const availableBps = Math.max(0, 10_000 - lockedBps);
  const lockedPct = (lockedBps / 100).toFixed(2);
  const availablePct = (availableBps / 100).toFixed(2);

  return (
    <section className={`collateral-card ${compact ? 'collateral-card-compact' : ''}`}>
      <div className="collateral-head">
        <div>
          <p className="eyebrow">Collateral visualiser</p>
          <h3>{title}</h3>
          <p className="collateral-subtitle">{subtitle}</p>
        </div>
        <span className="collateral-total-tag">Total bond {stroopsToXlm(totalBond)}</span>
      </div>

      <div
        className="collateral-bar"
        role="img"
        aria-label={
          totalIsZero
            ? 'No seller collateral deposited.'
            : `Available collateral ${availablePct} percent, locked collateral ${lockedPct} percent.`
        }
      >
        {totalIsZero ? (
          <div className="collateral-bar-empty" />
        ) : (
          <>
            <div className="collateral-bar-available" style={{ width: `${availableBps / 100}%` }} />
            <div className="collateral-bar-locked" style={{ width: `${lockedBps / 100}%` }} />
          </>
        )}
      </div>

      <div className="collateral-legend" aria-hidden="true">
        <span>
          <i className="legend-dot legend-dot-available" /> Available {totalIsZero ? '0%' : `${availablePct}%`}
        </span>
        <span>
          <i className="legend-dot legend-dot-locked" /> Locked {totalIsZero ? '0%' : `${lockedPct}%`}
        </span>
      </div>

      <div className="collateral-cells">
        <div className="collateral-cell">
          <span>Total seller bond</span>
          <strong>{stroopsToXlm(totalBond)}</strong>
        </div>
        <div className="collateral-cell">
          <span>Locked collateral</span>
          <strong>{stroopsToXlm(lockedBond)}</strong>
        </div>
        <div className="collateral-cell collateral-cell-accent">
          <span>Available collateral</span>
          <strong>{stroopsToXlm(availableBond)}</strong>
        </div>
        <div className="collateral-cell">
          <span>Active requests reserving bond</span>
          <strong>
            {reservingRequestCount} {reservingRequestCount === 1 ? 'request' : 'requests'}
          </strong>
        </div>
      </div>

      {!compact && (
        <div className="collateral-notes">
          <p>
            <strong>Available collateral</strong> is the portion of the seller&apos;s deposited bond
            that is not currently reserved against active requests (requests that have not yet
            closed).
          </p>
          <p>
            <strong>Locked collateral</strong> is reserved against those active requests and becomes
            available again according to the contract&apos;s closure rules. It is{' '}
            <strong>not money already paid to buyers</strong>; compensation only moves if the
            administrator resolves a dispute and awards 0 to the request&apos;s reserved bond.
          </p>
        </div>
      )}
    </section>
  );
}
