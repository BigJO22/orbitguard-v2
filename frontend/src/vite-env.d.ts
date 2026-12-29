/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Optional WalletConnect Cloud / Reown project ID. Leave unset to hide WalletConnect; direct mobile and extension wallets are unaffected. */
  readonly VITE_WALLETCONNECT_PROJECT_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
