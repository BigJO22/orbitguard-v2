import { useCallback, useEffect, useState } from 'react';
import ProtocolConsole, { type Screen } from './components/ProtocolConsole';
import PublicPages from './components/PublicPages';
import WalletModal from './components/WalletModal';
import {
  getAdmin,
  getBuyerActiveRequests,
  getHealth,
  getRequestClosure,
  getSeller,
  getXlmBalance,
  listCommitments,
  listRequests,
  type LedgerData,
  type SellerInfo,
} from './contract/client';
import { CONTRACT_ID } from './contract/config';
import { useTransaction } from './contract/useTransaction';
import { shortAddress, utcTimestamp } from './lib/format';
import { useWallet } from './wallet/useWallet';

const EMPTY_DATA: LedgerData = {
  health: null,
  commitments: [],
  requests: [],
  closures: {},
  seller: null,
  sellers: {},
  buyerActive: null,
  admin: null,
  xlmBalance: null,
  error: null,
  loading: true,
  lastUpdated: null,
};

const PUBLIC_NAV: { id: Screen; label: string; hint: string }[] = [
  { id: 'home', label: 'Product overview', hint: 'What OrbitGuard does' },
  { id: 'how-it-works', label: 'How it works', hint: 'Seven-stage lifecycle' },
  { id: 'about', label: 'About OrbitGuard', hint: 'Purpose & architecture' },
];

const PRIMARY_NAV: { id: Screen; label: string; hint: string }[] = [
  { id: 'dashboard', label: 'Overview', hint: 'Live collateral & activity' },
  { id: 'seller', label: 'Seller Bonds', hint: 'XLM collateral' },
  { id: 'commitments', label: 'Commitments', hint: 'Service terms' },
  { id: 'requests', label: 'Requests', hint: 'Browse & filter' },
  { id: 'disputes', label: 'Disputes', hint: 'Response & arbitration' },
];

const REFERENCE_NAV: { id: Screen; label: string; hint: string }[] = [
  { id: 'explorer', label: 'Protocol Explorer', hint: 'Look up any request ID' },
  { id: 'docs', label: 'Documentation', hint: 'Guides A–G & contract' },
  { id: 'security', label: 'Security & Transparency', hint: 'Authority, expiry & limits' },
];

const SCREEN_TITLES: Record<Screen, { title: string; subtitle: string }> = {
  home: { title: 'OrbitGuard V2', subtitle: 'Seller-bonded delivery accountability on Stellar Testnet.' },
  'how-it-works': { title: 'How OrbitGuard works', subtitle: 'A time-bound request lifecycle secured by seller collateral.' },
  explorer: { title: 'Protocol Explorer', subtitle: 'Inspect any request ID from the deployed V2 contract — no wallet required.' },
  docs: { title: 'Documentation', subtitle: 'Guides, request lifecycle, contract reference and current limitations.' },
  security: { title: 'Security & Transparency', subtitle: 'Collateral rules, arbitration authority, storage expiry and limits.' },
  about: { title: 'About OrbitGuard', subtitle: 'Why we are building a more accountable way to coordinate service delivery.' },
  dashboard: { title: 'Protocol overview', subtitle: 'Live state from the deployed Stellar Testnet contract' },
  requests: { title: 'Requests', subtitle: 'Timed requests secured by seller collateral' },
  seller: { title: 'Seller Bonds', subtitle: 'Deposit, withdraw and inspect native XLM collateral' },
  commitments: { title: 'Commitments', subtitle: 'Publish and manage service commitments' },
  'new-request': { title: 'New Request', subtitle: 'Open a timed request against an active commitment' },
  disputes: { title: 'Disputes & Arbitration', subtitle: 'Response windows, administrator review and expiry' },
  details: { title: 'Request Details', subtitle: 'Evidence, lifecycle timeline and eligible actions' },
};

function OrbitMark() {
  return (
    <svg width="24" height="24" viewBox="0 0 22 22" fill="none" aria-hidden="true">
      <circle cx="11" cy="11" r="2.5" fill="currentColor" />
      <ellipse cx="11" cy="11" rx="9.5" ry="4.25" stroke="currentColor" strokeWidth="1.35" transform="rotate(-28 11 11)" />
    </svg>
  );
}

