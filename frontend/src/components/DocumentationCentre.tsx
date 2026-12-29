import { useState } from 'react';
import { CONTRACT_ID, BOND_TOKEN_ID, NETWORK_PASSPHRASE, RPC_URL } from '../contract/config';
import {
  CLOSURE_GUIDE,
  CONTRACT_FUNCTIONS,
  ERROR_DOCS,
  EVENT_DOCS,
  GITHUB_README_URL,
  GITHUB_REPO_URL,
  GITHUB_SOURCE_URL,
  REQUEST_STATUS_GUIDE,
  STELLAR_TESTNET_CONTRACT_URL,
  STORAGE_ENTRIES,
} from '../lib/protocol';

interface Props {
  onOpenExplorer?: () => void;
  onOpenSecurity?: () => void;
}

const DOC_NAV = [
  { id: 'docs-a', letter: 'A', label: 'Introduction' },
  { id: 'docs-b', letter: 'B', label: 'Buyer guide' },
  { id: 'docs-c', letter: 'C', label: 'Seller guide' },
  { id: 'docs-d', letter: 'D', label: 'Request lifecycle' },
  { id: 'docs-e', letter: 'E', label: 'Disputes & arbitration' },
  { id: 'docs-f', letter: 'F', label: 'Technical documentation' },
  { id: 'docs-g', letter: 'G', label: 'Security & limitations' },
];

const WASM_HASH = 'b4e0dc6f5cf88c132797412cf58615a43f7aee94e52e35b9c7d38570357ab807';

function CopyAddressButton({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-secondary btn-sm"
      onClick={() => {
        if (!navigator.clipboard) return;
        void navigator.clipboard.writeText(value).then(
          () => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1800);
          },
          () => setCopied(false),
        );
      }}
    >
      {copied ? `${label} copied` : `Copy ${label.toLowerCase()}`}
    </button>
  );
}

