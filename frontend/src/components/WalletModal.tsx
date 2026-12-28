import { useEffect } from 'react';
import type { WalletApi } from '../wallet/useWallet';

interface Props {
  wallet: WalletApi;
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

  const available = wallet.options.filter((o) => o.isAvailable);
  const unavailable = wallet.options.filter((o) => !o.isAvailable);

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
              Stellar Testnet only. Only Stellar-native wallets supported by the installed kit are
              listed — no MetaMask or EVM wallets.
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
            {available.length === 0 && (
              <div className="empty">
                No Stellar browser extensions detected. xBull and Albedo connect through their
                web/QR bridges below.
              </div>
            )}
            {available.map((option) => (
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
                  <small>
                    {option.webBridge ? 'Web / QR bridge · no extension needed' : 'Browser extension detected'}
                  </small>
                </span>
                <span className={`wallet-badge ${option.webBridge ? 'wallet-badge-web' : 'wallet-badge-ready'}`}>
                  {option.webBridge ? 'Web' : 'Ready'}
                </span>
              </button>
            ))}

            {unavailable.length > 0 && (
              <>
                <p className="wallet-section-label">Not installed in this browser</p>
                {unavailable.map((option) => (
                  <div className="wallet-option wallet-option-off" key={option.id}>
                    <span className="wallet-icon wallet-icon-off">
                      <img src={option.icon} alt="" aria-hidden="true" />
                    </span>
                    <span className="wallet-option-text">
                      <strong>{option.name}</strong>
                      <small>Extension not detected — install to connect with it</small>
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
            Your wallet will request approval before exposing a public key or signing a transaction.
            Connection errors and rejections are reported clearly; nothing is submitted without your
            approval.
          </span>
        </div>
      </div>
    </div>
  );
}