function NavIcon({ id }: { id: Screen }) {
  const paths: Record<string, string> = {
    dashboard: 'M3 3h7v7H3zM14 3h7v4h-7zM14 10h7v11h-7zM3 13h7v8H3z',
    requests: 'M4 5h16v14H4zM8 9h8M8 13h8M8 17h5',
    seller: 'M3 18h18M6 18V9l6-4 6 4v9M10 18v-5h4v5',
    commitments: 'M6 3h9l4 4v14H6zM15 3v5h4M9 12h7M9 16h5',
    disputes: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v6M12 16h.01',
    explorer: 'M11 4a7 7 0 100 14 7 7 0 000-14zM16 16l4.5 4.5',
    docs: 'M6 3h9l4 4v14H6zM15 3v5h4M9 12h7M9 16h7',
    security: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6zM9 12l2 2 4-4',
    'new-request': 'M12 5v14M5 12h14',
    details: 'M4 5h16v14H4zM8 9h8M8 13h8M8 17h4',
  };
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[id] ?? paths.dashboard} />
    </svg>
  );
}

export default function App() {
  const wallet = useWallet();
  const [data, setData] = useState<LedgerData>(EMPTY_DATA);
  const [screen, setScreen] = useState<Screen>('home');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const load = useCallback(async () => {
    setData((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const [health, commitments, requests] = await Promise.all([
        getHealth(),
        listCommitments(),
        listRequests(),
      ]);

      const [closureEntries, sellerEntries, admin] = await Promise.all([
        Promise.all(
          requests.map(async (request) => {
            const id = Number(request.id);
            return [id, await getRequestClosure(id)] as const;
          }),
        ),
        Promise.all(
          Array.from(new Set(commitments.map((c) => c.seller))).map(async (addr) => {
            return [addr, await getSeller(addr)] as const;
          }),
        ),
        getAdmin(),
      ]);
      const closures = Object.fromEntries(closureEntries);
      const sellers: Record<string, SellerInfo> = {};
      for (const [addr, info] of sellerEntries) {
        if (info) sellers[addr] = info;
      }

      let seller = wallet.address ? (sellers[wallet.address] ?? null) : null;
      let buyerActive: number | null = null;
      let xlmBalance: bigint | null = null;
      if (wallet.status === 'connected' && wallet.address) {
        [seller, buyerActive, xlmBalance] = await Promise.all([
          seller ?? getSeller(wallet.address),
          getBuyerActiveRequests(wallet.address),
          getXlmBalance(wallet.address),
        ]);
        // Include the connected seller in the observed seller map even when they
        // have not created a commitment (commitment-derived discovery alone would miss them).
        if (seller) sellers[wallet.address] = seller;
      }

      setData({
        health,
        commitments,
        requests,
        closures,
        seller,
        sellers,
        buyerActive,
        admin,
        xlmBalance,
        error: null,
        loading: false,
        lastUpdated: Date.now(),
      });
    } catch (error) {
      setData((prev) => ({
        ...prev,
        health: prev.health,
        loading: false,
        error:
          error instanceof Error
            ? `Soroban RPC read failed: ${error.message}`
            : 'Soroban RPC read failed.',
      }));
    }
  }, [wallet.address, wallet.status]);

  const transaction = useTransaction(wallet.signTransaction, load);

  useEffect(() => {
    void load();
  }, [load]);

  const navigate = (next: Screen) => {
    setScreen(next);
    setMobileNavOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const hasConnectedWallet = Boolean(wallet.address);
  const disputedCount = data.requests.filter((r) => r.status === 'Disputed').length;
  const networkLabel =
    wallet.status === 'wrong-network'
      ? 'Wrong network'
      : wallet.status === 'connected'
        ? (wallet.walletNetwork ?? 'Checking network…')
        : 'Not connected';

  return (
    <>
      <a className="skip-link" href="#main">Skip to content</a>

      <div className="app-shell">
        <aside className={`sidebar ${mobileNavOpen ? 'sidebar-open' : ''}`} aria-label="Primary navigation">
          <div className="sidebar-top">
            <a className="sidebar-brand" href="#main" onClick={(e) => { e.preventDefault(); navigate('dashboard'); }}>
              <span className="brand-mark"><OrbitMark /></span>
              <span className="brand-copy">
                <strong>OrbitGuard</strong>
                <small>V2 · Seller-bonded delivery</small>
              </span>
            </a>
            <div className="sidebar-network">
              <span className="pulse-dot" aria-hidden="true" />
              <span>Stellar Testnet</span>
            </div>
          </div>

          <div className="sidebar-scroll">
            <p className="sidebar-label">Discover</p>
            <nav className="sidebar-nav" aria-label="Product information">
              {PUBLIC_NAV.map((item) => (
                <button key={item.id} type="button" className={`nav-item ${screen === item.id ? 'nav-item-active' : ''}`} aria-current={screen === item.id ? 'page' : undefined} onClick={() => navigate(item.id)}>
                  <span className="nav-item-copy"><strong>{item.label}</strong><small>{item.hint}</small></span>
                </button>
              ))}
            </nav>
            <p className="sidebar-label sidebar-label-spaced">Workspace</p>
            <nav className="sidebar-nav" aria-label="Screens">
              {PRIMARY_NAV.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`nav-item ${screen === item.id ? 'nav-item-active' : ''}`}
                  aria-current={screen === item.id ? 'page' : undefined}
                  onClick={() => navigate(item.id)}
                >
                  <NavIcon id={item.id} />
                  <span className="nav-item-copy">
                    <strong>{item.label}</strong>
                    <small>{item.hint}</small>
                  </span>
                  {item.id === 'disputes' && disputedCount > 0 && (
                    <span className="nav-count">{disputedCount}</span>
                  )}
                </button>
              ))}
            </nav>

            <p className="sidebar-label sidebar-label-spaced">Public tools</p>
            <nav className="sidebar-nav" aria-label="Public tools">
              {REFERENCE_NAV.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`nav-item ${screen === item.id ? 'nav-item-active' : ''}`}
                  aria-current={screen === item.id ? 'page' : undefined}
                  onClick={() => navigate(item.id)}
                >
                  <NavIcon id={item.id} />
                  <span className="nav-item-copy">
                    <strong>{item.label}</strong>
                    <small>{item.hint}</small>
                  </span>
                </button>
              ))}
            </nav>

            <p className="sidebar-label sidebar-label-spaced">Actions</p>
            <nav className="sidebar-nav" aria-label="Quick actions">
              <button
                type="button"
                className={`nav-item nav-item-compact ${screen === 'new-request' ? 'nav-item-active' : ''}`}
                onClick={() => navigate('new-request')}
              >
                <NavIcon id="new-request" />
                <span className="nav-item-copy"><strong>New request</strong></span>
              </button>
              <button
                type="button"
                className={`nav-item nav-item-compact ${screen === 'details' ? 'nav-item-active' : ''}`}
                onClick={() => navigate('details')}
              >
                <NavIcon id="details" />
                <span className="nav-item-copy"><strong>Request details</strong></span>
              </button>
            </nav>
          </div>

          <div className="sidebar-wallet">
            <p className="sidebar-label">Wallet</p>
            {hasConnectedWallet && wallet.address ? (
              <>
                <div className="sidebar-connected">
                  <span className={`wallet-dot ${wallet.status === 'wrong-network' ? 'wallet-dot-warning' : ''}`} aria-hidden="true" />
                  <div>
                    <strong>{wallet.walletName ?? 'Stellar wallet'}</strong>
                    <small className="mono" title={wallet.address}>{shortAddress(wallet.address)}</small>
                  </div>
                </div>
                <div className="sidebar-network-row">
                  <span>Network</span>
                  <strong>{networkLabel}</strong>
                </div>
                {wallet.status === 'wrong-network' && (
                  <p className="sidebar-wallet-note">Switch to Stellar Testnet before signing transactions.</p>
                )}
                <button
                  type="button"
                  className="btn btn-sidebar-ghost btn-sm btn-block"
                  onClick={() => void wallet.disconnect()}
                >
                  Disconnect
                </button>
              </>
            ) : (
              <>
                <p className="sidebar-wallet-note">
                  {wallet.status === 'wrong-network'
                    ? 'Switch your wallet to Stellar Testnet to continue.'
                    : 'Connect a Stellar-native wallet to sign contract transactions.'}
                </p>
                <button
                  type="button"
                  className="btn btn-sm btn-block"
                  onClick={wallet.openModal}
                  disabled={wallet.status === 'connecting'}
                >
                  {wallet.status === 'connecting' ? 'Connecting…' : 'Connect wallet'}
                </button>
              </>
            )}
          </div>
        </aside>

        {mobileNavOpen && (
          <div className="sidebar-scrim" onClick={() => setMobileNavOpen(false)} aria-hidden="true" />
        )}

        <div className="workspace">
          <header className="workspace-header">
            <div className="workspace-header-left">
              <button
                type="button"
                className="mobile-menu-btn"
                aria-label={mobileNavOpen ? 'Close navigation menu' : 'Open navigation menu'}
                aria-expanded={mobileNavOpen}
                onClick={() => setMobileNavOpen((open) => !open)}
              >
                <span /><span /><span />
              </button>
              <div>
                <p className="eyebrow workspace-eyebrow">
                  <span className="eyebrow-full">OrbitGuard V2 · Stellar Testnet</span>
                  <span className="eyebrow-short">Stellar Testnet</span>
                </p>
                <h1>{SCREEN_TITLES[screen].title}</h1>
                <p className="workspace-subtitle">{SCREEN_TITLES[screen].subtitle}</p>
              </div>
            </div>
            <div className="workspace-header-right">
              <span className="rpc-pill" title={data.health ? `Ledger ${data.health.latestLedger}` : 'RPC status unavailable'}>
                <span className={`rpc-dot ${data.health ? 'rpc-dot-ok' : ''}`} aria-hidden="true" />
                <span className="rpc-pill-text">
                  {data.health
                    ? `RPC healthy · ledger ${data.health.latestLedger.toLocaleString()} · ${utcTimestamp(data.health.closeTime)}`
                    : data.loading ? 'Connecting to Soroban RPC…' : 'RPC status unavailable'}
                </span>
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void load()}
                disabled={data.loading}
              >
                {data.loading ? 'Refreshing…' : 'Refresh state'}
              </button>
            </div>
          </header>

          {(wallet.message || wallet.status === 'error' || wallet.status === 'wrong-network') && (
            <div className="workspace-alert" role="status" aria-live="polite">
              <span>
                {wallet.message ?? 'Connect a Stellar wallet on Testnet. Browser extensions can be installed from the Stellar wallet ecosystem.'}
              </span>
              {wallet.status === 'wrong-network' ? (
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => void wallet.verifyNetwork()}>
                  Check network again
                </button>
              ) : (
                <button type="button" className="btn btn-quiet btn-sm" onClick={wallet.openModal}>
                  Choose wallet
                </button>
              )}
            </div>
          )}

          <main id="main" className="workspace-main">
            {(
              ['home', 'how-it-works', 'explorer', 'docs', 'security', 'about'] as Screen[]
            ).includes(screen) ? (
              <PublicPages screen={screen} onNavigate={navigate} data={data} onRefresh={load} />
            ) : (
              <ProtocolConsole
                data={data}
                wallet={wallet}
                tx={transaction.tx}
                busy={transaction.busy}
                runTx={transaction.run}
                resetTx={transaction.reset}
                screen={screen}
                onNavigate={navigate}
                onRefresh={load}
              />
            )}
          </main>

          <footer className="workspace-footer">
            <span>
              <strong>Seller collateral only</strong> — OrbitGuard does not hold buyer payments and
              is not an escrow product. One configured administrator arbitrates disputes.
            </span>
            <span className="mono" title={CONTRACT_ID}>Contract {shortAddress(CONTRACT_ID)} · Built on Stellar</span>
          </footer>
        </div>
      </div>

      <WalletModal wallet={wallet} />
    </>
  );
}
