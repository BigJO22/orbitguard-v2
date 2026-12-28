import { useState } from 'react';

interface Stage {
  id: string;
  number: string;
  title: string;
  short: string;
  happens: string;
  initiator: string;
  authorization: string;
  authRequired: boolean;
  functions: string[];
  stateChanges: string[];
  branch?: string;
}

const STAGES: Stage[] = [
  {
    id: 'register',
    number: '01',
    title: 'Seller registration',
    short: 'Seller joins the protocol',
    happens:
      'A service provider registers an on-chain seller record before depositing collateral or publishing any commitment.',
    initiator: 'Seller',
    authorization: 'Required — the seller address authorizes register_seller.',
    authRequired: true,
    functions: ['register_seller(seller)'],
    stateChanges: [
      'Creates persistent Seller(seller) with total_bond = 0, locked_bond = 0 and the current registered_at timestamp.',
      'Emits OrbitEvent action seller_register.',
    ],
  },
  {
    id: 'deposit',
    number: '02',
    title: 'Seller deposits XLM collateral',
    short: 'Native XLM bond is funded',
    happens:
      'The seller transfers native XLM (the Stellar Asset Contract token configured at initialization) into the contract. This bond is the collateral that can later be reserved against requests.',
    initiator: 'Seller',
    authorization: 'Required — the seller address authorizes deposit_bond and the token transfer.',
    authRequired: true,
    functions: ['deposit_bond(seller, amount)'],
    stateChanges: [
      'Token transfer moves amount from the seller to the contract.',
      'Seller.total_bond increases by amount; locked_bond is unchanged.',
      'Emits OrbitEvent action bond_deposit with the deposited amount.',
    ],
    branch:
      'Sellers may later call withdraw_bond for any amount up to total_bond − locked_bond. Locked collateral cannot be withdrawn.',
  },
  {
    id: 'commitment',
    number: '03',
    title: 'Seller creates a service commitment',
    short: 'Terms hash and bond per request',
    happens:
      'The seller publishes a commitment using a 32-byte hash of their service terms and chooses a positive bond_per_request. Creating the commitment does not lock collateral yet.',
    initiator: 'Seller',
    authorization: 'Required — the seller must already be registered and authorizes create_commitment.',
    authRequired: true,
    functions: ['create_commitment(seller, terms_hash, bond_per_request)'],
    stateChanges: [
      'Stores an active ServiceCommitment with the next commitment ID, terms_hash, bond_per_request and created_at.',
      'Increments NextCommitmentId in instance storage.',
      'Emits OrbitEvent action commit_create with object_id = commitment ID and amount = bond_per_request.',
    ],
    branch:
      'The seller can later call deactivate_commitment or activate_commitment. Deactivation prevents new requests but does not change existing requests.',
  },
  {
    id: 'request',
    number: '04',
    title: 'Buyer opens a protected request',
    short: 'Seller collateral is reserved',
    happens:
      'A buyer selects an active commitment and sets a delivery deadline. The contract reserves the commitment’s bond_per_request from the seller’s available collateral. No buyer payment is transferred or escrowed.',
    initiator: 'Buyer',
    authorization: 'Required — the buyer address authorizes open_request.',
    authRequired: true,
    functions: ['open_request(buyer, commitment_id, deadline)'],
    stateChanges: [
      'Checks now < deadline <= now + 30 days and that the buyer has fewer than 5 active requests.',
      'Checks the commitment is active and bond_per_request <= seller total_bond − locked_bond.',
      'Increments seller.locked_bond by reserved_bond (= bond_per_request); no token transfer occurs.',
      'Creates ProtectedRequest with status Active, reserved_bond, created_at and deadline; increments NextRequestId.',
      'Increments BuyerActiveRequests(buyer) and emits OrbitEvent action request_open.',
    ],
  },
  {
    id: 'evidence',
    number: '05',
    title: 'Seller submits delivery evidence',
    short: 'Evidence hash starts the review clock',
    happens:
      'The assigned seller submits a 32-byte evidence hash before the request deadline. The contract stores only the hash; it never reads the off-chain content.',
    initiator: 'Seller',
    authorization: 'Required — only the request’s seller can authorize submit_evidence.',
    authRequired: true,
    functions: ['submit_evidence(seller, request_id, evidence_hash)'],
    stateChanges: [
      'Requires status Active and ledger time <= deadline.',
      'Stores evidence_hash, submitted_at = now and review_deadline = now + 5 days.',
      'Moves request status to Submitted.',
      'Emits OrbitEvent action evidence_submit.',
    ],
    branch:
      'If the seller never submits by the deadline, the request stays Active. The buyer may open a missed-deadline dispute only while deadline < now <= deadline + 2 days; after that anyone can expire the request.',
  },
  {
    id: 'review',
    number: '06',
    title: 'Buyer accepts or challenges delivery',
    short: 'Accept, challenge, or let review expire',
    happens:
      'During the 5-day buyer review period after evidence submission, the buyer can accept the delivery or challenge it. If the buyer does neither, anyone can finalize the unchallenged request after the review deadline.',
    initiator: 'Buyer (or anyone after the review deadline for finalization)',
    authorization:
      'Required for accept_delivery and challenge_delivery (request buyer). finalize_unchallenged is permissionless and needs no wallet authorization.',
    authRequired: true,
    functions: ['accept_delivery(buyer, request_id)', 'challenge_delivery(buyer, request_id)', 'finalize_unchallenged(request_id)'],
    stateChanges: [
      'accept_delivery: closes the request as BuyerAccepted with zero compensation; locked collateral is released.',
      'challenge_delivery: moves Submitted -> Disputed and sets response_deadline = now + 2 days; emits dispute_open.',
      'finalize_unchallenged (after review_deadline): closes as UnchallengedFinalization with zero compensation.',
    ],
    branch:
      'Not every request enters the dispute path. Most can end through acceptance (or unchallenged finalization) without any arbitration.',
  },
  {
    id: 'resolution',
    number: '07',
    title: 'Request reaches its final resolution',
    short: 'Closure recorded and collateral settled',
    happens:
      'Every path ends in RequestStatus Released and stores a RequestClosure record. The request’s reserved_bond is removed from locked_bond. Only an arbitrated resolution can reduce total_bond by transferring compensation to the buyer.',
    initiator: 'Depends on the path: buyer, seller, administrator arbitrator, or any account for permissionless exits',
    authorization:
      'Depends on the closure path. Arbitrated requires the configured administrator; mutual release requires both buyer and seller; expiry and unchallenged finalization are permissionless.',
    authRequired: true,
    functions: [
      'accept_delivery',
      'finalize_unchallenged',
      'release_request',
      'resolve_dispute',
      'expire_active_request',
      'expire_disputed_request',
    ],
    stateChanges: [
      'Status becomes Released and locked_bond decreases by reserved_bond.',
      'A persistent Closure(request_id) is stored with one of six reasons: BuyerAccepted, UnchallengedFinalization, MutualRelease, Arbitrated, DeadlineExpired or DisputeTimeout.',
      'On Arbitrated, resolved_compensation and resolved_at are set; compensation (0..reserved_bond) greater than zero is transferred from the contract to the buyer and total_bond decreases by that amount.',
      'BuyerActiveRequests(buyer) is decremented when present; a closure event is emitted.',
    ],
    branch:
      'Dispute path timing: the seller has 2 days to submit one response_hash after the dispute opens, through response_deadline. After response_deadline the administrator may resolve while the request remains open, including during the 1-day arbitration grace period; after response_deadline + 1 day anyone may call expire_disputed_request, which closes with zero compensation if the administrator has not resolved first.',
  },
];

