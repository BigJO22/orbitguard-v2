import { useState, type FormEvent } from 'react';
import type { xdr } from '@stellar/stellar-sdk';
import {
  arg,
  type LedgerData,
  type ProtectedRequest,
  type RequestClosure,
  type RequestStatus,
  type ServiceCommitment,
  type SellerInfo,
} from '../contract/client';
import { BOND_TOKEN_ID, CONTRACT_ID } from '../contract/config';
import type { TxState } from '../contract/useTransaction';
import { shortAddress, stroopsToXlm, utcTimestamp } from '../lib/format';
import { deriveProtocolStats, reservingRequestsForSeller, stellarExpertTxUrl } from '../lib/protocol';
import type { WalletApi } from '../wallet/useWallet';
import CollateralVisualiser from './CollateralVisualiser';
import LiveProtocolOverview from './LiveProtocolOverview';

export type Screen =
  | 'home'
  | 'how-it-works'
  | 'explorer'
  | 'docs'
  | 'security'
  | 'about'
  | 'dashboard'
  | 'seller'
  | 'commitments'
  | 'requests'
  | 'new-request'
  | 'disputes'
  | 'details';

const DAY = 86_400n;
const RESPONSE_PERIOD = 2n * DAY;
const ARBITRATION_GRACE = 1n * DAY;
const MAX_DURATION = 30n * DAY;
const MAX_ACTIVE_REQUESTS = 5;
const STROOPS_PER_XLM = 10_000_000n;

const STAGES = [
  { id: 'preparing', label: 'Preparing transaction' },
  { id: 'awaiting-signature', label: 'Waiting for wallet signature' },
  { id: 'submitting', label: 'Submitting to Stellar' },
  { id: 'confirming', label: 'Confirming transaction' },
  { id: 'success', label: 'Confirmed on Testnet' },
] as const;

interface Props {
  data: LedgerData;
  wallet: WalletApi;
  tx: TxState;
  busy: boolean;
  runTx: (
    label: string,
    method: string,
    args: xdr.ScVal[],
    address: string,
  ) => Promise<void>;
  resetTx: () => void;
  screen: Screen;
  onNavigate: (next: Screen) => void;
  onRefresh: () => void | Promise<void>;
}

function parseXlm(input: string, allowZero = false): bigint | null {
  const value = input.trim();
  if (!/^\d+(\.\d{1,7})?$/.test(value)) return null;
  const [whole, frac = ''] = value.split('.');
  const stroops = BigInt(whole) * STROOPS_PER_XLM + BigInt(frac.padEnd(7, '0'));
  if (!allowZero && stroops === 0n) return null;
  return stroops;
}

