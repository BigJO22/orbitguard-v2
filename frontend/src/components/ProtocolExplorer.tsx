import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  describeContractError,
  getRequest,
  getRequestClosure,
  type ProtectedRequest,
  type RequestClosure,
  type RequestStatus,
} from '../contract/client';
import { CONTRACT_ID } from '../contract/config';
import { shortAddress, stroopsToXlm, utcDateTime, utcTimestamp } from '../lib/format';
import {
  CLOSURE_GUIDE,
  REQUEST_STATUS_GUIDE,
  STELLAR_TESTNET_CONTRACT_URL,
  GITHUB_SOURCE_URL,
  stellarExpertAccountUrl,
} from '../lib/protocol';

type LookupState =
  | { phase: 'idle' }
  | { phase: 'invalid'; message: string }
  | { phase: 'loading'; id: number }
  | { phase: 'not-found'; id: number; checkedAt: number }
  | { phase: 'error'; id: number; message: string }
  | {
      phase: 'success';
      id: number;
      request: ProtectedRequest;
      closure: RequestClosure | null;
      closureError: string | null;
      checkedAt: number;
    };

function statusTone(status: RequestStatus): string {
  if (status === 'Released') return 'tag tag-released';
  if (status === 'Disputed') return 'tag tag-selected';
  if (status === 'Submitted') return 'tag tag-gold';
  return 'tag tag-active';
}