export default function HowItWorks({ onReadDocs }: { onReadDocs?: () => void }) {
  const [selected, setSelected] = useState<string>('register');
  const stage = STAGES.find((item) => item.id === selected) ?? STAGES[0];

  return (
    <div className="public-page">
      <section className="public-intro">
        <p className="public-kicker">The request lifecycle</p>
        <h2>Clear expectations before work begins. A defined process when it ends.</h2>
        <p>
          OrbitGuard coordinates service commitments through time-bound requests and seller-provided
          XLM collateral. Select any stage to see what happens, who initiates it, whether wallet
          authorization is required, which contract function is called and what changes on-chain.
        </p>
      </section>

      <div className="lifecycle-explorer">
        <ol className="stage-list" aria-label="Protocol lifecycle stages">
          {STAGES.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className={`stage-button ${selected === item.id ? 'stage-button-active' : ''}`}
                aria-pressed={selected === item.id}
                onClick={() => setSelected(item.id)}
              >
                <span className="stage-number">{item.number}.</span>
                <span className="stage-button-copy">
                  <strong>{item.title}</strong>
                  <small>{item.short}</small>
                </span>
              </button>
            </li>
          ))}
        </ol>

        <article className="stage-detail" aria-live="polite">
          <div className="stage-detail-head">
            <span className="stage-detail-number">{stage.number}</span>
            <div>
              <p className="eyebrow">Stage {stage.number} of 07</p>
              <h3>{stage.title}</h3>
            </div>
          </div>

          <div className="stage-detail-block">
            <h4>What happens</h4>
            <p>{stage.happens}</p>
          </div>

          <dl className="stage-facts">
            <div>
              <dt>Initiator</dt>
              <dd>{stage.initiator}</dd>
            </div>
            <div>
              <dt>Wallet authorization</dt>
              <dd>
                <span className={`auth-pill ${stage.authRequired ? 'auth-pill-required' : 'auth-pill-open'}`}>
                  {stage.authorization}
                </span>
              </dd>
            </div>
            <div className="stage-facts-wide">
              <dt>Contract function{stage.functions.length > 1 ? 's' : ''}</dt>
              <dd className="stage-functions">
                {stage.functions.map((fn) => (
                  <code key={fn}>{fn}</code>
                ))}
              </dd>
            </div>
          </dl>

          <div className="stage-detail-block">
            <h4>What changes in contract state</h4>
            <ul className="stage-change-list">
              {stage.stateChanges.map((change) => (
                <li key={change}>{change}</li>
              ))}
            </ul>
          </div>

          {stage.branch && (
            <div className="stage-branch">
              <strong>Branch / timing note.</strong> {stage.branch}
            </div>
          )}
        </article>
      </div>

      <section className="rules-section">
        <div className="section-topline">
          <div>
            <p className="eyebrow">Timing rules in the deployed contract</p>
            <h2>Defined windows, not open-ended locks</h2>
          </div>
        </div>
        <div className="rule-grid">
          <div>
            <strong>5 days</strong>
            <span>Buyer review period after evidence submission. Accept or challenge during it; afterwards anyone can finalize an unchallenged delivery.</span>
          </div>
          <div>
            <strong>2 days</strong>
            <span>Deadline-dispute opening window after the delivery deadline, and seller dispute response window after a challenge or missed-deadline dispute opens.</span>
          </div>
          <div>
            <strong>1 day</strong>
            <span>Arbitration grace period after the response deadline before permissionless dispute timeout is available.</span>
          </div>
          <div>
            <strong>30 days</strong>
            <span>Maximum delivery deadline a buyer may set when opening a request. Each buyer may hold at most 5 active requests.</span>
          </div>
        </div>
        <p className="public-note">
          These timings are compile-time constants in the current V2 contract. Not every request
          follows the dispute path: a request can end through buyer acceptance, unchallenged
          finalization or mutual release without arbitration. The administrator-controlled
          arbitration model and its limits are described in the Security &amp; Transparency centre.
        </p>
        {onReadDocs && (
          <div className="public-note-actions">
            <button type="button" className="btn btn-secondary" onClick={onReadDocs}>
              Read full documentation →
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
