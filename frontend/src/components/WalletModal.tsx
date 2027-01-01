import { useEffect } from 'react';
import { WALLET_CONNECT_ID } from '@creit.tech/stellar-wallets-kit/modules/wallet-connect';
import type { WalletApi, WalletOption } from '../wallet/useWallet';

interface Props {
  wallet: WalletApi;
}

const DIRECT_MOBILE_UNAVAILABLE_HINTS: Record<string, string> = {
  scopuly: "Not detected — install the Scopuly extension or open this page inside Scopuly Mobile's in-app browser",
  dcent: "Not detected — install the D'CENT extension or open this page inside D'CENT's in-app browser",
  hana: "Not detected — install the Hana extension; direct mobile requires Hana's injected provider",
  klever: "Not detected — install the Klever extension; direct mobile requires Klever's injected provider",
  onekey: "Not detected — install the OneKey extension; direct mobile requires OneKey's injected provider",
  BitgetWallet: 'Not detected — install the Bitget Wallet extension, or use its in-app browser where the Stellar provider is injected',
};

function unavailableHint(option: WalletOption): string {
  if (DIRECT_MOBILE_UNAVAILABLE_HINTS[option.id]) {
    return DIRECT_MOBILE_UNAVAILABLE_HINTS[option.id];
  }
  if (option.id === 'varial') {
    return 'Extension not detected — install the Varial browser extension, or use WalletConnect with a compatible mobile wallet';
  }
  if (option.id === 'lobstr') {
    return 'Extension not detected — install the LOBSTR signer extension, or use WalletConnect with a compatible mobile wallet';
  }
  return 'Not detected — install the browser extension to connect';
}

function optionBadge(option: WalletOption): { label: string; className: string } {
  switch (option.connectionKind) {
    case 'direct-mobile':
      return { label: 'Direct mobile', className: 'wallet-badge-direct' };
    case 'web':
      return { label: 'Web', className: 'wallet-badge-web' };
    case 'walletconnect':
      return { label: 'WalletConnect', className: 'wallet-badge-wc' };
    default:
      return { label: 'Ready', className: 'wallet-badge-ready' };
  }
}