function Field({
  label,
  children,
  wide = false,
}: {
  label: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className={`definition-item ${wide ? 'definition-wide' : ''}`}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function AccountLink({ address }: { address: string }) {
  return (
    <a
      className="mono address-link"
      href={stellarExpertAccountUrl(address)}
      target="_blank"
      rel="noreferrer"
      title={address}
    >
      {address}
    </a>
  );
}

function Hash({ value }: { value: string }) {
  return <span className="mono hash-value">{value}</span>;
}

export default function ProtocolExplorer() {
  const [input, setInput] = useState('1');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [state, setState] = useState<LookupState>({ phase: 'idle' });
  const requestSeq = useRef(0);

  const lookup = async (rawId: number) => {
    const seq = ++requestSeq.current;
    setState({ phase: 'loading', id: rawId });

    try {
      const request = await getRequest(rawId);
      if (seq !== requestSeq.current) return;

      if (!request) {
        setState({ phase: 'not-found', id: rawId, checkedAt: Date.now() });
        return;
      }

      let closure: RequestClosure | null = null;
      let closureError: string | null = null;
      try {
        closure = await getRequestClosure(rawId);
      } catch (closureReadError) {
        closureError = describeContractError(
          closureReadError,
          'Unable to read the closure record from Soroban RPC.',
        ).message;
      }
      if (seq !== requestSeq.current) return;

      setState({
        phase: 'success',
        id: rawId,
        request,
        closure,
        closureError,
        checkedAt: Date.now(),
      });
    } catch (error) {
      if (seq !== requestSeq.current) return;
      setState({
        phase: 'error',
        id: rawId,
        message: describeContractError(error, 'Soroban RPC could not return this request.').message,
      });
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = input.trim();
    const id = Number(trimmed);
    if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(id) || id < 1) {
      // Invalidate any lookup that is still in flight so it cannot overwrite
      // the validation state when it resolves.
      requestSeq.current += 1;
      setValidationError(
        'Enter a positive whole request ID, such as 1. Non-numeric or out-of-range values are not sent to the contract.',
      );
      setState({ phase: 'idle' });
      return;
    }
    setValidationError(null);
    void lookup(id);
  };

  const retry = () => {
    if (state.phase === 'error' || state.phase === 'not-found') {
      void lookup(state.id);
    }
  };

  return (
    <div className="public-page explorer-page">
      <section className="public-intro">
        <p className="public-kicker">Public protocol explorer</p>
        <h2>Inspect a request directly from the contract.</h2>
        <p>
          Enter a request ID to read its on-chain record from Stellar Testnet. No wallet or
          connection is required, and no transaction is built or signed. The explorer displays the
          contract&apos;s current stored state for that request — not a reconstructed event history.
        </p>
      </section>

      <section className="explorer-lookup-card" aria-labelledby="explorer-lookup-title">
        <div className="explorer-lookup-copy">
          <p className="eyebrow">Request lookup</p>
          <h3 id="explorer-lookup-title">Read <span className="mono">get_request</span> and <span className="mono">get_request_closure</span></h3>
          <p>
            Queries are simulated against the deployed V2 contract at{' '}
            <a href={STELLAR_TESTNET_CONTRACT_URL} target="_blank" rel="noreferrer" className="mono">
              {shortAddress(CONTRACT_ID)}
            </a>
            . Request IDs start at 1 and increase monotonically.
          </p>
        </div>

        <form className="explorer-form" onSubmit={handleSubmit} noValidate>
          <label className="field explorer-field">
            <span>Request ID</span>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder="e.g. 1"
              value={input}
              aria-invalid={validationError ? true : undefined}
              aria-describedby={validationError ? 'explorer-id-error' : undefined}
              onChange={(event) => {
                setInput(event.target.value);
                if (validationError) setValidationError(null);
              }}
            />
          </label>
          <button type="submit" className="btn" disabled={state.phase === 'loading'}>
            {state.phase === 'loading' ? 'Reading contract…' : 'Inspect request'}
          </button>
        </form>

        {validationError && (
          <div className="error-box explorer-inline-error" id="explorer-id-error" role="alert">
            <strong>Invalid request ID.</strong> {validationError}
          </div>
        )}
      </section>

      <div aria-live="polite" className="explorer-output">
        {state.phase === 'idle' && !validationError && (
          <div className="empty explorer-empty">
            Enter a request ID above to read its status, timestamps, evidence hash, deadlines and
            closure record from Stellar Testnet.
          </div>
        )}

        {state.phase === 'loading' && (
          <div className="overview-state" role="status">
            <span className="state-spinner" aria-hidden="true" />
            <div>
              <strong>Reading request #{state.id}…</strong>
              <p>Calling the contract through Soroban RPC simulation. No wallet signature is required.</p>
            </div>
          </div>
        )}

        {state.phase === 'not-found' && (
          <div className="explorer-message-card">
            <div>
              <p className="eyebrow">No record found</p>
              <h3>Request #{state.id} does not exist on this contract.</h3>
              <p>
                The contract returned <span className="mono">RequestNotFound</span> (error #10).
                Check the request ID, or confirm you are inspecting the OrbitGuard V2 contract. No
                placeholder record is shown.
              </p>
              <p className="explorer-checked">
                Checked at {utcDateTime(state.checkedAt)} ·{' '}
                <a href={STELLAR_TESTNET_CONTRACT_URL} target="_blank" rel="noreferrer">
                  View contract on Stellar Expert ↗
                </a>
              </p>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={retry}>
              Check again
            </button>
          </div>
        )}

        {state.phase === 'error' && (
          <div className="error-box explorer-error-card" role="alert">
            <div>
              <strong>Could not read request #{state.id} from Soroban RPC.</strong>
              <p>{state.message}</p>
              <p>
                This may be a temporary RPC or network issue. No cached or sample data is shown as
                a result.
              </p>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={retry}>
              Retry lookup
            </button>
          </div>
        )}

        {state.phase === 'success' && (
          <ExplorerResult
            request={state.request}
            closure={state.closure}
            closureError={state.closureError}
            checkedAt={state.checkedAt}
          />
        )}
      </div>

      <section className="explorer-footnote">
        <h3>What this explorer does and does not show</h3>
        <ul>
          <li>
            Every value shown is returned by a read-only Soroban simulation of the deployed V2
            contract. A missing field is labelled explicitly rather than filled in.
          </li>
          <li>
            The contract stores only a 32-byte hash for terms, evidence and dispute responses. It
            does not store the underlying documents, files or messages.
          </li>
          <li>
            The request getter returns current storage state, not an event log. Timestamps shown are
            values recorded in the request struct. No transaction hashes are invented or guessed.
          </li>
          <li>
            For ledger-level activity, open the{' '}
            <a href={STELLAR_TESTNET_CONTRACT_URL} target="_blank" rel="noreferrer">
              contract page on Stellar Expert ↗
            </a>{' '}
            or review the{' '}
            <a href={GITHUB_SOURCE_URL} target="_blank" rel="noreferrer">
              contract source ↗
            </a>
            .
          </li>
        </ul>
      </section>
    </div>
  );
}

function ExplorerResult({
  request,
  closure,
  closureError,
  checkedAt,
}: {
  request: ProtectedRequest;
  closure: RequestClosure | null;
  closureError: string | null;
  checkedAt: number;
}) {
  const id = Number(request.id);
  const statusGuide = REQUEST_STATUS_GUIDE[request.status];
  const closureGuide = closure ? CLOSURE_GUIDE[closure] : null;

  return (
    <article className="explorer-result" aria-labelledby="explorer-result-title">
      <header className="explorer-result-head">
        <div>
          <p className="eyebrow">On-chain request</p>
          <h3 id="explorer-result-title">Request #{request.id.toString()}</h3>
          <div className="head-tags explorer-result-tags">
            <span className={statusTone(request.status)}>{request.status}</span>
            {closure ? (
              <span className="tag tag-released">Closed · {closure}</span>
            ) : closureError ? (
              <span className="tag">Closure read failed</span>
            ) : request.status === 'Released' ? (
              <span className="tag">Released · closure record not found</span>
            ) : (
              <span className="tag">Open · no closure record</span>
            )}
          </div>
        </div>
        <div className="explorer-result-meta">
          <span>Read at {utcDateTime(checkedAt)}</span>
          <span className="mono" title={CONTRACT_ID}>{shortAddress(CONTRACT_ID)}</span>
        </div>
      </header>

      <div className="explorer-status-note">
        <strong>{request.status} status:</strong> {statusGuide.description}
      </div>

      <dl className="definition-grid">
        <Field label="Request ID">
          <span className="mono">#{request.id.toString()}</span>
        </Field>
        <Field label="Commitment ID">
          <span className="mono">#{request.commitment_id.toString()}</span>
        </Field>
        <Field label="Buyer">
          <AccountLink address={request.buyer} />
        </Field>
        <Field label="Seller">
          <AccountLink address={request.seller} />
        </Field>
        <Field label="Reserved collateral">
          <strong>{stroopsToXlm(request.reserved_bond)}</strong>
          <span className="definition-hint">
            <span className="mono">{request.reserved_bond.toString()}</span> stroops reserved from the
            seller&apos;s bond
          </span>
        </Field>
        <Field label="Status">
          <span className={statusTone(request.status)}>{request.status}</span>
        </Field>
        <Field label="Creation time">
          {utcTimestamp(request.created_at)}
        </Field>
        <Field label="Delivery deadline">
          {utcTimestamp(request.deadline)}
        </Field>

        <Field label="Evidence hash" wide>
          {request.evidence_hash ? (
            <Hash value={request.evidence_hash} />
          ) : (
            <span className="field-empty">No evidence submitted</span>
          )}
        </Field>
        <Field label="Evidence submission time">
          {request.submitted_at === null ? (
            <span className="field-empty">Not submitted</span>
          ) : (
            utcTimestamp(request.submitted_at)
          )}
        </Field>
        <Field label="Buyer review deadline">
          {request.review_deadline === null ? (
            <span className="field-empty">Not set — no evidence has been submitted</span>
          ) : (
            utcTimestamp(request.review_deadline)
          )}
        </Field>

        <Field label="Seller response deadline">
          {request.response_deadline === null ? (
            <span className="field-empty">Not set — no dispute has been opened</span>
          ) : (
            utcTimestamp(request.response_deadline)
          )}
        </Field>
        <Field label="Seller response hash" wide>
          {request.seller_response_hash ? (
            <Hash value={request.seller_response_hash} />
          ) : (
            <span className="field-empty">No seller dispute response submitted</span>
          )}
        </Field>

        <Field label="Resolution compensation">
          {request.resolved_compensation === null ? (
            <span className="field-empty">
              Not recorded — only the Arbitrated closure sets this field
            </span>
          ) : (
            <strong>{stroopsToXlm(request.resolved_compensation)}</strong>
          )}
        </Field>
        <Field label="Resolved at">
          {request.resolved_at === null ? (
            <span className="field-empty">
              Not recorded — only the Arbitrated closure sets this field
            </span>
          ) : (
            utcTimestamp(request.resolved_at)
          )}
        </Field>
        <Field label="Closure reason" wide>
          {closureError ? (
            <span className="field-error">
              Closure record could not be read: {closureError}
            </span>
          ) : closure ? (
            <>
              <span className="tag tag-released">{closure}</span>
              <span className="definition-hint">
                Recorded by <span className="mono">{closureGuide?.functionName}</span>: {closureGuide?.trigger}
              </span>
            </>
          ) : request.status === 'Released' ? (
            <span className="field-error">
              No closure record returned by the contract for this released request.
            </span>
          ) : (
            <span className="field-empty">
              No closure recorded yet — this request is still {request.status}.
            </span>
          )}
        </Field>
      </dl>

      {closureGuide && (
        <div className="explorer-closure-note">
          <strong>Compensation rule for {closure}:</strong> {closureGuide.compensation}
        </div>
      )}

      <footer className="explorer-result-footer">
        <a href={STELLAR_TESTNET_CONTRACT_URL} target="_blank" rel="noreferrer">
          Contract on Stellar Expert ↗
        </a>
        <a href={stellarExpertAccountUrl(request.buyer)} target="_blank" rel="noreferrer">
          Buyer account ↗
        </a>
        <a href={stellarExpertAccountUrl(request.seller)} target="_blank" rel="noreferrer">
          Seller account ↗
        </a>
        <span>
          Request #{id} · {utcTimestamp(request.created_at)}
        </span>
      </footer>
    </article>
  );
}
