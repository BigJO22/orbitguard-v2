import type { LedgerData } from '../contract/client';
import { CONTRACT_ID } from '../contract/config';
import { shortAddress } from '../lib/format';
import { deriveProtocolStats } from '../lib/protocol';
import CollateralVisualiser from './CollateralVisualiser';
import DocumentationCentre from './DocumentationCentre';
import HowItWorks from './HowItWorks';
import LiveProtocolOverview from './LiveProtocolOverview';
import ProtocolExplorer from './ProtocolExplorer';
import SecurityCentre from './SecurityCentre';
import type { Screen } from './ProtocolConsole';

interface Props {
  screen: Screen;
  onNavigate: (next: Screen) => void;
  data: LedgerData;
  onRefresh: () => void | Promise<void>;
}

const SEVEN_STAGES = [
  'Seller registration',
  'Seller deposits XLM collateral',
  'Seller creates a service commitment',
  'Buyer opens a protected request',
  'Seller submits delivery evidence',
  'Buyer accepts or challenges delivery',
  'Request reaches its final resolution',
];

function Arrow() {
  return <span aria-hidden="true">→</span>;
}

function HomePage({
  data,
  onRefresh,
  onNavigate,
}: {
  data: LedgerData;
  onRefresh: () => void | Promise<void>;
  onNavigate: (next: Screen) => void;
}) {
  const stats = deriveProtocolStats(data);

  return (
    <div className="public-page public-home">
      <section className="landing-hero">
        <div className="landing-copy">
          <div className="hero-badges">
            <span className="testnet-badge">Stellar Testnet</span>
            <span className="hero-contract-chip mono" title={CONTRACT_ID}>
              V2 · {shortAddress(CONTRACT_ID)}
            </span>
          </div>
          <p className="hero-kicker">Seller-bonded delivery accountability</p>
          <h2>
            Delivery commitments, backed by <span className="hero-accent">seller collateral.</span>
          </h2>
          <p className="landing-lede">
            OrbitGuard turns delivery commitments into on-chain accountability on Stellar.
            Sellers post native XLM collateral and publish service commitments; when a buyer
            opens a time-bound request, the seller&apos;s bond is reserved until delivery is
            evidenced and the request closes. Buyer payments stay outside the protocol.
          </p>
          <div className="landing-actions">
            <button type="button" className="btn" onClick={() => onNavigate('dashboard')}>
              Launch app
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => onNavigate('explorer')}>
              Explore requests
            </button>
          </div>
          <div className="landing-secondary-links">
            <button type="button" className="text-link" onClick={() => onNavigate('how-it-works')}>
              See the seven-stage lifecycle <Arrow />
            </button>
            <span className="hero-disclaimer">
              Seller collateral only — OrbitGuard does not escrow buyer payments.
            </span>
          </div>
        </div>

        <div className="hero-diagram" aria-label="OrbitGuard seller-bonded delivery model">
          <div className="diagram-orbit orbit-one" />
          <div className="diagram-orbit orbit-two" />
          <div className="diagram-core">
            <span className="diagram-mark">◎</span>
            <strong>OrbitGuard</strong>
            <small>Bonded delivery</small>
          </div>
          <div className="diagram-node node-seller">
            <span>01</span>
            <b>Seller collateral</b>
            <small>Native XLM bond posted</small>
          </div>
          <div className="diagram-node node-request">
            <span>02</span>
            <b>Delivery commitment</b>
            <small>Time-bound buyer request</small>
          </div>
          <div className="diagram-node node-delivery">
            <span>03</span>
            <b>Evidence &amp; resolution</b>
            <small>Review, dispute, closure</small>
          </div>
        </div>
      </section>

      <section className="landing-proof" aria-label="Protocol properties">
        <div>
          <strong>Seller-bonded</strong>
          <span>Collateral is reserved against active delivery commitments — not held as buyer payment.</span>
        </div>
        <div>
          <strong>Time-bound</strong>
          <span>Submission, review and dispute windows are enforced by the contract.</span>
        </div>
        <div>
          <strong>Verifiable</strong>
          <span>Live contract reads and a wallet-free public explorer on Stellar Testnet.</span>
        </div>
      </section>

      <section className="home-accountability" aria-labelledby="accountability-title">
        <div className="section-heading">
          <div>
            <p className="public-kicker">Why OrbitGuard exists</p>
            <h3 id="accountability-title">
              When delivery is contested, promises need a shared record — and collateral behind them.
            </h3>
          </div>
        </div>
        <div className="accountability-grid">
          <article className="accountability-card">
            <p className="public-kicker">The accountability gap</p>
            <h4>Informal promises are hard to enforce when delivery slips.</h4>
            <p>
              Scope, deadlines and delivery evidence usually live across messages and
              disconnected tools. When something goes wrong, there is no shared process for what
              counts as evidence, who must respond, or what happens next.
            </p>
          </article>
          <article className="accountability-card accountability-card-accent">
            <p className="public-kicker">The OrbitGuard model</p>
            <h4>Reserve seller collateral behind every time-bound delivery commitment.</h4>
            <p>
              Sellers deposit native XLM collateral and publish a service commitment with a bond
              per request. When a buyer opens a protected request, the contract reserves that
              collateral, records deadlines and evidence hashes, and applies bounded review,
              dispute and expiry rules. Buyer payments remain outside the protocol.
            </p>
          </article>
        </div>
      </section>

      <LiveProtocolOverview data={data} onRefresh={onRefresh} />

      <section className="home-collateral" aria-labelledby="home-collateral-title">
        <div className="section-heading">
          <div>
            <p className="public-kicker">Collateral visualiser</p>
            <h3 id="home-collateral-title">Available vs. reserved seller bond.</h3>
            <p className="section-lede">
              A live breakdown derived from seller records read from the contract. Locked collateral
              is reserved against open requests; it is not compensation already paid to buyers.
            </p>
          </div>
        </div>
        <CollateralVisualiser
          totalBond={stats.totalCollateral}
          lockedBond={stats.lockedCollateral}
          availableBond={stats.availableCollateral}
          reservingRequestCount={stats.inFlightRequests}
          loading={data.loading}
          title="Observed seller collateral across the V2 contract"
          subtitle={
            data.lastUpdated !== null
              ? 'Available collateral is unreserved deposited seller bond. Locked collateral is reserved against requests that have not yet closed.'
              : 'Waiting for the first successful contract read.'
          }
        />
      </section>

      <section className="home-lifecycle" aria-labelledby="home-lifecycle-title">
        <div className="section-heading">
          <div>
            <p className="public-kicker">How it works</p>
            <h3 id="home-lifecycle-title">Seven stages from registration to resolution.</h3>
            <p className="section-lede">
              Select any stage in the interactive lifecycle to see what happens, who initiates it,
              which wallet authorization is required, the exact contract function and the state
              change it causes.
            </p>
          </div>
          <button type="button" className="btn btn-secondary" onClick={() => onNavigate('how-it-works')}>
            Explore the lifecycle <Arrow />
          </button>
        </div>
        <ol className="home-stage-strip">
          {SEVEN_STAGES.map((title, index) => (
            <li key={title}>
              <button
                type="button"
                className="home-stage-chip"
                onClick={() => onNavigate('how-it-works')}
              >
                <span>{String(index + 1).padStart(2, '0')}.</span>
                <strong>{title}</strong>
              </button>
            </li>
          ))}
        </ol>
      </section>

      <section className="home-links" aria-label="Explore the protocol">
        <button type="button" className="home-link-card" onClick={() => onNavigate('explorer')}>
          <p className="public-kicker">Public explorer</p>
          <h3>Inspect any request by ID</h3>
          <p>
            Read request status, evidence hash, deadlines, resolution fields and closure directly
            from Stellar Testnet. No wallet required.
          </p>
          <span className="home-link-action">Explore Requests <Arrow /></span>
        </button>
        <button type="button" className="home-link-card" onClick={() => onNavigate('docs')}>
          <p className="public-kicker">Documentation centre</p>
          <h3>Buyer, seller and technical guides</h3>
          <p>
            Sections A–G cover the lifecycle, disputes, contract functions, storage, events, error
            codes, TTL rules and Testnet limitations.
          </p>
          <span className="home-link-action">Read documentation <Arrow /></span>
        </button>
        <button type="button" className="home-link-card" onClick={() => onNavigate('security')}>
          <p className="public-kicker">Security &amp; transparency</p>
          <h3>Authority, expiry and limits</h3>
          <p>
            Understand collateral reservation, compensation rules, the single administrator
            arbitrator, storage expiry and unsupported features.
          </p>
          <span className="home-link-action">Review security <Arrow /></span>
        </button>
      </section>

      <section className="landing-bottom">
        <div>
          <p className="public-kicker">Seller-bonded, not buyer escrow</p>
          <h3>Put delivery accountability on the record.</h3>
          <p>
            Inspect live contract state without a wallet, or launch the workspace with a Stellar
            wallet on Testnet. OrbitGuard reserves seller collateral only — it never holds buyer
            payments.
          </p>
        </div>
        <div className="landing-bottom-actions">
          <button type="button" className="btn btn-secondary" onClick={() => onNavigate('explorer')}>
            Explore requests
          </button>
          <button type="button" className="btn" onClick={() => onNavigate('dashboard')}>
            Launch app
          </button>
        </div>
      </section>

      <div className="public-contract-line">
        <span>V2 CONTRACT</span>
        <code>{CONTRACT_ID}</code>
        <span>·</span>
        <span>STELLAR TESTNET</span>
      </div>
    </div>
  );
}