export default function DocumentationCentre({ onOpenExplorer, onOpenSecurity }: Props) {
  return (
    <div className="public-page docs-page">
      <section className="public-intro">
        <p className="public-kicker">Documentation centre</p>
        <h2>Understand the product before you interact with it.</h2>
        <p>
          This guide describes the deployed OrbitGuard V2 contract on Stellar Testnet: the roles,
          the request lifecycle, the dispute process, and the technical and security boundaries. It
          is written to match the contract source in{' '}
          <span className="mono">src/lib.rs</span> rather than to overstate what the protocol
          guarantees.
        </p>
        <div className="docs-intro-meta">
          <span className="testnet-badge">Stellar Testnet only</span>
          <span>No buyer payment escrow</span>
          <span>One configured administrator arbitrator</span>
        </div>
      </section>

      <div className="docs-layout">
        <nav className="docs-index" aria-label="Documentation sections">
          <p className="docs-index-title">Contents</p>
          {DOC_NAV.map((item) => (
            <a key={item.id} href={`#${item.id}`}>
              <span className="docs-index-letter">{item.letter}</span>
              <span>{item.label}</span>
            </a>
          ))}
        </nav>

        <div className="docs-content">
          {/* A — Introduction */}
          <section id="docs-a" className="docs-section">
            <p className="docs-section-tag">A · Introduction</p>
            <h3>What OrbitGuard is</h3>
            <p>
              OrbitGuard is a bonded delivery protection protocol built on Stellar using a Soroban
              smart contract. It is designed to add accountability to service relationships: a
              service provider (seller) deposits native XLM collateral, publishes a service
              commitment, and a customer (buyer) opens a time-bound protected request against that
              commitment.
            </p>
            <p>
              When a request is opened, the contract reserves the commitment&apos;s{' '}
              <span className="mono">bond_per_request</span> from the seller&apos;s collateral. The
              request then moves through evidence submission, a buyer review window, optional
              dispute and arbitration, and finally a recorded closure. Every financial action is
              authorized by the relevant Stellar account.
            </p>
            <div className="docs-callout docs-callout-key">
              <h4>Seller collateral only — not an escrow service</h4>
              <p>
                OrbitGuard reserves the seller&apos;s XLM bond. It never collects, holds, transfers
                or guarantees the buyer&apos;s payment for the underlying service. Reserved
                collateral is not compensation already paid to a buyer; compensation only moves if
                the administrator resolves a dispute and awards an amount from the reserved bond.
              </p>
            </div>

            <h4>Participants and permissions</h4>
            <ul>
              <li>
                <strong>Seller</strong> — registers an on-chain seller record, deposits and
                withdraws available XLM collateral, creates and manages commitments, submits
                delivery evidence and one dispute response.
              </li>
              <li>
                <strong>Buyer</strong> — opens protected requests against active commitments,
                accepts or challenges submitted delivery, and may open a missed-deadline dispute
                within its bounded window.
              </li>
              <li>
                <strong>Administrator arbitrator</strong> — the single address stored in contract
                instance storage at <span className="mono">initialize</span>. The only privileged
                in-contract action is <span className="mono">resolve_dispute</span>.
              </li>
              <li>
                <strong>Any account</strong> — may call the permissionless exits{' '}
                <span className="mono">finalize_unchallenged</span>,{' '}
                <span className="mono">expire_active_request</span>,{' '}
                <span className="mono">expire_disputed_request</span> and the four{' '}
                <span className="mono">refresh_*_ttl</span> functions when their conditions are met.
              </li>
            </ul>

            <h4>Deployment identity</h4>
            <div className="docs-address-block">
              <div className="docs-address-row">
                <span>V2 contract (alias <span className="mono">orbitguard-v2</span>)</span>
                <code>{CONTRACT_ID}</code>
              </div>
              <div className="docs-address-row">
                <span>Bond token — native XLM Stellar Asset Contract</span>
                <code>{BOND_TOKEN_ID}</code>
              </div>
              <div className="docs-address-actions">
                <CopyAddressButton label="Contract" value={CONTRACT_ID} />
                <CopyAddressButton label="Token" value={BOND_TOKEN_ID} />
                <a
                  className="btn btn-secondary btn-sm"
                  href={STELLAR_TESTNET_CONTRACT_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  View on Stellar Expert ↗
                </a>
              </div>
            </div>
            <p className="public-note">
              OrbitGuard V2 is a separate Testnet deployment derived from V1. It is not an in-place
              upgrade of the V1 contract, and this frontend targets only the V2 address above.
              Always verify the contract address and the Stellar Testnet network before signing.
            </p>
          </section>

          {/* B — Buyer guide */}
          <section id="docs-b" className="docs-section">
            <p className="docs-section-tag">B · Buyer guide</p>
            <h3>Using OrbitGuard as a buyer</h3>
            <ol className="docs-steps">
              <li>
                <strong>Connect a Stellar-native wallet on Testnet.</strong> Wallet connection is
                only needed for actions that require your signature; public reads and the protocol
                explorer work without a wallet.
              </li>
              <li>
                <strong>Review active commitments.</strong> Each commitment shows the seller
                address, a 32-byte <span className="mono">terms_hash</span>,{' '}
                <span className="mono">bond_per_request</span> and creation time. The frontend does
                not fetch the off-chain terms document behind the hash; obtain and verify it with
                the seller separately.
              </li>
              <li>
                <strong>Open a protected request.</strong> Call{' '}
                <span className="mono">open_request(buyer, commitment_id, deadline)</span>. The
                deadline must be in the future and no more than 30 days from the current ledger
                time. You may hold at most 5 active requests. The contract reserves the
                commitment&apos;s <span className="mono">bond_per_request</span> from the
                seller&apos;s available collateral; no buyer funds are transferred.
              </li>
              <li>
                <strong>Wait for delivery evidence.</strong> The seller may submit a 32-byte
                evidence hash until the request deadline. The contract stores only the hash and
                begins a 5-day buyer review period.
              </li>
              <li>
                <strong>Review and respond.</strong> During the review period (ledger time at or
                before <span className="mono">review_deadline</span>), call{' '}
                <span className="mono">accept_delivery</span> to close with{' '}
                <span className="mono">BuyerAccepted</span> and zero compensation, or{' '}
                <span className="mono">challenge_delivery</span> to move the request to{' '}
                <span className="mono">Disputed</span>. Challenge does not automatically slash or
                transfer any collateral.
              </li>
              <li>
                <strong>If the seller misses the deadline.</strong> While the request is still{' '}
                <span className="mono">Active</span>,{' '}
                <span className="mono">open_deadline_dispute</span> is allowed only when{' '}
                <span className="mono">deadline &lt; now ≤ deadline + 2 days</span>. After{' '}
                <span className="mono">deadline + 2 days</span>, anyone may call{' '}
                <span className="mono">expire_active_request</span>, which closes with zero
                compensation.
              </li>
              <li>
                <strong>If you opened a dispute.</strong> The seller has 2 days from the dispute
                opening to submit one response hash through{' '}
                <span className="mono">response_deadline</span>. After{' '}
                <span className="mono">response_deadline</span>, the administrator arbitrator may
                call <span className="mono">resolve_dispute</span> and award{' '}
                <span className="mono">0..=reserved_bond</span> to you. If the administrator does
                not resolve, anyone may call <span className="mono">expire_disputed_request</span>{' '}
                after a further 1-day grace period; that closes with zero compensation.
              </li>
            </ol>
            <div className="docs-callout">
              <h4>What the contract does not do for buyers</h4>
              <p>
                It does not hold your payment, verify the truth of delivery evidence, value a
                dispute, or guarantee a particular compensation outcome. The administrator decides
                compensation within the reserved bond range. Only the configured administrator can
                resolve a dispute.
              </p>
            </div>
            <h4>Boundary conditions to know</h4>
            <ul>
              <li>
                Acceptance and challenge are allowed while ledger time is at or before{' '}
                <span className="mono">review_deadline</span>; after it, they fail with error #20 and
                anyone may call <span className="mono">finalize_unchallenged</span>.
              </li>
              <li>
                <span className="mono">open_deadline_dispute</span> remains available at exactly{' '}
                <span className="mono">deadline + 2 days</span> and fails only after that boundary
                (error #17), because rejection requires{' '}
                <span className="mono">now &gt; deadline + 2 days</span>.
              </li>
              <li>
                <span className="mono">expire_active_request</span> requires{' '}
                <span className="mono">now &gt; deadline + 2 days</span>; at exactly the boundary it
                fails with error #14.
              </li>
              <li>
                Mutual release via <span className="mono">release_request</span> requires both buyer
                and seller authorization in the same invocation. This single-wallet frontend does
                not offer that action.
              </li>
            </ul>
          </section>

          {/* C — Seller guide */}
          <section id="docs-c" className="docs-section">
            <p className="docs-section-tag">C · Seller guide</p>
            <h3>Using OrbitGuard as a seller</h3>
            <ol className="docs-steps">
              <li>
                <strong>Register.</strong> Call{' '}
                <span className="mono">register_seller(seller)</span> from your own address. This
                creates a seller record with zero total and locked bonds.
              </li>
              <li>
                <strong>Deposit XLM collateral.</strong> Call{' '}
                <span className="mono">deposit_bond(seller, amount)</span>. The contract transfers
                native XLM from your account to the contract and adds the amount to{' '}
                <span className="mono">total_bond</span>. Keep enough XLM for Stellar base reserves
                and transaction fees.
              </li>
              <li>
                <strong>Understand available collateral.</strong> Only{' '}
                <span className="mono">total_bond − locked_bond</span> can be withdrawn or newly
                reserved for requests. Locked collateral is reserved by requests that are not yet
                closed.
              </li>
              <li>
                <strong>Publish a service commitment.</strong> Call{' '}
                <span className="mono">create_commitment(seller, terms_hash, bond_per_request)</span>{' '}
                with a 32-byte terms hash and a positive bond amount per request. Creating a
                commitment does not lock collateral. You may deactivate and later reactivate a
                commitment; deactivation does not alter existing requests.
              </li>
              <li>
                <strong>Deliver and submit evidence.</strong> If a buyer opens a request against
                your commitment, submit a 32-byte evidence hash with{' '}
                <span className="mono">submit_evidence(seller, request_id, evidence_hash)</span>{' '}
                while the request is <span className="mono">Active</span> and ledger time is at or
                before the deadline. This stores the hash and starts the 5-day buyer review period.
              </li>
              <li>
                <strong>Respond to disputes.</strong> If the buyer challenges delivery or opens a
                deadline dispute, the request becomes <span className="mono">Disputed</span>. You
                may submit one 32-byte response hash with{' '}
                <span className="mono">submit_dispute_response(seller, request_id, response_hash)</span>{' '}
                while ledger time is at or before <span className="mono">response_deadline</span>.
                Submitting a response does not change the status or extend the deadlines.
              </li>
              <li>
                <strong>Follow closures.</strong> When a request closes, the contract removes{' '}
                <span className="mono">reserved_bond</span> from{' '}
                <span className="mono">locked_bond</span>. Only an arbitrated outcome with
                compensation greater than zero reduces <span className="mono">total_bond</span> by
                the awarded amount and transfers it from the contract to the buyer.
              </li>
              <li>
                <strong>Maintain storage TTLs.</strong> Anyone may call the{' '}
                <span className="mono">refresh_*</span> functions for live entries. They only
                extend TTL and never change balances or request state.
              </li>
            </ol>
            <div className="docs-callout">
              <h4>Seller risks and limits</h4>
              <p>
                Reserved collateral can be awarded to a buyer if the administrator resolves a
                dispute against you. Opening a dispute never moves funds by itself. If you do not
                submit evidence or respond, the request follows the contract&apos;s defined dispute
                and expiry paths; you lose the ability to act once the relevant window closes.
                Negative balances are not possible: withdrawals and reservations are bounded by
                available collateral.
              </p>
            </div>
          </section>

          {/* D — Request lifecycle */}
          <section id="docs-d" className="docs-section">
            <p className="docs-section-tag">D · Request lifecycle</p>
            <h3>Statuses, windows and closure reasons</h3>
            <p>
              Every request starts <span className="mono">Active</span> and ends{' '}
              <span className="mono">Released</span> with a recorded{' '}
              <span className="mono">RequestClosure</span>. Not every request enters a dispute:
              buyer acceptance, unchallenged finalization, mutual release and expiry all close with
              zero compensation and no arbitration.
            </p>

            <div className="docs-table-wrap">
              <table className="docs-table docs-status-table">
                <thead>
                  <tr>
                    <th scope="col">Status</th>
                    <th scope="col">Meaning</th>
                  </tr>
                </thead>
                <tbody>
                  {(['Active', 'Submitted', 'Disputed', 'Released'] as const).map((status) => (
                    <tr key={status}>
                      <td>
                        <span className="mono">{status}</span>
                      </td>
                      <td>{REQUEST_STATUS_GUIDE[status].description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h4>Six closure reasons</h4>
            <div className="docs-table-wrap">
              <table className="docs-table docs-closure-table">
                <thead>
                  <tr>
                    <th scope="col">Closure</th>
                    <th scope="col">Trigger</th>
                    <th scope="col">Compensation</th>
                    <th scope="col">Function</th>
                  </tr>
                </thead>
                <tbody>
                  {(Object.keys(CLOSURE_GUIDE) as (keyof typeof CLOSURE_GUIDE)[]).map((key) => (
                    <tr key={key}>
                      <td>
                        <span className="mono">{key}</span>
                      </td>
                      <td>{CLOSURE_GUIDE[key].trigger}</td>
                      <td>{CLOSURE_GUIDE[key].compensation}</td>
                      <td>
                        <span className="mono">{CLOSURE_GUIDE[key].functionName}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h4>Timing rules and exact boundaries</h4>
            <div className="docs-table-wrap">
              <table className="docs-table">
                <thead>
                  <tr>
                    <th scope="col">Rule</th>
                    <th scope="col">Constant</th>
                    <th scope="col">Contract condition</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Maximum request duration</td>
                    <td>30 days</td>
                    <td>
                      <span className="mono">now &lt; deadline ≤ now + 30 days</span>
                    </td>
                  </tr>
                  <tr>
                    <td>Active requests per buyer</td>
                    <td>5</td>
                    <td>
                      <span className="mono">BuyerActiveRequests(buyer) &lt; 5</span>
                    </td>
                  </tr>
                  <tr>
                    <td>Evidence submission</td>
                    <td>Request deadline</td>
                    <td>
                      <span className="mono">status == Active &amp;&amp; now ≤ deadline</span>
                    </td>
                  </tr>
                  <tr>
                    <td>Buyer review period</td>
                    <td>5 days from evidence submission</td>
                    <td>
                      <span className="mono">review_deadline = submitted_at + 5 days</span>; accept or
                      challenge while <span className="mono">now ≤ review_deadline</span>
                    </td>
                  </tr>
                  <tr>
                    <td>Unchallenged finalization</td>
                    <td>After review deadline</td>
                    <td>
                      <span className="mono">Submitted &amp;&amp; now &gt; review_deadline</span>
                    </td>
                  </tr>
                  <tr>
                    <td>Deadline dispute window</td>
                    <td>2 days after deadline</td>
                    <td>
                      <span className="mono">Active &amp;&amp; deadline &lt; now ≤ deadline + 2 days</span>
                    </td>
                  </tr>
                  <tr>
                    <td>Active request expiry</td>
                    <td>After deadline + 2 days</td>
                    <td>
                      <span className="mono">Active &amp;&amp; now &gt; deadline + 2 days</span>
                    </td>
                  </tr>
                  <tr>
                    <td>Seller dispute response</td>
                    <td>2 days from dispute opening</td>
                    <td>
                      <span className="mono">response_deadline = opened_at + 2 days</span>; one
                      response while <span className="mono">now ≤ response_deadline</span>
                    </td>
                  </tr>
                  <tr>
                    <td>Administrator arbitration</td>
                    <td>After response deadline</td>
                    <td>
                      <span className="mono">Disputed &amp;&amp; now &gt; response_deadline</span>;
                      may resolve during the 1-day grace period and while the request remains Disputed
                    </td>
                  </tr>
                  <tr>
                    <td>Arbitration grace period</td>
                    <td>1 day after response deadline</td>
                    <td>
                      Expiry requires <span className="mono">now &gt; response_deadline + 1 day</span>;
                      administrator may still resolve until expiry closes the request
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="public-note">
              All times are Soroban ledger timestamps in seconds. Frontend dates are displayed in
              UTC, while the request form accepts a local datetime. The contract compares against
              ledger time, not the browser clock.
            </p>
          </section>

          {/* E — Disputes & arbitration */}
          <section id="docs-e" className="docs-section">
            <p className="docs-section-tag">E · Disputes &amp; arbitration</p>
            <h3>Bounded dispute path, administrator-controlled resolution</h3>
            <p>
              A request becomes <span className="mono">Disputed</span> only if the buyer calls{' '}
              <span className="mono">challenge_delivery</span> during the review period, or calls{' '}
              <span className="mono">open_deadline_dispute</span> within the bounded window after
              the delivery deadline. Neither call transfers or slashes collateral.
            </p>
            <div className="docs-timeline">
              <div>
                <strong>1 · Dispute opened</strong>
                <span>
                  Status becomes <span className="mono">Disputed</span> and{' '}
                  <span className="mono">response_deadline = opened_at + 2 days</span>. The
                  reserved bond stays locked.
                </span>
              </div>
              <div>
                <strong>2 · Seller response window (2 days)</strong>
                <span>
                  The seller may store one 32-byte <span className="mono">seller_response_hash</span>{' '}
                  while <span className="mono">now ≤ response_deadline</span>. The contract does
                  not validate the content behind the hash. Administrator resolution is blocked
                  with error #23 through the exact response deadline.
                </span>
              </div>
              <div>
                <strong>3 · Arbitration after the response window</strong>
                <span>
                  Only the configured administrator may call{' '}
                  <span className="mono">resolve_dispute(arbitrator, request_id, buyer_compensation)</span>{' '}
                  and only while <span className="mono">now &gt; response_deadline</span>. The
                  award must satisfy <span className="mono">0 ≤ buyer_compensation ≤ reserved_bond</span>.
                </span>
              </div>
              <div>
                <strong>4 · Grace period and permissionless timeout</strong>
                <span>
                  During the 1-day arbitration grace period after{' '}
                  <span className="mono">response_deadline</span>, the administrator can still
                  resolve; expiration is blocked with error #31. Once{' '}
                  <span className="mono">now &gt; response_deadline + 1 day</span>, anyone may call{' '}
                  <span className="mono">expire_disputed_request</span>, closing as{' '}
                  <span className="mono">DisputeTimeout</span> with zero compensation.
                </span>
              </div>
              <div>
                <strong>5 · Request is Released</strong>
                <span>
                  The reserved bond is removed from <span className="mono">locked_bond</span>. If
                  compensation is greater than zero on an <span className="mono">Arbitrated</span>{' '}
                  closure, the contract transfers that amount to the buyer and decreases{' '}
                  <span className="mono">total_bond</span> by the same amount.
                </span>
              </div>
            </div>
            <div className="docs-callout docs-callout-warn">
              <h4>Trust assumption: one administrator arbitrator</h4>
              <p>
                Arbitration is centralized in the single address stored as{' '}
                <span className="mono">Admin</span> during initialization. The frontend reads that
                address from contract instance storage at runtime; it is not hardcoded. The contract
                has no multi-administrator, DAO, appeal or administrator-rotation mechanism. The
                arbitrator can award any amount from 0 to the request&apos;s reserved bond to the
                buyer after the response window, and can decline to resolve (in which case timeout
                expiry becomes available). This is a deliberate prototype trust model, not
                decentralized arbitration.
              </p>
            </div>
          </section>

          {/* F — Technical documentation */}
          <section id="docs-f" className="docs-section">
            <p className="docs-section-tag">F · Technical documentation</p>
            <h3>Contract reference</h3>
            <p>
              The contract is a Rust Soroban contract compiled to WASM and deployed on Stellar
              Testnet. The table below reflects the deployed V2 source and the typed client used by
              this frontend.
            </p>

            <div className="docs-table-wrap">
              <table className="docs-table docs-table-kv">
                <tbody>
                  <tr>
                    <th scope="row">Contract name</th>
                    <td>OrbitGuard (alias <span className="mono">orbitguard-v2</span>)</td>
                  </tr>
                  <tr>
                    <th scope="row">Contract ID</th>
                    <td className="mono">{CONTRACT_ID}</td>
                  </tr>
                  <tr>
                    <th scope="row">Network</th>
                    <td>Stellar Testnet</td>
                  </tr>
                  <tr>
                    <th scope="row">Network passphrase</th>
                    <td className="mono">{NETWORK_PASSPHRASE}</td>
                  </tr>
                  <tr>
                    <th scope="row">Soroban RPC</th>
                    <td className="mono">{RPC_URL}</td>
                  </tr>
                  <tr>
                    <th scope="row">Bond token</th>
                    <td>
                      Native XLM via Stellar Asset Contract <span className="mono">{BOND_TOKEN_ID}</span>
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">WASM SHA-256</th>
                    <td className="mono">{WASM_HASH}</td>
                  </tr>
                  <tr>
                    <th scope="row">Source and repository</th>
                    <td>
                      <a href={GITHUB_SOURCE_URL} target="_blank" rel="noreferrer">
                        src/lib.rs ↗
                      </a>{' '}
                      ·{' '}
                      <a href={GITHUB_REPO_URL} target="_blank" rel="noreferrer">
                        github.com/BigJO22/orbitguard-v2 ↗
                      </a>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <h4>Data types</h4>
            <ul className="docs-type-list">
              <li>
                <span className="mono">SellerInfo</span> —{' '}
                <span className="mono">total_bond: i128</span>,{' '}
                <span className="mono">locked_bond: i128</span>,{' '}
                <span className="mono">registered_at: u64</span>.
              </li>
              <li>
                <span className="mono">ServiceCommitment</span> —{' '}
                <span className="mono">id: u64</span>, <span className="mono">seller: Address</span>,{' '}
                <span className="mono">terms_hash: BytesN&lt;32&gt;</span>,{' '}
                <span className="mono">bond_per_request: i128</span>,{' '}
                <span className="mono">created_at: u64</span>, <span className="mono">active: bool</span>.
              </li>
              <li>
                <span className="mono">ProtectedRequest</span> —{' '}
                <span className="mono">id</span>, <span className="mono">commitment_id</span>,{' '}
                <span className="mono">buyer</span>, <span className="mono">seller</span>,{' '}
                <span className="mono">reserved_bond</span>, <span className="mono">status</span>,{' '}
                <span className="mono">created_at</span>, <span className="mono">deadline</span>,{' '}
                <span className="mono">evidence_hash</span>, <span className="mono">submitted_at</span>,{' '}
                <span className="mono">review_deadline</span>,{' '}
                <span className="mono">response_deadline</span>,{' '}
                <span className="mono">seller_response_hash</span>,{' '}
                <span className="mono">resolved_compensation</span>, <span className="mono">resolved_at</span>.
                The two resolved fields are set only by <span className="mono">resolve_dispute</span>;
                other closures leave them empty and record the reason in{' '}
                <span className="mono">Closure(request_id)</span>.
              </li>
              <li>
                <span className="mono">RequestStatus</span> — <span className="mono">Active</span>,{' '}
                <span className="mono">Submitted</span>, <span className="mono">Disputed</span>,{' '}
                <span className="mono">Released</span>.
              </li>
              <li>
                <span className="mono">RequestClosure</span> —{' '}
                <span className="mono">BuyerAccepted</span>,{' '}
                <span className="mono">UnchallengedFinalization</span>,{' '}
                <span className="mono">MutualRelease</span>, <span className="mono">Arbitrated</span>,{' '}
                <span className="mono">DeadlineExpired</span>, <span className="mono">DisputeTimeout</span>.
              </li>
            </ul>

            <h4>Exported functions ({CONTRACT_FUNCTIONS.length})</h4>
            <div className="docs-table-wrap">
              <table className="docs-table">
                <thead>
                  <tr>
                    <th scope="col">Function</th>
                    <th scope="col">Category</th>
                    <th scope="col">Authorization</th>
                    <th scope="col">Behaviour</th>
                  </tr>
                </thead>
                <tbody>
                  {CONTRACT_FUNCTIONS.map((fn) => (
                    <tr key={fn.name}>
                      <td>
                        <span className="mono">{fn.signature}</span>
                      </td>
                      <td>{fn.category}</td>
                      <td>{fn.auth}</td>
                      <td>{fn.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h4>Storage layout</h4>
            <div className="docs-table-wrap">
              <table className="docs-table">
                <thead>
                  <tr>
                    <th scope="col">Key</th>
                    <th scope="col">Durability</th>
                    <th scope="col">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {STORAGE_ENTRIES.map((entry) => (
                    <tr key={entry.key}>
                      <td>
                        <span className="mono">{entry.key}</span>
                      </td>
                      <td>{entry.durability}</td>
                      <td>{entry.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h4>Events</h4>
            <p>
              Every business lifecycle action emits one <span className="mono">OrbitEvent</span> with
              topics <span className="mono">action: Symbol</span> and{' '}
              <span className="mono">actor: Address</span>, and data{' '}
              <span className="mono">object_id: u64</span> and <span className="mono">amount: i128</span>.
              One-time <span className="mono">initialize</span> and TTL-only{' '}
              <span className="mono">refresh_*</span> calls emit no event. Closure events record the
              request seller as actor for <span className="mono">request_finalize</span>,{' '}
              <span className="mono">request_expire</span> and{' '}
              <span className="mono">dispute_timeout</span> (even when called permissionlessly), and
              the request buyer for <span className="mono">delivery_accept</span> and{' '}
              <span className="mono">request_release</span>. The actor is therefore not necessarily
              the account that submitted a permissionless transaction. The frontend does not run an
              event indexer and does not fabricate event history. In V2,{' '}
              <span className="mono">delivery_accept</span> and{' '}
              <span className="mono">request_release</span> emit amount 0 because no compensation is
              transferred.
            </p>
            <div className="docs-table-wrap">
              <table className="docs-table">
                <thead>
                  <tr>
                    <th scope="col">Action topic</th>
                    <th scope="col">Actor recorded</th>
                    <th scope="col">object_id</th>
                    <th scope="col">amount</th>
                  </tr>
                </thead>
                <tbody>
                  {EVENT_DOCS.map((ev) => (
                    <tr key={ev.action}>
                      <td>
                        <span className="mono">{ev.action}</span>
                      </td>
                      <td>{ev.actor}</td>
                      <td>{ev.object}</td>
                      <td>{ev.amount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h4>Storage TTL and archived-entry recovery</h4>
            <ul>
              <li>
                Persistent threshold <span className="mono">10,000</span> ledgers; persistent
                extend-to <span className="mono">6,000,000</span> ledgers. Instance threshold{' '}
                <span className="mono">10,000</span> ledgers; instance extend-to{' '}
                <span className="mono">6,000,000</span> ledgers. Request-related entries use a
                shared extend-to constant of <span className="mono">6,000,000</span> ledgers for the
                request, seller record, buyer active-request counter and closure.
              </li>
              <li>
                <span className="mono">extend_ttl</span> only takes effect when the remaining TTL is
                at or below the threshold. The host clamps the result to the network&apos;s maximum
                entry TTL. On Testnet (protocol 30) the verified{' '}
                <span className="mono">max_entry_ttl</span> is{' '}
                <span className="mono">3,110,400</span> ledgers — roughly 180 days at a 5-second
                target ledger close time — so the effective ceiling is lower than 6,000,000.
              </li>
              <li>
                The four <span className="mono">refresh_*_ttl</span> functions are permissionless
                and TTL-only. They never change balances, commitments, request status or closures,
                and <strong>they cannot resurrect or restore entries that have already been
                archived</strong> (removed from live ledger state). Refreshing an archived entry fails
                (for example <span className="mono">refresh_seller_ttl</span> returns error #4
                because the entry is missing). Restoring archived entries requires an external
                footprint restore (for example a Soroban RPC{' '}
                <span className="mono">restoreFootprint</span> operation or Stellar CLI workflow),
                which is outside the contract&apos;s own exported functions.
              </li>
              <li>
                Several getters (<span className="mono">get_seller</span>,{' '}
                <span className="mono">get_commitment</span>, <span className="mono">get_request</span>,{' '}
                <span className="mono">get_request_closure</span>) internally extend the TTL of the
                records they read when they are live. Read-only RPC simulation in this frontend
                does not persist those extensions.
              </li>
            </ul>

            <h4>Error codes 1–31</h4>
            <div className="docs-table-wrap">
              <table className="docs-table docs-error-table">
                <thead>
                  <tr>
                    <th scope="col">Code</th>
                    <th scope="col">Name</th>
                    <th scope="col">When it is returned</th>
                  </tr>
                </thead>
                <tbody>
                  {ERROR_DOCS.map((err) => (
                    <tr key={err.code}>
                      <td>
                        <span className="mono">#{err.code}</span>
                      </td>
                      <td>
                        <span className="mono">{err.name}</span>
                      </td>
                      <td>{err.meaning}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h4>V1 → V2 migration</h4>
            <p>
              There is no migration function in the V2 contract and no automatic migration from
              V1. V1 (<span className="mono">orbitguard-bonded</span>) and V2 (
              <span className="mono">orbitguard-v2</span>) are separate deployments with separate
              storage. V1 seller balances, commitments, requests and closures are not imported into
              V2, and this frontend does not read or write the V1 contract.
            </p>

            <h4>Frontend read model and verification</h4>
            <ul>
              <li>
                The frontend reads via Soroban RPC <span className="mono">simulateTransaction</span>{' '}
                with a sentinel source account; no transaction is signed or submitted for reads.
              </li>
              <li>
                The contract exposes no global list or count of sellers, commitments or requests.
                The dashboard probes commitment and request IDs from 1 up to a bounded maximum (50)
                and stops at the first missing ID, then reads each discovered commitment&apos;s
                seller. Sellers without any commitment are only observed when they are the connected
                wallet. Aggregate statistics are labelled accordingly and show{' '}
                <strong>Unavailable</strong> instead of inventing values.
              </li>
              <li>
                The contract source, Rust tests, <span className="mono">cargo check</span>,{' '}
                <span className="mono">cargo clippy</span> and WASM build pass locally, and the
                deployment was smoke-tested live on Testnet. No third-party security audit has been
                performed, and no audit or formal-verification claim is made.
              </li>
            </ul>
            <p>
              Repository: <a href={GITHUB_REPO_URL} target="_blank" rel="noreferrer">{GITHUB_REPO_URL}</a>{' '}
              · README:{' '}
              <a href={GITHUB_README_URL} target="_blank" rel="noreferrer">
                project documentation ↗
              </a>
            </p>
          </section>

          {/* G — Security & limitations */}
          <section id="docs-g" className="docs-section">
            <p className="docs-section-tag">G · Security &amp; limitations</p>
            <h3>What the protocol guarantees — and what it does not</h3>
            <ul>
              <li>
                <strong>Collateral accounting is explicit.</strong> Withdrawals and new reservations
                are bounded by <span className="mono">total_bond − locked_bond</span>; closing a
                request removes its reserved bond from <span className="mono">locked_bond</span>.
                Only an arbitrated award greater than zero reduces{' '}
                <span className="mono">total_bond</span>.
              </li>
              <li>
                <strong>Seller collateral only.</strong> OrbitGuard does not escrow, hold or
                guarantee buyer payments and does not validate off-chain service quality.
              </li>
              <li>
                <strong>Centralized arbitration.</strong> One configured administrator key is the
                sole arbitrator. Key compromise, collusion, censorship or non-resolution are trust
                risks. Timeout expiry prevents indefinite bond lock even if the administrator does
                not act.
              </li>
              <li>
                <strong>Hashes, not content.</strong> Terms, evidence and dispute responses are
                32-byte hashes. The contract cannot verify that a hash corresponds to truthful or
                complete documentation.
              </li>
              <li>
                <strong>Storage expiry.</strong> Persistent entries can be archived if TTL
                maintenance is neglected. <span className="mono">refresh_*</span> cannot restore
                archived entries; external footprint restoration is a separate operational step.
              </li>
              <li>
                <strong>No V1 → V2 migration.</strong> The deployments are separate; V1 state does
                not carry over automatically.
              </li>
              <li>
                <strong>Testnet prototype.</strong> This is a Stellar Testnet deployment for
                demonstration and testing. Testnet XLM has no real-world value, and Testnet ledger
                state may be reset or become temporarily unavailable. It holds no real-value
                guarantees and should not be treated as production financial infrastructure.
              </li>
              <li>
                <strong>No third-party audit.</strong> Local tests and Testnet smoke tests are not
                a substitute for an independent security audit.
              </li>
            </ul>
            <div className="docs-cta-row">
              {onOpenSecurity && (
                <button type="button" className="btn btn-secondary" onClick={onOpenSecurity}>
                  Open Security &amp; Transparency Centre →
                </button>
              )}
              {onOpenExplorer && (
                <button type="button" className="btn" onClick={onOpenExplorer}>
                  Inspect a request →
                </button>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
