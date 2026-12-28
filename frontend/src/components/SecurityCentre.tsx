import type { LedgerData } from '../contract/client';
import { BOND_TOKEN_ID, CONTRACT_ID } from '../contract/config';
import { shortAddress, utcDateTime } from '../lib/format';
import {
  GITHUB_README_URL,
  GITHUB_REPO_URL,
  GITHUB_SOURCE_URL,
  STELLAR_TESTNET_CONTRACT_URL,
  stellarExpertAccountUrl,
} from '../lib/protocol';

interface Props {
  data: LedgerData;
  onOpenDocs: () => void;
  onOpenExplorer: () => void;
}

const ADMIN_CAPABILITIES: {
  capability: string;
  allowed: 'Yes' | 'No' | 'Limited';
  detail: string;
}[] = [
  {
    capability: 'Resolve a Disputed request after the seller response window',
    allowed: 'Yes',
    detail:
      'resolve_dispute(arbitrator, request_id, buyer_compensation). Requires the admin signature, status Disputed, ledger time strictly after response_deadline, and 0 ≤ compensation ≤ reserved_bond.',
  },
  {
    capability: 'Award compensation from a seller bond to a buyer',
    allowed: 'Limited',
    detail:
      'Only through resolve_dispute on a Disputed request, capped at that request’s reserved_bond. There is no discretionary withdrawal function.',
  },
  {
    capability: 'Withdraw seller collateral to the admin or any third party',
    allowed: 'No',
    detail:
      'Only the seller can call withdraw_bond, and only up to total_bond − locked_bond. resolve_dispute can only pay the request’s buyer.',
  },
  {
    capability: 'Move, freeze or reassign a seller’s or buyer’s funds',
    allowed: 'No',
    detail: 'No such function exists in the contract.',
  },
  {
    capability: 'Pause the contract or block requests, evidence or expiry',
    allowed: 'No',
    detail: 'No pause, freeze or blocklist mechanism exists in the contract.',
  },
  {
    capability: 'Change the bond token, fee parameters or timing constants',
    allowed: 'No',
    detail:
      'BondToken is set once in initialize; timing constants are compile-time Rust constants. No setter functions are exported.',
  },
  {
    capability: 'Add or remove arbitrators, or change the Admin address',
    allowed: 'No',
    detail:
      'Admin is written once by initialize and there is no transfer-admin or multi-admin function.',
  },
  {
    capability: 'Resolve an Active or Submitted request, or a dispute during the response window',
    allowed: 'No',
    detail:
      'resolve_dispute rejects with error #22 unless status is Disputed and with error #23 while ledger time is at or before response_deadline.',
  },
  {
    capability: 'Upgrade, migrate or initialize the contract again',
    allowed: 'No',
    detail:
      'No contract function upgrades code, migrates state or re-runs initialize. initialize fails with error #1 once initialized.',
  },
  {
    capability: 'Call permissionless expiry and finalization functions',
    allowed: 'Yes',
    detail:
      'Anyone, including the admin, can call finalize_unchallenged, expire_active_request and expire_disputed_request when their timing conditions are met. These always close with zero compensation.',
  },
];