export default function PublicPages({ screen, onNavigate, data, onRefresh }: Props) {
  const go = (next: Screen) => () => onNavigate(next);

  if (screen === 'how-it-works') {
    return <HowItWorks onReadDocs={go('docs')} />;
  }

  if (screen === 'docs') {
    return (
      <DocumentationCentre onOpenExplorer={go('explorer')} onOpenSecurity={go('security')} />
    );
  }

  if (screen === 'security') {
    return (
      <SecurityCentre data={data} onOpenDocs={go('docs')} onOpenExplorer={go('explorer')} />
    );
  }

  if (screen === 'explorer') {
    return <ProtocolExplorer />;
  }

  if (screen === 'about') {
    return (
      <div className="public-page">
        <section className="public-intro">
          <p className="public-kicker">About the project</p>
          <h2>
            Seller-bonded accountability for the delivery commitments businesses make.
          </h2>
          <p>
            OrbitGuard makes delivery commitments easier to verify — and harder to abandon — by
            reserving seller collateral on-chain until each time-bound request reaches a clear
            resolution.
          </p>
        </section>
        <section className="about-columns">
          <article>
            <p className="public-kicker">The problem</p>
            <h3>Trust is often informal.</h3>
            <p>
              When buyers and service providers coordinate online, expectations, deadlines and
              evidence can be scattered across messages and platforms. If delivery is contested,
              the parties may have no shared process for what happens next.
            </p>
          </article>
          <article>
            <p className="public-kicker">The approach</p>
            <h3>Put the commitment on-chain.</h3>
            <p>
              OrbitGuard records service commitments, reserves seller collateral for active
              requests and makes the request lifecycle visible through a Soroban contract on
              Stellar. It is a bonded delivery protection protocol for seller collateral — not an
              escrow service for buyer payments.
            </p>
          </article>
          <article>
            <p className="public-kicker">The boundaries</p>
            <h3>Transparent about what is centralized.</h3>
            <p>
              One configured administrator arbitrates disputes, storage entries require TTL
              maintenance, and V2 is a separate Testnet deployment from V1 with no automatic
              migration. These limits are documented openly rather than hidden.
            </p>
          </article>
          <article>
            <p className="public-kicker">Built on Stellar</p>
            <h3>Native XLM collateral and wallet-authorized actions.</h3>
            <p>
              OrbitGuard V2 is deployed on Stellar Testnet and uses native XLM through the Stellar
              Asset Contract. It is an independent project; “Built on Stellar” describes the
              underlying network and does not imply endorsement by the Stellar Development
              Foundation.
            </p>
          </article>
        </section>
        <section className="public-callout">
          <div>
            <p className="public-kicker">Read the details</p>
            <h3>Inspect the contract, the rules and the limits.</h3>
            <p>
              Browse the documentation centre and security centre, or query a live request without
              connecting a wallet.
            </p>
          </div>
          <div className="public-callout-actions">
            <button type="button" className="btn" onClick={go('explorer')}>
              Explore Requests
            </button>
            <button type="button" className="btn btn-secondary" onClick={go('docs')}>
              Documentation
            </button>
            <button type="button" className="btn btn-secondary" onClick={go('security')}>
              Security &amp; Transparency
            </button>
          </div>
        </section>
        <div className="public-contract-line">
          <span>V2 CONTRACT</span>
          <code>{CONTRACT_ID}</code>
          <span>·</span>
          <span>STELLAR TESTNET</span>
        </div>
      </div>
    );
  }

  return <HomePage data={data} onRefresh={onRefresh} onNavigate={onNavigate} />;
}