function formatDuration(seconds: bigint): string {
  const total = Number(seconds);
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${Math.max(total, 0)}s`;
}

function relativeTo(seconds: bigint | null, now: bigint): string {
  if (seconds === null) return '—';
  const diff = seconds - now;
  return diff > 0n
    ? `${formatDuration(diff)} remaining`
    : `${formatDuration(-diff)} ago`;
}

/** Relative suffix for closed requests omits future countdowns that no longer apply. */
function relativeSuffix(seconds: bigint | null, now: bigint, closed: boolean): string {
  if (seconds === null) return '';
  if (closed && seconds > now) return '';
  return ` · ${relativeTo(seconds, now)}`;
}

function toDatetimeLocal(seconds: bigint): string {
  // datetime-local inputs interpret their value in the browser's local timezone,
  // so format local components rather than slicing the UTC ISO string.
  const date = new Date(Number(seconds) * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function statusClass(status: RequestStatus): string {
  if (status === 'Disputed') return 'tag-selected';
  if (status === 'Submitted') return 'tag-gold';
  return '';
}

function TxPanel({ tx, reset }: { tx: TxState; reset: () => void }) {
  if (tx.phase === 'idle') return null;
  const currentIndex = STAGES.findIndex((s) => s.id === tx.phase);
  return (
    <section className="tx-panel" aria-live="polite" aria-label="Transaction status">
      <div className="tx-panel-head">
        <div>
          <p className="eyebrow">Transaction</p>
          <h3>{tx.label ?? 'Contract transaction'}</h3>
          {tx.method && <p className="tx-method">{tx.method}</p>}
        </div>
        <button type="button" className="btn btn-quiet" onClick={reset}>
          Dismiss
        </button>
      </div>
      <ol className="tx-stages">
        {STAGES.map((stage, index) => {
          const state =
            tx.phase === 'success' || (currentIndex >= 0 && index < currentIndex)
              ? 'done'
              : index === currentIndex
                ? 'active'
                : 'pending';
          return (
            <li key={stage.id} className={`tx-stage tx-stage-${state}`}>
              <span className="tx-stage-dot" aria-hidden="true" />
              <span>{stage.label}</span>
            </li>
          );
        })}
      </ol>
      {tx.phase === 'error' && (
        <div className="error-box" role="alert" style={{ marginBottom: 0 }}>
          <strong>Transaction not confirmed.</strong> {tx.error}
        </div>
      )}
      {tx.phase === 'success' && tx.hash && (
        <p className="tx-success">
          Confirmed on Stellar Testnet. Transaction hash:{' '}
          <span className="mono">{tx.hash}</span>{' '}
          <a href={stellarExpertTxUrl(tx.hash)} target="_blank" rel="noreferrer">
            View on Stellar Expert →
          </a>
        </p>
      )}
    </section>
  );
}

function ActionButton({
  label,
  disabled,
  reason,
  variant = '',
  onClick,
}: {
  label: string;
  disabled: boolean;
  reason?: string | null;
  variant?: string;
  onClick: () => void;
}) {
  return (
    <div className="action-wrap">
      <button
        type="button"
        className={`btn ${variant}`.trim()}
        disabled={disabled}
        onClick={onClick}
      >
        {label}
      </button>
      {disabled && reason && <span className="action-reason">{reason}</span>}
    </div>
  );
}

export default function ProtocolConsole({
  data,
  wallet,
  tx,
  busy,
  runTx,
  resetTx,
  screen,
  onNavigate,
  onRefresh,
}: Props) {
  const [selectedRequestId, setSelectedRequestId] = useState<number>(1);
  const [requestFilter, setRequestFilter] = useState<'all' | 'buyer' | 'seller' | 'disputed'>('all');
  const [commitmentFilter, setCommitmentFilter] = useState<'all' | 'mine'>('all');
  const [selectedCommitmentId, setSelectedCommitmentId] = useState<number | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Form state
  const [depositAmount, setDepositAmount] = useState('');
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [termsHash, setTermsHash] = useState('');
  const [bondPerRequest, setBondPerRequest] = useState('');
  const [deadlineLocal, setDeadlineLocal] = useState('');
  const [evidenceHash, setEvidenceHash] = useState('');
  const [responseHash, setResponseHash] = useState('');
  const [compensationXlm, setCompensationXlm] = useState('0');

  const now = data.health?.closeTime ?? BigInt(Math.floor(Date.now() / 1000));
  const address = wallet.address;
  const ready = wallet.status === 'connected' && !!address;
  const isAdmin = !!address && !!data.admin && address === data.admin;
  const noWalletReason =
    wallet.status === 'wrong-network'
      ? 'Switch your wallet to Stellar Testnet first.'
      : ready
        ? null
        : 'Connect a Stellar wallet on Testnet to sign transactions.';
  const canTransact = ready && wallet.status === 'connected' && !busy;

  const sellers: Record<string, SellerInfo> = data.sellers;
  const availableOf = (sellerAddress: string): bigint | null => {
    const info = sellers[sellerAddress];
    return info ? info.total_bond - info.locked_bond : null;
  };
  const myAvailable = data.seller
    ? data.seller.total_bond - data.seller.locked_bond
    : null;

  const selectedRequest = data.requests.find((r) => Number(r.id) === selectedRequestId) ?? null;
  const selectedClosure: RequestClosure | null = selectedRequest
    ? (data.closures[Number(selectedRequest.id)] ?? null)
    : null;
  const activeCommitments = data.commitments.filter((c) => c.active);

  const navigate = (next: Screen, requestId?: number) => {
    if (requestId !== undefined) setSelectedRequestId(requestId);
    onNavigate(next);
  };

  const act = (label: string, method: string, args: xdr.ScVal[]) => {
    if (!address || !canTransact) return;
    void runTx(label, method, args, address);
  };

  const handleForm = (
    event: FormEvent,
    label: string,
    method: string,
    buildArgs: () => xdr.ScVal[],
  ) => {
    event.preventDefault();
    if (!address || !canTransact) return;
    let args: xdr.ScVal[];
    try {
      args = buildArgs();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Invalid form input.');
      return;
    }
    setFormError(null);
    act(label, method, args);
  };

  const renderSellerBond = () => (
    <div className="screen-stack">
      <div className="screen-intro">
        <p className="eyebrow">Seller collateral</p>
        <h3>Manage your XLM bond</h3>
        <p>
          OrbitGuard holds <strong>seller collateral only</strong> in native XLM (SAC{' '}
          <span className="mono">{BOND_TOKEN_ID}</span>). Buyer payments are never escrowed by
          this contract. Locked bond backs requests currently in flight; available bond is{' '}
          <strong>total_bond − locked_bond</strong>.
        </p>
      </div>

      <div className="stat-grid">
        <div className="stat">
          <span className="stat-label">Native XLM balance</span>
          <strong>
            {!ready ? '—' : data.xlmBalance === null ? 'Unfunded' : stroopsToXlm(data.xlmBalance)}
          </strong>
        </div>
        <div className="stat">
          <span className="stat-label">Total bond</span>
          <strong>{data.seller ? stroopsToXlm(data.seller.total_bond) : '—'}</strong>
        </div>
        <div className="stat">
          <span className="stat-label">Locked bond</span>
          <strong>{data.seller ? stroopsToXlm(data.seller.locked_bond) : '—'}</strong>
        </div>
        <div className="stat stat-gold">
          <span className="stat-label">Available bond</span>
          <strong>{myAvailable === null ? '—' : stroopsToXlm(myAvailable)}</strong>
        </div>
      </div>

      {data.seller && address && (
        <CollateralVisualiser
          totalBond={data.seller.total_bond}
          lockedBond={data.seller.locked_bond}
          availableBond={data.seller.total_bond - data.seller.locked_bond}
          reservingRequestCount={reservingRequestsForSeller(data.requests, address)}
          title="Your seller bond"
          subtitle="How your deposited native XLM bond is currently allocated in the contract."
          loading={data.loading}
        />
      )}

      {!ready && <div className="notice">Connect a Testnet wallet to manage seller collateral.</div>}

      <div className="panel-grid">
        <form
          className="action-card"
          onSubmit={(event) =>
            handleForm(event, 'Register seller', 'register_seller', () => [
              arg.address(address!),
            ])
          }
        >
          <h4>1 · Register seller</h4>
          <p>Create your seller record on the contract before depositing a bond.</p>
          <ActionButton
            label="register_seller"
            disabled={!canTransact || !!data.seller}
            reason={
              noWalletReason ??
              (data.seller ? 'This address is already registered (error #3).' : null)
            }
            onClick={() => act('Register seller', 'register_seller', [arg.address(address!)])}
          />
        </form>

        <form
          className="action-card"
          onSubmit={(event) =>
            handleForm(event, 'Deposit XLM bond', 'deposit_bond', () => [
              arg.address(address!),
              arg.i128(parseXlm(depositAmount) ?? 0n),
            ])
          }
        >
          <h4>2 · Deposit XLM bond</h4>
          <p>Transfer native XLM from your wallet to the contract as seller collateral.</p>
          <label className="field">
            <span>Amount (XLM)</span>
            <input
              type="text"
              inputMode="decimal"
              placeholder="e.g. 25"
              value={depositAmount}
              onChange={(e) => setDepositAmount(e.target.value)}
            />
          </label>
          <button
            type="submit"
            className="btn"
            disabled={
              !canTransact ||
              !data.seller ||
              parseXlm(depositAmount) === null ||
              (data.xlmBalance !== null && parseXlm(depositAmount)! >= data.xlmBalance)
            }
          >
            deposit_bond
          </button>
          {!data.seller && <span className="action-reason">Register as a seller first.</span>}
          {data.xlmBalance === null && ready && (
            <span className="action-reason">Your Testnet account is not funded.</span>
          )}
          {parseXlm(depositAmount) !== null &&
            data.xlmBalance !== null &&
            parseXlm(depositAmount)! >= data.xlmBalance && (
              <span className="action-reason">
                Leave at least 1 XLM for the base reserve and transaction fees.
              </span>
            )}
        </form>

        <form
          className="action-card"
          onSubmit={(event) =>
            handleForm(event, 'Withdraw available bond', 'withdraw_bond', () => [
              arg.address(address!),
              arg.i128(parseXlm(withdrawAmount) ?? 0n),
            ])
          }
        >
          <h4>3 · Withdraw available bond</h4>
          <p>Withdraw collateral that is not currently locked by an active request.</p>
          <label className="field">
            <span>Amount (XLM)</span>
            <input
              type="text"
              inputMode="decimal"
              placeholder="e.g. 10"
              value={withdrawAmount}
              onChange={(e) => setWithdrawAmount(e.target.value)}
            />
          </label>
          <button
            type="submit"
            className="btn btn-secondary"
            disabled={
              !canTransact ||
              !data.seller ||
              myAvailable === null ||
              myAvailable <= 0n ||
              parseXlm(withdrawAmount) === null ||
              (myAvailable !== null && parseXlm(withdrawAmount)! > myAvailable)
            }
          >
            withdraw_bond
          </button>
          {parseXlm(withdrawAmount) !== null &&
            myAvailable !== null &&
            parseXlm(withdrawAmount)! > myAvailable && (
              <span className="action-reason">Exceeds available bond (error #6).</span>
            )}
        </form>

        <div className="action-card">
          <h4>TTL maintenance</h4>
          <p>
            Permissionless TTL-only extension of your seller record. It never changes balances or
            request state and cannot restore archived entries.
          </p>
          <ActionButton
            label="refresh_seller_ttl"
            variant="btn-quiet"
            disabled={!canTransact || !data.seller}
            reason={noWalletReason ?? (!data.seller ? 'Not registered.' : null)}
            onClick={() =>
              act('Refresh seller TTL', 'refresh_seller_ttl', [arg.address(address!)])
            }
          />
        </div>
      </div>
    </div>
  );

  const renderCommitments = () => {
    const list =
      commitmentFilter === 'mine' && address
        ? data.commitments.filter((c) => c.seller === address)
        : data.commitments;
    return (
      <div className="screen-stack">
        <div className="screen-intro">
          <p className="eyebrow">Service commitments</p>
          <h3>Publish and manage commitments</h3>
          <p>
            A commitment specifies a 32-byte terms hash and the bond amount reserved per request.
            Creating a commitment does not lock collateral; collateral is reserved when a buyer
            opens a request. Sellers need sufficient available bond for buyers to open requests.
          </p>
        </div>

        <form
          className="action-card form-wide"
          onSubmit={(event) =>
            handleForm(event, 'Create service commitment', 'create_commitment', () => [
              arg.address(address!),
              arg.bytes32(termsHash),
              arg.i128(parseXlm(bondPerRequest) ?? 0n),
            ])
          }
        >
          <h4>Create a commitment</h4>
          <div className="form-row">
            <label className="field">
              <span>Terms hash (64 hex characters / 32 bytes)</span>
              <input
                type="text"
                className="mono"
                placeholder="SHA-256 hex digest of your service terms"
                value={termsHash}
                onChange={(e) => setTermsHash(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Bond per request (XLM)</span>
              <input
                type="text"
                inputMode="decimal"
                placeholder="e.g. 10"
                value={bondPerRequest}
                onChange={(e) => setBondPerRequest(e.target.value)}
              />
            </label>
          </div>
          <button
            type="submit"
            className="btn"
            disabled={
              !canTransact ||
              !data.seller ||
              parseXlm(bondPerRequest) === null ||
              !/^[0-9a-f]{64}$/i.test(termsHash.trim().replace(/^0x/i, ''))
            }
          >
            create_commitment
          </button>
          {noWalletReason && <span className="action-reason">{noWalletReason}</span>}
          {!noWalletReason && !data.seller && (
            <span className="action-reason">Register and deposit bond on the Seller bond screen first.</span>
          )}
          {parseXlm(bondPerRequest) !== null &&
            myAvailable !== null &&
            parseXlm(bondPerRequest)! > myAvailable && (
              <span className="action-reason">
                Your available bond is {stroopsToXlm(myAvailable)}. Deposit more collateral before
                buyers can open requests against this commitment.
              </span>
            )}
        </form>

        <div className="panel-head compact">
          <div>
            <p className="eyebrow">On-chain commitments</p>
            <h4>{list.length} commitment{list.length === 1 ? '' : 's'}</h4>
          </div>
          <div className="filter-row">
            <button
              type="button"
              className={`chip ${commitmentFilter === 'all' ? 'chip-active' : ''}`}
              onClick={() => setCommitmentFilter('all')}
            >
              All
            </button>
            <button
              type="button"
              className={`chip ${commitmentFilter === 'mine' ? 'chip-active' : ''}`}
              onClick={() => setCommitmentFilter('mine')}
            >
              Mine
            </button>
          </div>
        </div>

        {list.length === 0 ? (
          <div className="empty">No commitments match this filter.</div>
        ) : (
          <ul className="data-list">
            {list.map((c: ServiceCommitment) => {
              const isMine = !!address && c.seller === address;
              const sellerAvail = availableOf(c.seller);
              return (
                <li className="data-card" key={c.id.toString()}>
                  <div className="data-card-head">
                    <strong>Commitment #{c.id.toString()}</strong>
                    <span className={`tag ${c.active ? 'tag-gold' : ''}`}>
                      {c.active ? 'Active' : 'Inactive'}
                    </span>
                  </div>
                  <dl className="list-meta">
                    <div className="meta-item">
                      <dt>Seller</dt>
                      <dd className="mono">{c.seller}</dd>
                    </div>
                    <div className="meta-item">
                      <dt>Bond per request</dt>
                      <dd>{stroopsToXlm(c.bond_per_request)}</dd>
                    </div>
                    <div className="meta-item">
                      <dt>Terms hash</dt>
                      <dd className="mono">{c.terms_hash}</dd>
                    </div>
                    <div className="meta-item">
                      <dt>Created</dt>
                      <dd>{utcTimestamp(c.created_at)}</dd>
                    </div>
                    <div className="meta-item">
                      <dt>Seller available bond</dt>
                      <dd>
                        {sellerAvail === null
                          ? 'Seller not registered'
                          : stroopsToXlm(sellerAvail)}
                      </dd>
                    </div>
                  </dl>
                  <div className="card-actions">
                    {c.active && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => {
                          setSelectedCommitmentId(Number(c.id));
                          navigate('new-request');
                        }}
                      >
                        Open a request →
                      </button>
                    )}
                    {isMine &&
                      (c.active ? (
                        <ActionButton
                          label="deactivate_commitment"
                          variant="btn-quiet"
                          disabled={!canTransact}
                          reason={noWalletReason}
                          onClick={() =>
                            act('Deactivate commitment', 'deactivate_commitment', [
                              arg.u64(c.id),
                            ])
                          }
                        />
                      ) : (
                        <ActionButton
                          label="activate_commitment"
                          variant="btn-quiet"
                          disabled={!canTransact}
                          reason={noWalletReason}
                          onClick={() =>
                            act('Activate commitment', 'activate_commitment', [arg.u64(c.id)])
                          }
                        />
                      ))}
                    {isMine && (
                      <ActionButton
                        label="refresh_commitment_ttl"
                        variant="btn-quiet"
                        disabled={!canTransact}
                        reason={noWalletReason}
                        onClick={() =>
                          act('Refresh commitment TTL', 'refresh_commitment_ttl', [
                            arg.u64(c.id),
                          ])
                        }
                      />
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    );
  };

  const renderRequestCard = (r: ProtectedRequest) => {
    const closure = data.closures[Number(r.id)] ?? null;
    const isBuyer = !!address && r.buyer === address;
    const isSeller = !!address && r.seller === address;
    return (
      <li className="data-card" key={r.id.toString()}>
        <div className="data-card-head">
          <strong>Request #{r.id.toString()}</strong>
          <div className="head-tags">
            {isBuyer && <span className="tag tag-selected">Your buyer request</span>}
            {isSeller && <span className="tag tag-gold">Your seller request</span>}
            <span className={`tag ${statusClass(r.status)}`}>{r.status}</span>
          </div>
        </div>
        <dl className="list-meta">
          <div className="meta-item">
            <dt>Commitment</dt>
            <dd>#{r.commitment_id.toString()}</dd>
          </div>
          <div className="meta-item">
            <dt>Reserved bond</dt>
            <dd>{stroopsToXlm(r.reserved_bond)}</dd>
          </div>
          <div className="meta-item">
            <dt>Buyer</dt>
            <dd className="mono">{r.buyer}</dd>
          </div>
          <div className="meta-item">
            <dt>Seller</dt>
            <dd className="mono">{r.seller}</dd>
          </div>
          <div className="meta-item">
            <dt>Deadline</dt>
            <dd>
              {utcTimestamp(r.deadline)}
              {relativeSuffix(r.deadline, now, r.status === 'Released')}
            </dd>
          </div>
          <div className="meta-item">
            <dt>Review deadline</dt>
            <dd>
              {utcTimestamp(r.review_deadline)}
              {relativeSuffix(r.review_deadline, now, r.status === 'Released')}
            </dd>
          </div>
          <div className="meta-item">
            <dt>Response deadline</dt>
            <dd>
              {utcTimestamp(r.response_deadline)}
              {relativeSuffix(r.response_deadline, now, r.status === 'Released')}
            </dd>
          </div>
          <div className="meta-item">
            <dt>Evidence hash</dt>
            <dd className="mono">{r.evidence_hash ?? '—'}</dd>
          </div>
          <div className="meta-item">
            <dt>Closure</dt>
            <dd>{closure ?? '—'}</dd>
          </div>
          {r.resolved_compensation !== null && (
            <div className="meta-item">
              <dt>Resolved compensation</dt>
              <dd>{stroopsToXlm(r.resolved_compensation)}</dd>
            </div>
          )}
        </dl>
        <div className="card-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => navigate('details', Number(r.id))}
          >
            View details & timeline →
          </button>
        </div>
      </li>
    );
  };

  const renderRequests = () => {
    const list = data.requests.filter((r) => {
      if (requestFilter === 'buyer') return !!address && r.buyer === address;
      if (requestFilter === 'seller') return !!address && r.seller === address;
      if (requestFilter === 'disputed') return r.status === 'Disputed';
      return true;
    });
    return (
      <div className="screen-stack">
        <div className="screen-intro">
          <p className="eyebrow">Timed requests</p>
          <h3>Browse protected requests</h3>
          <p>
            Opening a request reserves the commitment seller&apos;s collateral; no buyer payment is
            held. Each buyer may have at most 5 active requests. A request deadline is at most 30
            days away, followed by a 5-day buyer review period after evidence submission, a 2-day
            deadline-dispute opening window, and 2-day seller response plus 1-day arbitration
            grace periods when disputed.
          </p>
        </div>
        <div className="panel-head compact">
          <div>
            <p className="eyebrow">Your buyer quota</p>
            <h4>
              {data.buyerActive === null ? 'Connect a wallet' : `${data.buyerActive} / ${MAX_ACTIVE_REQUESTS} active`}
            </h4>
          </div>
          <div className="filter-row">
            {(['all', 'buyer', 'seller', 'disputed'] as const).map((f) => (
              <button
                key={f}
                type="button"
                className={`chip ${requestFilter === f ? 'chip-active' : ''}`}
                onClick={() => setRequestFilter(f)}
              >
                {f === 'all'
                  ? 'All'
                  : f === 'buyer'
                    ? 'My buyer'
                    : f === 'seller'
                      ? 'My seller'
                      : 'Disputed'}
              </button>
            ))}
          </div>
        </div>
        {list.length === 0 ? (
          <div className="empty">No requests match this filter.</div>
        ) : (
          <ul className="data-list">{list.map(renderRequestCard)}</ul>
        )}
      </div>
    );
  };

  const renderNewRequest = () => {
    const selectedCommitment =
      activeCommitments.find((c) => Number(c.id) === selectedCommitmentId) ??
      activeCommitments[0] ??
      null;
    const sellerAvail = selectedCommitment ? availableOf(selectedCommitment.seller) : null;
    const deadlineSeconds = deadlineLocal
      ? BigInt(Math.floor(new Date(deadlineLocal).getTime() / 1000))
      : null;
    const deadlineValid =
      deadlineSeconds !== null &&
      deadlineSeconds > now &&
      deadlineSeconds <= now + MAX_DURATION;
    const quotaFull = data.buyerActive !== null && data.buyerActive >= MAX_ACTIVE_REQUESTS;
    const insufficientBond =
      selectedCommitment !== null &&
      sellerAvail !== null &&
      selectedCommitment.bond_per_request > sellerAvail;
    const canOpen =
      canTransact &&
      !!selectedCommitment &&
      !quotaFull &&
      !insufficientBond &&
      deadlineValid;

    return (
      <div className="screen-stack">
        <div className="screen-intro">
          <p className="eyebrow">Open a request</p>
          <h3>Request a bonded delivery</h3>
          <p>
            Select an active commitment and set a delivery deadline no more than 30 days from the
            current ledger time. Your request locks the seller&apos;s{' '}
            <strong>bond_per_request</strong> collateral. No buyer funds are
            transferred or escrowed.
          </p>
        </div>

        <form
          className="action-card form-wide"
          onSubmit={(event) =>
            handleForm(event, 'Open request', 'open_request', () => [
              arg.address(address!),
              arg.u64(selectedCommitment!.id),
              arg.u64(deadlineSeconds!),
            ])
          }
        >
          <div className="form-row">
            <label className="field">
              <span>Active commitment</span>
              <select
                value={selectedCommitment ? Number(selectedCommitment.id) : ''}
                onChange={(e) => setSelectedCommitmentId(Number(e.target.value))}
              >
                {activeCommitments.length === 0 && <option value="">No active commitments</option>}
                {activeCommitments.map((c) => (
                  <option key={c.id.toString()} value={Number(c.id)}>
                    #{c.id.toString()} · {stroopsToXlm(c.bond_per_request)} · seller{' '}
                    {shortAddress(c.seller)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Delivery deadline (UTC shown as local time)</span>
              <input
                type="datetime-local"
                value={deadlineLocal}
                onChange={(e) => setDeadlineLocal(e.target.value)}
              />
            </label>
          </div>
          <p className="help-text">
            Current ledger time: {utcTimestamp(now)} · Max deadline:{' '}
            {utcTimestamp(now + MAX_DURATION)}
          </p>
          {selectedCommitment && (
            <dl className="kv compact-kv">
              <div className="kv-row">
                <dt>Seller</dt>
                <dd className="mono">{selectedCommitment.seller}</dd>
              </div>
              <div className="kv-row">
                <dt>Bond per request</dt>
                <dd>{stroopsToXlm(selectedCommitment.bond_per_request)}</dd>
              </div>
              <div className="kv-row">
                <dt>Seller available bond</dt>
                <dd>{sellerAvail === null ? '—' : stroopsToXlm(sellerAvail)}</dd>
              </div>
              <div className="kv-row">
                <dt>Your active buyer requests</dt>
                <dd>{data.buyerActive === null ? '—' : `${data.buyerActive} / ${MAX_ACTIVE_REQUESTS}`}</dd>
              </div>
            </dl>
          )}
          <div className="form-actions">
            <button type="button" className="btn btn-quiet" onClick={() => setDeadlineLocal(toDatetimeLocal(now + 7n * DAY))}>
              Use 7 days
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setDeadlineLocal(toDatetimeLocal(now + 30n * DAY))}>
              Use 30 days
            </button>
            <button type="submit" className="btn" disabled={!canOpen}>
              open_request
            </button>
          </div>
          {noWalletReason && <span className="action-reason">{noWalletReason}</span>}
          {quotaFull && (
            <span className="action-reason">Maximum of 5 active buyer requests reached (error #27).</span>
          )}
          {insufficientBond && (
            <span className="action-reason">Seller does not have enough available bond (error #6).</span>
          )}
          {deadlineLocal && !deadlineValid && (
            <span className="action-reason">
              Deadline must be in the future and at most 30 days away (errors #14 / #26).
            </span>
          )}
        </form>
      </div>
    );
  };

  const renderDetails = () => {
    if (!selectedRequest) {
      return (
        <div className="screen-stack">
          <div className="screen-intro">
            <p className="eyebrow">Request details</p>
            <h3>No request selected</h3>
          </div>
          <div className="empty">Choose a request on the Requests screen.</div>
        </div>
      );
    }
    const r = selectedRequest;
    const id = Number(r.id);
    const closure = selectedClosure;
    const isBuyer = !!address && r.buyer === address;
    const isSeller = !!address && r.seller === address;
    const compensation = parseXlm(compensationXlm, true);
    const responseEnd = r.response_deadline;
    const arbitrationEnd =
      r.response_deadline !== null ? r.response_deadline + ARBITRATION_GRACE : null;
    const activeExpiry = r.deadline + RESPONSE_PERIOD;

    const evidenceValid = /^[0-9a-f]{64}$/i.test(evidenceHash.trim().replace(/^0x/i, ''));
    const responseValid = /^[0-9a-f]{64}$/i.test(responseHash.trim().replace(/^0x/i, ''));
    const compensationValid =
      compensation !== null && compensation >= 0n && compensation <= r.reserved_bond;

    const evidenceAllowed = isSeller && r.status === 'Active' && now <= r.deadline;
    const acceptAllowed =
      isBuyer &&
      r.status === 'Submitted' &&
      r.review_deadline !== null &&
      now <= r.review_deadline;
    const challengeAllowed = acceptAllowed;
    const deadlineDisputeAllowed =
      isBuyer &&
      r.status === 'Active' &&
      now > r.deadline &&
      now <= activeExpiry;
    const disputeResponseAllowed =
      isSeller &&
      r.status === 'Disputed' &&
      r.seller_response_hash === null &&
      responseEnd !== null &&
      now <= responseEnd;
    const resolveAllowed =
      isAdmin && r.status === 'Disputed' && responseEnd !== null && now > responseEnd;
    const finalizeAllowed =
      r.status === 'Submitted' && r.review_deadline !== null && now > r.review_deadline;
    const expireActiveAllowed = r.status === 'Active' && now > activeExpiry;
    const expireDisputedAllowed =
      r.status === 'Disputed' && arbitrationEnd !== null && now > arbitrationEnd;

    const timeline: { label: string; time: bigint | null; note?: string }[] = [
      { label: 'Request created', time: r.created_at },
      { label: 'Evidence submission deadline', time: r.deadline },
      { label: 'Evidence submitted', time: r.submitted_at },
      { label: 'Buyer review ends (5 days)', time: r.review_deadline },
      { label: 'Seller dispute response ends (2 days)', time: r.response_deadline },
      { label: 'Arbitration grace ends (1 day)', time: arbitrationEnd },
      { label: 'Resolved / closed', time: r.resolved_at ?? null },
    ];

    return (
      <div className="screen-stack">
        <div className="panel-head compact">
          <div>
            <p className="eyebrow">Request #{r.id.toString()}</p>
            <h3>{r.status} · Closure: {closure ?? '—'}</h3>
          </div>
          <label className="field inline-field">
            <span>Jump to request</span>
            <select
              value={id}
              onChange={(e) => setSelectedRequestId(Number(e.target.value))}
            >
              {data.requests.map((item) => (
                <option key={item.id.toString()} value={Number(item.id)}>
                  #{item.id.toString()} · {item.status}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="panel-grid">
          <div className="action-card">
            <h4>On-chain fields</h4>
            <dl className="kv compact-kv">
              <div className="kv-row"><dt>Commitment</dt><dd>#{r.commitment_id.toString()}</dd></div>
              <div className="kv-row"><dt>Buyer</dt><dd className="mono">{r.buyer}</dd></div>
              <div className="kv-row"><dt>Seller</dt><dd className="mono">{r.seller}</dd></div>
              <div className="kv-row"><dt>Reserved bond</dt><dd>{stroopsToXlm(r.reserved_bond)}</dd></div>
              <div className="kv-row"><dt>Evidence hash</dt><dd className="mono">{r.evidence_hash ?? '—'}</dd></div>
              <div className="kv-row"><dt>Seller response hash</dt><dd className="mono">{r.seller_response_hash ?? '—'}</dd></div>
              <div className="kv-row"><dt>Resolved compensation</dt><dd>{r.resolved_compensation === null ? '—' : stroopsToXlm(r.resolved_compensation)}</dd></div>
              <div className="kv-row"><dt>Closure</dt><dd>{closure ?? '—'}</dd></div>
            </dl>
          </div>

          <div className="action-card">
            <h4>Timeline</h4>
            <ol className="timeline">
              {timeline.map((item) => (
                <li key={item.label}>
                  <span className="timeline-label">{item.label}</span>
                  <span className="timeline-time">
                    {utcTimestamp(item.time)}
                    {item.time !== null && (
                      <small>{relativeSuffix(item.time, now, r.status === 'Released')}</small>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </div>

        <div className="action-card form-wide">
          <h4>Eligible actions</h4>
          <p>
            Availability is determined by the contract&apos;s status, authorization, and timing
            rules at the current ledger time ({utcTimestamp(now)}).
          </p>
          {r.status === 'Released' ? (
            <div className="empty">This request is closed. Closure: {closure ?? '—'}.</div>
          ) : (
            <div className="action-grid">
              {evidenceAllowed && (
                <form
                  className="action-inline"
                  onSubmit={(event) =>
                    handleForm(event, 'Submit delivery evidence', 'submit_evidence', () => [
                      arg.address(address!),
                      arg.u64(r.id),
                      arg.bytes32(evidenceHash),
                    ])
                  }
                >
                  <h5>submit_evidence · seller</h5>
                  <label className="field">
                    <span>Evidence hash (64 hex chars / 32 bytes)</span>
                    <input
                      type="text"
                      className="mono"
                      value={evidenceHash}
                      onChange={(e) => setEvidenceHash(e.target.value)}
                      placeholder="SHA-256 hex digest of delivery evidence"
                    />
                  </label>
                  <button type="submit" className="btn" disabled={!evidenceValid || !canTransact}>
                    Submit evidence
                  </button>
                </form>
              )}

              {acceptAllowed && (
                <div className="action-inline">
                  <h5>accept_delivery · buyer</h5>
                  <p>Accept the submitted evidence and release the seller&apos;s reserved bond.</p>
                  <ActionButton
                    label="accept_delivery"
                    disabled={!canTransact}
                    reason={noWalletReason}
                    onClick={() => act('Accept delivery', 'accept_delivery', [arg.address(address!), arg.u64(r.id)])}
                  />
                </div>
              )}

              {challengeAllowed && (
                <div className="action-inline">
                  <h5>challenge_delivery · buyer</h5>
                  <p>Open a dispute during the 5-day review period. No automatic slash occurs.</p>
                  <ActionButton
                    label="challenge_delivery"
                    variant="btn-secondary"
                    disabled={!canTransact}
                    reason={noWalletReason}
                    onClick={() => act('Challenge delivery', 'challenge_delivery', [arg.address(address!), arg.u64(r.id)])}
                  />
                </div>
              )}

              {deadlineDisputeAllowed && (
                <div className="action-inline">
                  <h5>open_deadline_dispute · buyer</h5>
                  <p>
                    Available after the delivery deadline, up to and including 2 days after it.
                    Starts the 2-day seller response window.
                  </p>
                  <ActionButton
                    label="open_deadline_dispute"
                    variant="btn-secondary"
                    disabled={!canTransact}
                    reason={noWalletReason}
                    onClick={() => act('Open deadline dispute', 'open_deadline_dispute', [arg.address(address!), arg.u64(r.id)])}
                  />
                </div>
              )}

              {disputeResponseAllowed && (
                <form
                  className="action-inline"
                  onSubmit={(event) =>
                    handleForm(event, 'Submit dispute response', 'submit_dispute_response', () => [
                      arg.address(address!),
                      arg.u64(r.id),
                      arg.bytes32(responseHash),
                    ])
                  }
                >
                  <h5>submit_dispute_response · seller</h5>
                  <label className="field">
                    <span>Response hash (64 hex chars / 32 bytes)</span>
                    <input
                      type="text"
                      className="mono"
                      value={responseHash}
                      onChange={(e) => setResponseHash(e.target.value)}
                      placeholder="SHA-256 hex digest of your response"
                    />
                  </label>
                  <button type="submit" className="btn" disabled={!responseValid || !canTransact}>
                    Submit response
                  </button>
                </form>
              )}

              {resolveAllowed && (
                <form
                  className="action-inline action-inline-wide"
                  onSubmit={(event) =>
                    handleForm(event, 'Resolve dispute', 'resolve_dispute', () => [
                      arg.address(address!),
                      arg.u64(r.id),
                      arg.i128(compensation ?? 0n),
                    ])
                  }
                >
                  <h5>resolve_dispute · administrator arbitrator</h5>
                  <p>
                    Award buyer compensation from the seller&apos;s reserved bond (0 to{' '}
                    {stroopsToXlm(r.reserved_bond)}). This is the single configured admin arbitrator
                    trust model; no buyer funds are held.
                  </p>
                  <label className="field">
                    <span>Buyer compensation (XLM)</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={compensationXlm}
                      onChange={(e) => setCompensationXlm(e.target.value)}
                    />
                  </label>
                  <button
                    type="submit"
                    className="btn"
                    disabled={!compensationValid || !canTransact}
                  >
                    resolve_dispute
                  </button>
                  {!compensationValid && (
                    <span className="action-reason">Enter 0 to {stroopsToXlm(r.reserved_bond)} (error #25).</span>
                  )}
                </form>
              )}

              {finalizeAllowed && (
                <div className="action-inline">
                  <h5>finalize_unchallenged · permissionless</h5>
                  <p>The 5-day buyer review period ended without a challenge.</p>
                  <ActionButton
                    label="finalize_unchallenged"
                    disabled={!canTransact}
                    reason={noWalletReason}
                    onClick={() => act('Finalize unchallenged', 'finalize_unchallenged', [arg.u64(r.id)])}
                  />
                </div>
              )}

              {expireActiveAllowed && (
                <div className="action-inline">
                  <h5>expire_active_request · permissionless</h5>
                  <p>Active deadline plus the 2-day deadline-dispute opening window has passed.</p>
                  <ActionButton
                    label="expire_active_request"
                    disabled={!canTransact}
                    reason={noWalletReason}
                    onClick={() => act('Expire active request', 'expire_active_request', [arg.u64(r.id)])}
                  />
                </div>
              )}

              {expireDisputedAllowed && (
                <div className="action-inline">
                  <h5>expire_disputed_request · permissionless</h5>
                  <p>The 1-day arbitration grace period after the response deadline has passed.</p>
                  <ActionButton
                    label="expire_disputed_request"
                    disabled={!canTransact}
                    reason={noWalletReason}
                    onClick={() => act('Expire disputed request', 'expire_disputed_request', [arg.u64(r.id)])}
                  />
                </div>
              )}
            </div>
          )}

          {r.status === 'Active' && !evidenceAllowed && !deadlineDisputeAllowed && !expireActiveAllowed && (
            <p className="help-text">
              {isSeller
                ? 'Only the assigned seller can submit evidence, and only before the deadline.'
                : isBuyer
                  ? 'Evidence has not been submitted yet. A deadline dispute can be opened after the deadline, up to and including deadline + 2 days.'
                  : 'This request is active. Connected wallet is neither the buyer nor the seller.'}
            </p>
          )}
          {r.status === 'Submitted' && !acceptAllowed && !finalizeAllowed && (
            <p className="help-text">
              The 5-day buyer review period is active. Only the buyer can accept or challenge until{' '}
              {utcTimestamp(r.review_deadline)}.
            </p>
          )}
          {r.status === 'Disputed' && !disputeResponseAllowed && !resolveAllowed && !expireDisputedAllowed && (
            <p className="help-text">
              {responseEnd !== null && now <= responseEnd
                ? `Seller response window active through ${utcTimestamp(responseEnd)}. Admin arbitration is blocked until after that deadline (contract error #23).`
                : arbitrationEnd !== null && now <= arbitrationEnd
                  ? `Arbitration grace period active through ${utcTimestamp(arbitrationEnd)}. Expiration is blocked until after that time (contract error #31).`
                  : 'No action is currently eligible for this connected wallet.'}
            </p>
          )}
          <p className="help-text">
            <code>release_request</code> (mutual release) requires both buyer and seller
            authorization in one transaction; a single connected wallet cannot provide both
            signatures, so it is not offered here.
          </p>
        </div>

        <div className="action-card">
          <h4>TTL maintenance</h4>
          <p>Permissionless TTL-only extensions; no balances, status, or closure values change.</p>
          <div className="card-actions">
            <ActionButton
              label="refresh_request_ttl"
              variant="btn-quiet"
              disabled={!canTransact}
              reason={noWalletReason}
              onClick={() => act('Refresh request TTL', 'refresh_request_ttl', [arg.u64(r.id)])}
            />
            {closure !== null && (
              <ActionButton
                label="refresh_closure_ttl"
                variant="btn-quiet"
                disabled={!canTransact}
                reason={noWalletReason}
                onClick={() => act('Refresh closure TTL', 'refresh_closure_ttl', [arg.u64(r.id)])}
              />
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderDisputes = () => {
    const disputed = data.requests.filter((r) => r.status === 'Disputed');
    return (
      <div className="screen-stack">
        <div className="screen-intro">
          <p className="eyebrow">Disputes & arbitration</p>
          <h3>One administrator arbitrator</h3>
          <p>
            The configured administrator ({data.admin ? <span className="mono">{data.admin}</span> : 'loading…'})
            is the sole arbitrator. After a dispute is opened, the seller has a 2-day response
            window through response_deadline; strictly after response_deadline, the administrator
            may resolve while the request remains Disputed, including during the 1-day
            arbitration grace period, and award 0 to <strong>reserved_bond</strong> XLM from the
            seller&apos;s collateral to the buyer. Once the 1-day grace period ends, anyone may
            expire the request with zero compensation. No buyer payments are held in escrow.
          </p>
        </div>
        {!isAdmin && ready && (
          <div className="notice">
            Connected wallet is not the configured administrator. Arbitration transactions
            (<strong>resolve_dispute</strong>) are disabled for this account.
          </div>
        )}
        {disputed.length === 0 ? (
          <div className="empty">No disputed requests on this contract.</div>
        ) : (
          <ul className="data-list">
            {disputed.map((r) => {
              const responseEnd = r.response_deadline;
              const arbitrationEnd =
                r.response_deadline !== null
                  ? r.response_deadline + ARBITRATION_GRACE
                  : null;
              const isSeller = !!address && r.seller === address;
              const canRespond =
                isSeller &&
                r.seller_response_hash === null &&
                responseEnd !== null &&
                now <= responseEnd;
              const canResolve = isAdmin && responseEnd !== null && now > responseEnd;
              const canExpire =
                arbitrationEnd !== null && now > arbitrationEnd;
              const compensation = parseXlm(compensationXlm, true);
              const compensationValid =
                compensation !== null && compensation >= 0n && compensation <= r.reserved_bond;
              return (
                <li className="data-card" key={r.id.toString()}>
                  <div className="data-card-head">
                    <strong>Disputed request #{r.id.toString()}</strong>
                    <span className="tag tag-selected">{r.status}</span>
                  </div>
                  <dl className="list-meta">
                    <div className="meta-item"><dt>Buyer</dt><dd className="mono">{r.buyer}</dd></div>
                    <div className="meta-item"><dt>Seller</dt><dd className="mono">{r.seller}</dd></div>
                    <div className="meta-item"><dt>Reserved bond</dt><dd>{stroopsToXlm(r.reserved_bond)}</dd></div>
                    <div className="meta-item"><dt>Seller response hash</dt><dd className="mono">{r.seller_response_hash ?? '—'}</dd></div>
                    <div className="meta-item">
                      <dt>Response window ends</dt>
                      <dd>{utcTimestamp(responseEnd)} · {relativeTo(responseEnd, now)}</dd>
                    </div>
                    <div className="meta-item">
                      <dt>Arbitration grace ends</dt>
                      <dd>{utcTimestamp(arbitrationEnd)} · {relativeTo(arbitrationEnd, now)}</dd>
                    </div>
                  </dl>

                  <div className="action-grid">
                    {canRespond && (
                      <form
                        className="action-inline"
                        onSubmit={(event) =>
                          handleForm(event, 'Submit dispute response', 'submit_dispute_response', () => [
                            arg.address(address!),
                            arg.u64(r.id),
                            arg.bytes32(responseHash),
                          ])
                        }
                      >
                        <h5>submit_dispute_response · seller</h5>
                        <label className="field">
                          <span>Response hash (64 hex chars)</span>
                          <input
                            type="text"
                            className="mono"
                            value={responseHash}
                            onChange={(e) => setResponseHash(e.target.value)}
                          />
                        </label>
                        <button
                          type="submit"
                          className="btn"
                          disabled={!canTransact || !/^[0-9a-f]{64}$/i.test(responseHash.trim().replace(/^0x/i, ''))}
                        >
                          Submit response
                        </button>
                      </form>
                    )}
                    {canResolve && (
                      <form
                        className="action-inline"
                        onSubmit={(event) =>
                          handleForm(event, 'Resolve dispute', 'resolve_dispute', () => [
                            arg.address(address!),
                            arg.u64(r.id),
                            arg.i128(compensation ?? 0n),
                          ])
                        }
                      >
                        <h5>resolve_dispute · administrator only</h5>
                        <label className="field">
                          <span>Buyer compensation (XLM, 0 – {stroopsToXlm(r.reserved_bond)})</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={compensationXlm}
                            onChange={(e) => setCompensationXlm(e.target.value)}
                          />
                        </label>
                        <button
                          type="submit"
                          className="btn"
                          disabled={!canTransact || !compensationValid}
                        >
                          resolve_dispute
                        </button>
                      </form>
                    )}
                    {responseEnd !== null && now <= responseEnd && isAdmin && (
                      <p className="help-text">
                        Arbitration is not yet available: the 2-day seller response window ends{' '}
                        {utcTimestamp(responseEnd)} and arbitration is blocked through that exact
                        deadline (contract error #23).
                      </p>
                    )}
                    {arbitrationEnd !== null && now <= arbitrationEnd && (
                      <p className="help-text">
                        Arbitration grace period ends {utcTimestamp(arbitrationEnd)}. Expiration is
                        blocked through that time and becomes available only after it (contract
                        error #31).
                      </p>
                    )}
                    {canExpire && (
                      <ActionButton
                        label="expire_disputed_request"
                        variant="btn-quiet"
                        disabled={!canTransact}
                        reason={noWalletReason}
                        onClick={() =>
                          act('Expire disputed request', 'expire_disputed_request', [arg.u64(r.id)])
                        }
                      />
                    )}
                  </div>
                  <div className="card-actions">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => navigate('details', Number(r.id))}
                    >
                      View details & timeline →
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    );
  };

  const renderDashboard = () => {
    const myBuyerRequests = address
      ? data.requests.filter((r) => r.buyer === address).length
      : null;
    const mySellerRequests = address
      ? data.requests.filter((r) => r.seller === address).length
      : null;
    const primaryAction = !ready
      ? { label: 'Connect a Testnet wallet', onClick: wallet.openModal }
      : !data.seller
        ? { label: 'Register as a seller', onClick: () => navigate('seller') }
        : activeCommitments.length > 0
          ? { label: 'Open a new request', onClick: () => navigate('new-request') }
          : { label: 'Manage seller bond', onClick: () => navigate('seller') };
    const stats = deriveProtocolStats(data);
    const disputedRequests = stats.disputedRequests ?? 0;

    return (
      <div className="screen-stack">
        <section className="hero-panel">
          <div>
            <p className="eyebrow">Bonded delivery · Stellar Testnet</p>
            <h2>Seller collateral, held on-chain.</h2>
            <p>
              Sellers lock native XLM collateral and publish service commitments. Buyers open timed
              requests with a 5-day review window after evidence submission, and a single configured
              administrator arbitrates disputes. <strong>Buyer payments are never escrowed.</strong>
            </p>
            <div className="hero-actions">
              <button type="button" className="btn" onClick={primaryAction.onClick}>
                {primaryAction.label}
              </button>
              <button type="button" className="btn btn-hero-ghost" onClick={() => navigate('requests')}>
                Browse requests →
              </button>
            </div>
          </div>
          <div className="hero-meta">
            <span className="hero-meta-label">Contract</span>
            <strong className="mono">{shortAddress(CONTRACT_ID)}</strong>
            <span className="hero-meta-label">Bond token</span>
            <strong>Native XLM (SAC)</strong>
            <span className="hero-meta-label">Ledger time</span>
            <strong>{utcTimestamp(now)}</strong>
          </div>
        </section>

        <LiveProtocolOverview data={data} onRefresh={onRefresh} />

        <CollateralVisualiser
          totalBond={stats.totalCollateral}
          lockedBond={stats.lockedCollateral}
          availableBond={stats.availableCollateral}
          reservingRequestCount={stats.inFlightRequests}
          loading={data.loading}
          title="Seller collateral across observed records"
          subtitle="Aggregated from seller records read from the contract. Locked collateral is reserved against open requests, not compensation already paid."
        />

        <div className="dashboard-split">
          <section className="surface">
            <div className="surface-head">
              <p className="eyebrow">Your activity</p>
              <h3>{ready ? shortAddress(address!) : 'No wallet connected'}</h3>
            </div>
            {ready ? (
              <dl className="kv">
                <div className="kv-row"><dt>Wallet</dt><dd>{wallet.walletName ?? 'Stellar wallet'}</dd></div>
                <div className="kv-row"><dt>Network</dt><dd>{wallet.walletNetwork ?? 'Checking network…'}</dd></div>
                <div className="kv-row"><dt>Native XLM balance</dt><dd>{data.xlmBalance === null ? 'Unfunded' : stroopsToXlm(data.xlmBalance)}</dd></div>
                <div className="kv-row"><dt>Role · seller</dt><dd>{data.seller ? 'Registered' : 'Not registered'}</dd></div>
                <div className="kv-row"><dt>Your bond (total / available)</dt><dd>{data.seller ? `${stroopsToXlm(data.seller.total_bond)} / ${stroopsToXlm(myAvailable!)}` : '—'}</dd></div>
                <div className="kv-row"><dt>Buyer quota</dt><dd>{data.buyerActive === null ? '—' : `${data.buyerActive} / ${MAX_ACTIVE_REQUESTS} active`}</dd></div>
                <div className="kv-row"><dt>Requests (buyer / seller)</dt><dd>{`${myBuyerRequests} / ${mySellerRequests}`}</dd></div>
                <div className="kv-row"><dt>Arbitrator</dt><dd>{isAdmin ? 'This wallet (admin)' : 'Different address'}</dd></div>
              </dl>
            ) : (
              <>
                <p className="surface-copy">
                  Connect a Stellar-native wallet on Testnet to see your collateral, buyer quota,
                  requests, and eligible contract actions.
                </p>
                <button type="button" className="btn btn-sm" onClick={wallet.openModal}>
                  Connect wallet
                </button>
              </>
            )}
          </section>

          <section className="surface">
            <div className="surface-head">
              <p className="eyebrow">Next actions</p>
              <h3>What you can do now</h3>
            </div>
            <div className="next-actions">
              {!ready ? (
                <>
                  <button type="button" className="next-action" onClick={wallet.openModal}>
                    <strong>Connect a Testnet wallet</strong>
                    <span>Choose Varial, xBull, Albedo or another supported Stellar wallet →</span>
                  </button>
                  <button type="button" className="next-action" onClick={() => navigate('requests')}>
                    <strong>Inspect live requests</strong>
                    <span>Browse contract state without a wallet →</span>
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className="next-action" onClick={() => navigate('seller')}>
                    <strong>{data.seller ? 'Manage your seller bond' : 'Register as a seller'}</strong>
                    <span>{data.seller ? 'Deposit or withdraw native XLM collateral →' : 'Post collateral before publishing commitments →'}</span>
                  </button>
                  {activeCommitments.length > 0 && (
                    <button type="button" className="next-action" onClick={() => navigate('new-request')}>
                      <strong>Open a new request</strong>
                      <span>{activeCommitments.length} active commitment{activeCommitments.length === 1 ? '' : 's'} available →</span>
                    </button>
                  )}
                  <button type="button" className="next-action" onClick={() => navigate('commitments')}>
                    <strong>Review commitments</strong>
                    <span>Bond-per-request and seller availability →</span>
                  </button>
                  {isAdmin && disputedRequests > 0 && (
                    <button type="button" className="next-action next-action-accent" onClick={() => navigate('disputes')}>
                      <strong>Arbitration requires your review</strong>
                      <span>{disputedRequests} disputed request{disputedRequests === 1 ? '' : 's'} →</span>
                    </button>
                  )}
                </>
              )}
              <button type="button" className="next-action" onClick={() => navigate('explorer')}>
                <strong>Open the public protocol explorer</strong>
                <span>Read any request ID without connecting a wallet →</span>
              </button>
              <button type="button" className="next-action" onClick={() => navigate('docs')}>
                <strong>Read the documentation centre</strong>
                <span>Buyer, seller, lifecycle, contract reference and limitations →</span>
              </button>
            </div>
          </section>
        </div>

        <section className="parameters-strip">
          <div>
            <span>Protocol parameters</span>
            <strong>5-day review · 2-day deadline dispute · 2-day seller response · 1-day arbitration grace · 30-day max deadline · 5 active requests per buyer</strong>
          </div>
          <p>
            <strong>Trust model.</strong> Seller collateral only; one configured administrator
            arbitrator (<span className="mono">{shortAddress(data.admin ?? '') || 'Unavailable'}</span>).
            No buyer payment escrow.
          </p>
        </section>
      </div>
    );
  };

  return (
    <div className="console-root">
      <p className="status-line" role="status" aria-live="polite">
        <span className="testnet-badge">Testnet</span>
        <span>
          {data.health
            ? `RPC ${data.health.status} · ledger ${data.health.latestLedger.toLocaleString()} · ${utcTimestamp(data.health.closeTime)}`
            : data.loading
              ? 'Connecting to Soroban RPC…'
              : 'RPC status unavailable'}
        </span>
        <span>Contract <span className="mono">{shortAddress(CONTRACT_ID)}</span></span>
      </p>

      {data.error && <div className="error-box" role="alert">{data.error}</div>}
      {formError && (
        <div className="error-box" role="alert">
          <strong>Invalid input.</strong> {formError}
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            style={{ marginLeft: '0.75rem' }}
            onClick={() => setFormError(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      <TxPanel tx={tx} reset={resetTx} />

      <div className="screen-body">
        {screen === 'dashboard' && renderDashboard()}
        {screen === 'seller' && renderSellerBond()}
        {screen === 'commitments' && renderCommitments()}
        {screen === 'requests' && renderRequests()}
        {screen === 'new-request' && renderNewRequest()}
        {screen === 'disputes' && renderDisputes()}
        {screen === 'details' && renderDetails()}
      </div>
    </div>
  );
}