export default function WalletModal({ wallet }: Props) {
  useEffect(() => {
    if (!wallet.modalOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') wallet.closeModal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wallet]);

  if (!wallet.modalOpen) return null;

  const walletConnectOption = wallet.options.find((option) => option.id === WALLET_CONNECT_ID);

  const directMobileOptions = wallet.options.filter(
    (option) => option.isAvailable && option.connectionKind === 'direct-mobile',
  );
  const featuredDirect =
    directMobileOptions.find((option) => option.isPlatformWrapper) ?? directMobileOptions[0];

  const available = wallet.options.filter(
    (option) =>
      option.isAvailable &&
      option.id !== featuredDirect?.id &&
      option.id !== WALLET_CONNECT_ID,
  );
  const unavailable = wallet.options.filter(
    (option) => !option.isAvailable && option.id !== WALLET_CONNECT_ID,
  );
  const showWalletConnectRow = Boolean(walletConnectOption);

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) wallet.closeModal();
      }}
    >
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wallet-modal-title"
      >
        <div className="modal-head">
          <div>
            <p className="eyebrow">Stellar Wallets Kit</p>
            <h2 id="wallet-modal-title">Connect a Stellar wallet</h2>
            <p className="modal-subtitle">
              Stellar Testnet only. Direct mobile and browser-wallet connections work without
              WalletConnect; WalletConnect is optional and limited to Testnet.
            </p>
          </div>
          <button
            type="button"
            className="modal-close"
            aria-label="Close wallet selector"
            onClick={wallet.closeModal}
          >
            ×
          </button>
        </div>

        {wallet.status === 'error' && wallet.message && (
          <div className="error-box" role="alert">
            {wallet.message}
          </div>
        )}

        {wallet.optionsLoading && wallet.options.length === 0 ? (
          <p className="modal-loading">Checking installed wallets…</p>
        ) : (
          <div className="wallet-list">
            {featuredDirect && (
              <div className="wallet-mobile-callout wallet-mobile-callout-direct">
                <span className="wallet-bridge-tag wallet-bridge-tag-direct">
                  Direct mobile · no WalletConnect
                </span>
                <button
                  type="button"
                  className="wallet-mobile-continue"
                  disabled={wallet.status === 'connecting'}
                  onClick={() => void wallet.chooseWallet(featuredDirect.id)}
                >
                  {wallet.status === 'connecting'
                    ? `Connecting to ${featuredDirect.name}…`
                    : `Continue with ${featuredDirect.name}`}
                </button>
                <small>
                  Direct connection on Stellar Testnet. Approve the request in{' '}
                  {featuredDirect.name}; signed transactions use the same Testnet flow as every
                  other wallet.
                </small>
              </div>
            )}

            {available.length === 0 && !featuredDirect && !walletConnectOption && (
              <div className="empty">
                No Stellar wallets detected in this browser. Open OrbitGuard inside a
                supported wallet app browser for direct mobile signing, or install a Stellar
                browser extension.
              </div>
            )}

            {available.map((option) => {
              const badge = optionBadge(option);
              return (
                <button
                  key={option.id}
                  type="button"
                  className="wallet-option"
                  disabled={wallet.status === 'connecting'}
                  onClick={() => void wallet.chooseWallet(option.id)}
                >
                  <span className="wallet-icon">
                    <img src={option.icon} alt="" aria-hidden="true" />
                  </span>
                  <span className="wallet-option-text">
                    <strong>{option.name}</strong>
                    <small>{option.connectionDetail}</small>
                  </span>
                  <span className={`wallet-badge ${badge.className}`}>{badge.label}</span>
                </button>
              );
            })}

            {showWalletConnectRow && walletConnectOption && (
              <>
                <p className="wallet-section-label">Optional WalletConnect bridge</p>
                {walletConnectOption.isAvailable ? (
                  <button
                    type="button"
                    className="wallet-option wallet-option-wc"
                    disabled={wallet.status === 'connecting'}
                    onClick={() => void wallet.chooseWallet(walletConnectOption.id)}
                  >
                    <span className="wallet-icon">
                      <img src={walletConnectOption.icon} alt="" aria-hidden="true" />
                    </span>
                    <span className="wallet-option-text">
                      <strong>{walletConnectOption.name}</strong>
                      <small>{walletConnectOption.connectionDetail}</small>
                    </span>
                    <span className="wallet-badge wallet-badge-wc">WalletConnect</span>
                  </button>
                ) : (
                  <div
                    className="wallet-option wallet-option-off wallet-option-wc"
                    aria-disabled="true"
                  >
                    <span className="wallet-icon wallet-icon-off">
                      <img src={walletConnectOption.icon} alt="" aria-hidden="true" />
                    </span>
                    <span className="wallet-option-text">
                      <strong>{walletConnectOption.name}</strong>
                      <small>
                        {wallet.optionsLoading
                          ? 'Optional WalletConnect bridge · checking…'
                          : 'Optional WalletConnect bridge · initializing or unavailable — checking automatically'}
                      </small>
                    </span>
                    <span className="wallet-badge wallet-badge-wc">WalletConnect</span>
                  </div>
                )}
              </>
            )}

            {unavailable.length > 0 && (
              <>
                <p className="wallet-section-label">Not detected in this browser</p>
                {unavailable.map((option) => (
                  <div className="wallet-option wallet-option-off" key={option.id}>
                    <span className="wallet-icon wallet-icon-off">
                      <img src={option.icon} alt="" aria-hidden="true" />
                    </span>
                    <span className="wallet-option-text">
                      <strong>{option.name}</strong>
                      <small>{unavailableHint(option)}</small>
                    </span>
                    <a
                      className="wallet-install"
                      href={option.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Install ↗
                    </a>
                  </div>
                ))}
              </>
            )}
          </div>
        )}

        <div className="modal-foot">
          <span>
            Every wallet requests approval before exposing a public key or signing a transaction.
            Connection errors and rejections are reported clearly; nothing is submitted without
            your approval.
          </span>
        </div>
      </div>
    </div>
  );
}