export default function SecurityCentre({ data, onOpenDocs, onOpenExplorer }: Props) {
  const admin = data.admin;
  const lastUpdated =
    data.lastUpdated !== null ? utcDateTime(data.lastUpdated) : 'Not yet available';

  return (
    <div className="public-page security-page">
      <section className="public-intro">
        <p className="public-kicker">Security &amp; transparency centre</p>
        <h2>Know exactly who can do what, and what happens when no one acts.</h2>
        <p>
          OrbitGuard is a Testnet prototype built around explicit collateral accounting, bounded
          timing windows and wallet-authorized actions. This page states the trust assumptions,
          administrator powers and limitations of the deployed V2 contract plainly — including the
          parts that are centralized or unsupported.
        </p>
        <div className="security-status-row">
          <span className="testnet-badge">Stellar Testnet only</span>
          <span className="security-status-pill">No third-party audit completed</span>
          <span className="security-status-pill">Seller collateral only</span>
          <span className="security-status-pill">Single administrator arbitrator</span>
        </div>
      </section>

      <section className="security-facts" aria-labelledby="security-facts-title">
        <div className="section-topline">
          <div>
            <p className="eyebrow">Deployment facts</p>
            <h2 id="security-facts-title">What this frontend is currently reading</h2>
          </div>
        </div>
        <dl className="security-facts-grid">
          <div>
            <dt>V2 contract</dt>
            <dd>
              <a
                className="mono"
                href={STELLAR_TESTNET_CONTRACT_URL}
                target="_blank"
                rel="noreferrer"
                title={CONTRACT_ID}
              >
                {shortAddress(CONTRACT_ID)} ↗
              </a>
              <span className="security-fact-note">{CONTRACT_ID}</span>
            </dd>
          </div>
          <div>
            <dt>Bond token</dt>
            <dd>
              Native XLM (Stellar Asset Contract)
              <span className="security-fact-note mono">{BOND_TOKEN_ID}</span>
            </dd>
          </div>
          <div>
            <dt>Configured arbitrator</dt>
            <dd>
              {admin ? (
                <>
                  <a
                    className="mono"
                    href={stellarExpertAccountUrl(admin)}
                    target="_blank"
                    rel="noreferrer"
                    title={admin}
                  >
                    {shortAddress(admin)} ↗
                  </a>
                  <span className="security-fact-note mono">{admin}</span>
                </>
              ) : (
                <>
                  {data.loading ? 'Loading from contract…' : 'Unavailable — contract read failed'}
                  <span className="security-fact-note">
                    Read at runtime from contract instance storage, never hardcoded in the frontend.
                  </span>
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Last successful contract read</dt>
            <dd>
              {lastUpdated}
              <span className="security-fact-note">
                {data.error
                  ? `Latest refresh failed: ${data.error}`
                  : 'Live reads use Soroban RPC simulation only.'}
              </span>
            </dd>
          </div>
        </dl>
        <p className="security-facts-note">
          The arbitrator address is a public on-chain value. This page never displays or requests
          private keys, seed phrases or signing material. The frontend does not ship admin
          credentials and does not hardcode the arbitrator address.
        </p>
      </section>

      <div className="security-grid">
        <section className="security-card">
          <p className="eyebrow">01 · Collateral reservation</p>
          <h3>How seller collateral is reserved</h3>
          <ul>
            <li>
              A seller registers with <span className="mono">register_seller</span> and deposits
              native XLM with <span className="mono">deposit_bond</span>. The token transfer moves
              XLM from the seller to the contract, and{' '}
              <span className="mono">total_bond</span> increases by the deposited amount.
            </li>
            <li>
              A commitment stores <span className="mono">bond_per_request</span>. Opening a request
              checks that the commitment is active, the buyer has fewer than 5 active requests,
              and the seller has at least <span className="mono">bond_per_request</span> in
              available collateral.
            </li>
            <li>
              <span className="mono">open_request</span> increments the seller&apos;s{' '}
              <span className="mono">locked_bond</span> by the commitment&apos;s{' '}
              <span className="mono">bond_per_request</span> and stores it as the request&apos;s{' '}
              <span className="mono">reserved_bond</span>. <strong>No token transfer occurs</strong>{' '}
              when a request is opened.
            </li>
            <li>
              Available collateral is <span className="mono">total_bond − locked_bond</span>.
              Withdrawals are rejected with error #6 if they exceed that amount. Locked collateral
              cannot be withdrawn while reserved.
            </li>
            <li>
              Closing a request removes <span className="mono">reserved_bond</span> from{' '}
              <span className="mono">locked_bond</span>, making that collateral available again
              unless an arbitrated compensation reduces <span className="mono">total_bond</span>.
            </li>
          </ul>
          <div className="security-callout">
            <strong>Reserved is not paid.</strong> Locked collateral is seller bond reserved against
            open requests. It is <em>not</em> compensation already transferred to a buyer. A token
            transfer to the buyer happens only inside <span className="mono">resolve_dispute</span>{' '}
            when the arbitrator awards an amount greater than zero.
          </div>
        </section>

        <section className="security-card">
          <p className="eyebrow">02 · Compensation calculation</p>
          <h3>When and how compensation moves</h3>
          <ul>
            <li>
              Compensation is determined only by{' '}
              <span className="mono">resolve_dispute(arbitrator, request_id, buyer_compensation)</span>{' '}
              on a request in <span className="mono">Disputed</span> status, after{' '}
              <span className="mono">response_deadline</span> has passed.
            </li>
            <li>
              The valid range is <span className="mono">0 ≤ buyer_compensation ≤ reserved_bond</span>.
              Anything outside the range fails with error #25.
            </li>
            <li>
              If the award is greater than zero, the contract transfers exactly that amount of the
              bond token from the contract to the request&apos;s buyer, decreases the seller&apos;s{' '}
              <span className="mono">total_bond</span> by that amount, stores{' '}
              <span className="mono">resolved_compensation</span> and{' '}
              <span className="mono">resolved_at</span>, and closes the request as{' '}
              <span className="mono">Arbitrated</span>.
            </li>
            <li>
              If the award is zero, no token transfer occurs; the request still closes as{' '}
              <span className="mono">Arbitrated</span> with zero recorded compensation and the full
              reserved bond unlocked.
            </li>
            <li>
              Every other closure — <span className="mono">BuyerAccepted</span>,{' '}
              <span className="mono">UnchallengedFinalization</span>,{' '}
              <span className="mono">MutualRelease</span>, <span className="mono">DeadlineExpired</span>{' '}
              and <span className="mono">DisputeTimeout</span> — transfers zero compensation.
            </li>
          </ul>
          <div className="security-formula">
            <span>Maximum possible compensation</span>
            <strong>reserved_bond = commitment.bond_per_request at request creation</strong>
          </div>
        </section>

        <section className="security-card">
          <p className="eyebrow">03 · Arbitration authority</p>
          <h3>One configured administrator</h3>
          <p>
            The contract stores a single <span className="mono">Admin</span> address in instance
            storage at <span className="mono">initialize(admin, bond_token)</span>. That account is
            the sole arbitrator and the only address that can call{' '}
            <span className="mono">resolve_dispute</span>; all other callers fail with error #21.
          </p>
          <ul>
            <li>
              The administrator cannot resolve during the 2-day seller response window through{' '}
              <span className="mono">response_deadline</span> (error #23).
            </li>
            <li>
              The administrator may resolve after the response deadline while the request remains
              Disputed, including during the 1-day arbitration grace period. The permissionless
              expiry path becomes available after that grace period; whichever transaction
              executes first closes the request and the other then fails because the status is no
              longer Disputed.
            </li>
            <li>
              This is a centralized trust assumption: users rely on the administrator to act
              honestly and promptly. There is no multi-signature, DAO vote, appeal process or
              rotation mechanism in the contract.
            </li>
            <li>
              The Rust source contains no admin pause, upgrade, fee or treasury withdrawal
              function. The admin&apos;s only privileged in-contract action is dispute resolution.
            </li>
          </ul>
        </section>

        <section className="security-card">
          <p className="eyebrow">04 · Expiry &amp; dispute timeouts</p>
          <h3>No indefinite lock, no automatic slashing</h3>
          <div className="security-table-wrap">
            <table className="security-table">
              <thead>
                <tr>
                  <th scope="col">Window</th>
                  <th scope="col">Length</th>
                  <th scope="col">What it controls</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Delivery deadline</td>
                  <td>Buyer-set, max 30 days</td>
                  <td>
                    Evidence may be submitted while <span className="mono">now ≤ deadline</span>.
                    After the deadline an Active request can be disputed by the buyer while{' '}
                    <span className="mono">deadline &lt; now ≤ deadline + 2 days</span>.
                  </td>
                </tr>
                <tr>
                  <td>Buyer review</td>
                  <td>5 days after evidence submission</td>
                  <td>
                    Buyer may accept or challenge while{' '}
                    <span className="mono">now ≤ review_deadline</span>. After it, anyone can
                    finalize an unchallenged delivery.
                  </td>
                </tr>
                <tr>
                  <td>Seller dispute response</td>
                  <td>2 days from dispute opening</td>
                  <td>
                    One response hash while <span className="mono">now ≤ response_deadline</span>.
                    Arbitration is blocked through the exact response deadline and becomes
                    available only after it.
                  </td>
                </tr>
                <tr>
                  <td>Arbitration grace</td>
                  <td>1 day after response deadline</td>
                  <td>
                    Admin may still resolve; permissionless{' '}
                    <span className="mono">expire_disputed_request</span> is blocked until{' '}
                    <span className="mono">now &gt; response_deadline + 1 day</span>.
                  </td>
                </tr>
                <tr>
                  <td>Active request expiry</td>
                  <td>After deadline + 2 days</td>
                  <td>
                    Anyone may call <span className="mono">expire_active_request</span> strictly
                    after <span className="mono">deadline + 2 days</span>; closes with zero
                    compensation.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="security-card-note">
            Opening a dispute never moves funds by itself. Expiry and timeout paths always close
            with zero compensation and only unlock the seller&apos;s reserved collateral, preventing
            bonds from being locked forever.
          </p>
        </section>

        <section className="security-card">
          <p className="eyebrow">05 · Storage expiry</p>
          <h3>TTL maintenance and archived-entry limits</h3>
          <ul>
            <li>
              Persistent and instance entries use a threshold of{' '}
              <span className="mono">10,000</span> ledgers and request an extension to{' '}
              <span className="mono">6,000,000</span> ledgers. Soroban applies the extension only
              when remaining TTL is at or below the threshold, and clamps it to the network&apos;s
              maximum entry TTL.
            </li>
            <li>
              On Testnet (protocol 30), the verified{' '}
              <span className="mono">max_entry_ttl</span> is{' '}
              <span className="mono">3,110,400</span> ledgers — approximately 180 days at a 5-second
              ledger target. This is lower than the requested 6,000,000.
            </li>
            <li>
              The permissionless <span className="mono">refresh_seller_ttl</span>,{' '}
              <span className="mono">refresh_commitment_ttl</span>,{' '}
              <span className="mono">refresh_request_ttl</span> and{' '}
              <span className="mono">refresh_closure_ttl</span> functions extend TTL only. They do
              not change balances, commitments, statuses or closures.
            </li>
            <li>
              <strong>Archived entries cannot be restored by these functions.</strong> Once an
              entry has left live ledger state, a refresh call fails because the entry no longer
              exists. Recovery requires an external footprint restore (outside the contract&apos;s
              exported functions), and nothing in this frontend performs or automates that.
            </li>
          </ul>
        </section>

        <section className="security-card">
          <p className="eyebrow">06 · Unsupported features &amp; non-goals</p>
          <h3>What OrbitGuard deliberately does not do</h3>
          <ul className="security-unsupported">
            <li>
              <strong>Buyer payment escrow</strong> — the contract never collects, holds or releases
              the buyer&apos;s payment for the service.
            </li>
            <li>
              <strong>Off-chain content storage or validation</strong> — only 32-byte hashes are
              stored; the contract cannot verify documents, files or delivery quality.
            </li>
            <li>
              <strong>Automatic slashing</strong> — opening a challenge or deadline dispute does
              not transfer collateral. Only <span className="mono">resolve_dispute</span> can award
              compensation.
            </li>
            <li>
              <strong>Decentralized or multi-party arbitration</strong> — no multi-admin, DAO,
              jury, appeal or arbitrator rotation features exist.
            </li>
            <li>
              <strong>Partial delivery or milestone payments</strong> — each request has a single
              reserved bond and a single closure.
            </li>
            <li>
              <strong>Multiple bond assets</strong> — only the token configured at{' '}
              <span className="mono">initialize</span> (native XLM SAC on Testnet) is used.
            </li>
            <li>
              <strong>V1 → V2 migration</strong> — the deployments are separate; V1 balances,
              commitments and requests are not imported automatically.
            </li>
            <li>
              <strong>Event indexing or historical search</strong> — the frontend reads current
              contract storage and does not fabricate event histories or transaction hashes.
            </li>
            <li>
              <strong>Mainnet or production financial guarantees</strong> — this is a Testnet
              prototype with no third-party security audit.
            </li>
          </ul>
        </section>
      </div>

      <section className="security-authority">
        <div className="section-topline">
          <div>
            <p className="eyebrow">Administrator capabilities &amp; limits</p>
            <h2>Can the administrator do this?</h2>
          </div>
        </div>
        <div className="security-table-wrap">
          <table className="security-table security-authority-table">
            <thead>
              <tr>
                <th scope="col">Capability</th>
                <th scope="col">Admin can?</th>
                <th scope="col">Contract rule</th>
              </tr>
            </thead>
            <tbody>
              {ADMIN_CAPABILITIES.map((row) => (
                <tr key={row.capability}>
                  <td>{row.capability}</td>
                  <td>
                    <span
                      className={`capability-pill ${
                        row.allowed === 'Yes'
                          ? 'capability-yes'
                          : row.allowed === 'Limited'
                            ? 'capability-limited'
                            : 'capability-no'
                      }`}
                    >
                      {row.allowed}
                    </span>
                  </td>
                  <td>{row.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="security-links">
        <div>
          <p className="eyebrow">Verify independently</p>
          <h2>Source code, deployment and documentation</h2>
          <p>
            Every claim on this page can be checked against the public repository and the on-chain
            contract. No audit report exists for this prototype; the verification status is local
            Rust tests plus a live Testnet smoke test of deployment, initialization and sample
            lifecycle calls.
          </p>
        </div>
        <div className="security-link-grid">
          <a href={GITHUB_REPO_URL} target="_blank" rel="noreferrer">
            <strong>GitHub repository</strong>
            <span>BigJO22/orbitguard-v2 ↗</span>
          </a>
          <a href={GITHUB_SOURCE_URL} target="_blank" rel="noreferrer">
            <strong>Contract source</strong>
            <span>src/lib.rs ↗</span>
          </a>
          <a href={GITHUB_README_URL} target="_blank" rel="noreferrer">
            <strong>README &amp; deployment record</strong>
            <span>Verification details and commands ↗</span>
          </a>
          <a href={STELLAR_TESTNET_CONTRACT_URL} target="_blank" rel="noreferrer">
            <strong>Stellar Testnet contract</strong>
            <span>Stellar Expert explorer ↗</span>
          </a>
        </div>
        <div className="security-link-actions">
          <button type="button" className="btn btn-secondary" onClick={onOpenDocs}>
            Documentation centre →
          </button>
          <button type="button" className="btn" onClick={onOpenExplorer}>
            Inspect a request →
          </button>
        </div>
      </section>
    </div>
  );
}
