import { useCallback, useEffect, useRef, useState } from 'react';
import { StrKey } from '@stellar/stellar-sdk';
import { StellarWalletsKit } from '@creit.tech/stellar-wallets-kit/sdk';
import { defaultModules } from '@creit.tech/stellar-wallets-kit/modules/utils';
import {
  WALLET_CONNECT_ID,
  WalletConnectModule,
  WalletConnectTargetChain,
} from '@creit.tech/stellar-wallets-kit/modules/wallet-connect';
import {
  KitEventType,
  Networks,
  type ISupportedWallet,
} from '@creit.tech/stellar-wallets-kit/types';
import { NETWORK_PASSPHRASE } from '../contract/config';

export type WalletStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'wrong-network'
  | 'error';

export interface WalletState {
  status: WalletStatus;
  address: string | null;
  walletName: string | null;
  walletNetwork: string | null;
  /** true = wallet reported Testnet; false = wallet reported another network; null = wallet does not expose getNetwork(). */
  networkVerified: boolean | null;
  message: string | null;
}

export type WalletConnectionKind = 'direct-mobile' | 'injected' | 'web' | 'walletconnect';

export interface WalletOption extends ISupportedWallet {
  /** How this wallet can be reached in the current environment. */
  connectionKind: WalletConnectionKind;
  /** Short, honest description of the connection path for the modal. */
  connectionDetail: string;
  /** True when this wallet can connect directly through a provider on mobile (no WalletConnect). */
  supportsDirectMobile: boolean;
  /** Kept for backwards compatibility: true for web/popup and WalletConnect options. */
  webBridge: boolean;
}

export interface WalletApi extends WalletState {
  options: WalletOption[];
  optionsLoading: boolean;
  modalOpen: boolean;
  openModal: () => void;
  closeModal: () => void;
  chooseWallet: (walletId: string) => Promise<void>;
  disconnect: () => Promise<void>;
  verifyNetwork: () => Promise<'testnet' | 'wrong-network' | 'unknown'>;
  signTransaction: (xdrString: string) => Promise<{ signedTxXdr: string }>;
}

const INITIAL: WalletState = {
  status: 'disconnected',
  address: null,
  walletName: null,
  walletNetwork: null,
  networkVerified: null,
  message: null,
};

/**
 * Stellar-native modules supported by @creit.tech/stellar-wallets-kit@2.8.0.
 * `defaultModules()` also exposes MetaMask (a SEP-43 Snap) and multi-chain/EVM
 * bridges; those are deliberately excluded here so only Stellar wallets appear.
 *
 * All of the direct/injected Stellar modules below work through the wallet's
 * own provider (extension or mobile in-app browser) with no WalletConnect
 * Project ID. WalletConnect remains an optional bridge that is only added to
 * the kit when VITE_WALLETCONNECT_PROJECT_ID is configured.
 */
const SUPPORTED_STELLAR_WALLET_IDS = new Set([
  'varial',   // Varial (successor to Freighter)
  'xbull',    // xBull (extension, web wallet, and xBull Mobile in-app bridge)
  'albedo',   // Albedo (web wallet)
  'rabet',    // Rabet
  'lobstr',   // LOBSTR
  'hana',     // Hana Wallet (extension and mobile in-app provider)
  'scopuly',  // Scopuly (extension and Scopuly Mobile in-app provider)
  'ghostsig', // GHOSTSIG (SEP-43 web passkey wallet)
  'fordefi',  // Fordefi
  'dcent',    // D'CENT (extension and mobile in-app provider)
  'klever',   // Klever Wallet (extension and mobile in-app provider)
  'onekey',   // OneKey Wallet (extension and mobile in-app provider)
  'BitgetWallet', // Bitget Wallet (extension and mobile in-app provider)
  'cactuslink', // Cactus Link (extension provider)
  WALLET_CONNECT_ID, // Optional WalletConnect v2 bridge for compatible mobile wallets
]);

/**
 * Only these modules honour `skipRequestAccess: true` without opening a popup
 * or starting an interactive connection, so only these are safe to restore or
 * poll silently. Interactive modules (including xBull's bridge and popup web
 * wallets) are never contacted until the user explicitly picks them.
 */
const SILENT_ADDRESS_IDS = new Set(['varial', 'scopuly', 'dcent', 'cactuslink']);

type WindowWithWallets = Window & {
  stellar?: { provider?: string; platform?: string; version?: string };
  xBullSDK?: unknown;
  webkit?: { messageHandlers?: { cordova_iab?: unknown } };
  scopuly?: { isScopuly?: boolean; platform?: string };
  hanaWallet?: { stellar?: unknown };
  kleverWallet?: { stellar?: unknown };
  $onekey?: { stellar?: unknown };
  bitkeep?: { stellar?: unknown };
  dcentStellarProvider?: unknown;
};

function walletWindow(): WindowWithWallets | null {
  return typeof window === 'undefined' ? null : (window as WindowWithWallets);
}

function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  // iPadOS 13+ Safari reports a desktop "Macintosh" user agent.
  const isIPadOs = /Macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || isIPadOs;
}

function hasXbullMobileBridge(win: WindowWithWallets | null): boolean {
  if (!win) return false;
  // This is the exact signal @creit.tech/xbull-wallet-connect@0.4.0 uses to
  // pick xBull's native in-app bridge instead of opening the web wallet.
  return Boolean(win.webkit?.messageHandlers?.cordova_iab) || (isMobileDevice() && Boolean(win.xBullSDK));
}

function hasScopulyMobileProvider(win: WindowWithWallets | null): boolean {
  return Boolean(win?.scopuly?.isScopuly === true && win.scopuly.platform === 'mobile');
}

function hasDcentMobileProvider(win: WindowWithWallets | null): boolean {
  return Boolean(win?.stellar?.provider === 'dcent' && win.stellar?.platform === 'mobile');
}

function describeWallet(wallet: ISupportedWallet): Pick<
  WalletOption,
  'connectionKind' | 'connectionDetail' | 'supportsDirectMobile' | 'webBridge'
> {
  const win = walletWindow();
  const mobile = isMobileDevice();

  switch (wallet.id) {
    case WALLET_CONNECT_ID:
      return {
        connectionKind: 'walletconnect',
        connectionDetail: 'Optional WalletConnect v2 bridge · compatible mobile wallets · Testnet only',
        supportsDirectMobile: false,
        webBridge: true,
      };
    case 'albedo':
      return {
        connectionKind: 'web',
        connectionDetail: 'Web wallet · browser popup · no WalletConnect',
        supportsDirectMobile: false,
        webBridge: true,
      };
    case 'ghostsig':
      return {
        connectionKind: 'web',
        connectionDetail: 'Web passkey wallet · browser popup · no WalletConnect',
        supportsDirectMobile: false,
        webBridge: true,
      };
    case 'xbull': {
      const directMobile = hasXbullMobileBridge(win);
      if (directMobile) {
        return {
          connectionKind: 'direct-mobile',
          connectionDetail: 'Direct in-app connection · xBull Mobile · no WalletConnect',
          supportsDirectMobile: true,
          webBridge: false,
        };
      }
      if (win?.xBullSDK) {
        return {
          connectionKind: 'injected',
          connectionDetail: 'xBull extension provider · no WalletConnect',
          supportsDirectMobile: true,
          webBridge: false,
        };
      }
      return {
        connectionKind: 'web',
        connectionDetail: 'xBull web wallet · browser popup · no WalletConnect',
        supportsDirectMobile: true,
        webBridge: true,
      };
    }
    case 'scopuly': {
      const direct =
        wallet.isAvailable && (wallet.isPlatformWrapper || hasScopulyMobileProvider(win));
      return {
        connectionKind: direct ? 'direct-mobile' : 'injected',
        connectionDetail: direct
          ? 'Direct in-app provider · Scopuly Mobile · no WalletConnect'
          : 'Scopuly extension provider · no WalletConnect',
        supportsDirectMobile: true,
        webBridge: false,
      };
    }
    case 'dcent': {
      const direct =
        wallet.isAvailable &&
        (wallet.isPlatformWrapper ||
          hasDcentMobileProvider(win) ||
          (mobile && Boolean(win?.dcentStellarProvider)));
      return {
        connectionKind: direct ? 'direct-mobile' : 'injected',
        connectionDetail: direct
          ? "Direct in-app provider · D'CENT Mobile · no WalletConnect"
          : "D'CENT extension provider · no WalletConnect",
        supportsDirectMobile: true,
        webBridge: false,
      };
    }
    case 'hana':
    case 'klever':
    case 'onekey':
    case 'BitgetWallet': {
      const names: Record<string, string> = {
        hana: 'Hana Wallet',
        klever: 'Klever Wallet',
        onekey: 'OneKey Wallet',
        BitgetWallet: 'Bitget Wallet',
      };
      // These modules expose the wallet's injected provider but do not publish
      // an isPlatformWrapper() hook. Only treat them as direct mobile when the
      // real provider is present on a mobile device; never invent one.
      const direct = wallet.isAvailable && (wallet.isPlatformWrapper || mobile);
      return {
        connectionKind: direct ? 'direct-mobile' : 'injected',
        connectionDetail: direct
          ? `Direct mobile provider detected · ${names[wallet.id]} · no WalletConnect`
          : 'Browser extension provider · no WalletConnect',
        supportsDirectMobile: true,
        webBridge: false,
      };
    }
    default:
      return {
        connectionKind: 'injected',
        connectionDetail: 'Browser extension provider · no WalletConnect',
        supportsDirectMobile: false,
        webBridge: false,
      };
  }
}

const WALLETCONNECT_PROJECT_ID = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim();
// Reown / WalletConnect project IDs are 32-character hex identifiers.
const WALLETCONNECT_PROJECT_ID_PATTERN = /^[0-9a-f]{32}$/i;

function createWalletConnectModule(): WalletConnectModule | null {
  if (
    typeof window === 'undefined' ||
    !WALLETCONNECT_PROJECT_ID ||
    !WALLETCONNECT_PROJECT_ID_PATTERN.test(WALLETCONNECT_PROJECT_ID)
  ) {
    return null;
  }

  try {
    const appUrl = new URL(import.meta.env.BASE_URL, window.location.origin).toString();

    return new WalletConnectModule({
      projectId: WALLETCONNECT_PROJECT_ID,
      metadata: {
        name: 'OrbitGuard V2',
        description: 'Seller-bonded delivery accountability on Stellar Testnet.',
        url: appUrl,
        icons: [new URL('favicon.svg', appUrl).toString()],
      },
      // WalletConnect is restricted to the only network OrbitGuard V2 supports.
      allowedChains: [WalletConnectTargetChain.TESTNET],
    });
  } catch {
    // Missing or invalid WalletConnect configuration must not block the rest of
    // the wallet stack; direct wallets and browser extensions remain available.
    return null;
  }
}

const WALLET_CONNECT_MODULE = createWalletConnectModule();

const STELLAR_MODULES = [
  ...defaultModules({
    filterBy: (module) => SUPPORTED_STELLAR_WALLET_IDS.has(module.productId),
  }),
  ...(WALLET_CONNECT_MODULE ? [WALLET_CONNECT_MODULE] : []),
];

let initialized = false;

function initKit() {
  if (initialized) return;
  StellarWalletsKit.init({
    modules: STELLAR_MODULES,
    network: Networks.TESTNET,
    authModal: { hideUnsupportedWallets: true, showInstallLabel: true },
  });
  initialized = true;
}

function messageFromError(error: unknown, walletName?: string | null): string {
  const record =
    error && typeof error === 'object'
      ? (error as { message?: unknown; error?: { message?: unknown } })
      : null;
  const raw =
    typeof record?.message === 'string'
      ? record.message
      : typeof record?.error?.message === 'string'
        ? record.error.message
        : typeof error === 'string'
          ? error
          : '';
  const who = walletName ? ` in ${walletName}` : '';
  if (/reject|denied|declin|cancel|disapprov|user closed/i.test(raw)) {
    return `Connection request was rejected or cancelled${who}. No wallet was connected.`;
  }
  if (/session.*(expired|not found|disconnected|missing)|no matching key|no walletconnect session/i.test(raw)) {
    return 'Your WalletConnect session expired or is no longer available. Please try connecting again.';
  }
  if (/unsupported|not supported|unrecognized namespace|missing.*namespace/i.test(raw)) {
    return `${walletName ?? 'This wallet'} did not accept a Stellar Testnet connection. Try another compatible wallet or a browser extension.`;
  }
  if (/not installed|not connected|is not available/i.test(raw)) {
    return `${walletName ?? 'This wallet'} is not installed or available in this browser.`;
  }
  if (/network/i.test(raw)) {
    return `Wallet network error${who}: ${raw}. Switch to Stellar Testnet and try again.`;
  }
  return raw
    ? `Could not connect${who}: ${raw}`
    : `Could not connect${who}. Check that the wallet is unlocked and ready to approve the request.`;
}

function selectedModuleName(): string | null {
  try {
    return StellarWalletsKit.selectedModule?.productName ?? null;
  } catch {
    return null;
  }
}

export function useWallet(): WalletApi {
  const [state, setState] = useState<WalletState>(INITIAL);
  const [options, setOptions] = useState<WalletOption[]>([]);
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const optionsRef = useRef<WalletOption[]>([]);
  const walletConnectRetriesRef = useRef(0);
  // Kit signals fire immediately on subscription with any address left in
  // localStorage from a previous session; never restore a connection silently.
  const hasConnectedRef = useRef(false);

  const refreshOptions = useCallback(async (silent = false) => {
    initKit();
    if (!silent) setOptionsLoading(true);
    try {
      const wallets = await StellarWalletsKit.refreshSupportedWallets();
      const mapped: WalletOption[] = wallets.map((w) => ({
        ...w,
        ...describeWallet(w),
      }));
      optionsRef.current = mapped;
      setOptions(mapped);
      return mapped;
    } finally {
      if (!silent) setOptionsLoading(false);
    }
  }, []);

  useEffect(() => {
    initKit();
    void refreshOptions();

    let active = true;

    // Restore an already-authorised wallet without requesting new permission.
    const restoreWallet = async () => {
      try {
        const module = StellarWalletsKit.selectedModule;

        if (!SUPPORTED_STELLAR_WALLET_IDS.has(module.productId)) return;

        // Only modules that truly honour skipRequestAccess are safe to restore
        // silently. WalletConnect would start a new pairing, xBull/Albedo would
        // open a popup or in-app approval, and other injected wallets may prompt.
        if (!SILENT_ADDRESS_IDS.has(module.productId)) return;

        const { address } = await module.getAddress({
          skipRequestAccess: true,
        });

        if (!active || !address || !StrKey.isValidEd25519PublicKey(address)) {
          return;
        }

        hasConnectedRef.current = true;

        setState({
          status: 'connected',
          address,
          walletName: module.productName,
          walletNetwork: null,
          networkVerified: null,
          message: null,
        });

        await verifyNetwork();
      } catch {
        // Permission unavailable or wallet disconnected: remain disconnected.
      }
    };

    const offState = StellarWalletsKit.on(
      KitEventType.STATE_UPDATED,
      ({ payload }) => {
        if (!hasConnectedRef.current) return;

        setState((prev) => {
          if (!payload.address) return INITIAL;
          if (prev.address === payload.address) return prev;

          return {
            ...prev,
            status: 'connected',
            address: payload.address,
            walletNetwork: null,
            networkVerified: null,
            message: null,
          };
        });
      },
    );

    const offSelected = StellarWalletsKit.on(
      KitEventType.WALLET_SELECTED,
      () => {
        if (!hasConnectedRef.current) return;

        setState((prev) => ({
          ...prev,
          walletName: selectedModuleName() ?? prev.walletName,
        }));
      },
    );

    const offDisconnect = StellarWalletsKit.on(
      KitEventType.DISCONNECT,
      () => {
        hasConnectedRef.current = false;
        setState(INITIAL);
      },
    );

    void restoreWallet();

    return () => {
      active = false;
      offState();
      offSelected();
      offDisconnect();
    };
  }, [refreshOptions]);

  /** Reads the wallet's reported network. Unsupported modules return 'unknown' without disconnecting. */
  const verifyNetwork = useCallback(async (): Promise<'testnet' | 'wrong-network' | 'unknown'> => {
    try {
      const { network, networkPassphrase } = await StellarWalletsKit.getNetwork();
      const label = network || (networkPassphrase === NETWORK_PASSPHRASE ? 'Testnet' : networkPassphrase);

      // A wallet may report a network label without exposing its passphrase.
      // Missing information is not proof of a wrong network: preserve the
      // connection but mark the network as unverified.
      if (!networkPassphrase) {
        setState((prev) => ({
          ...prev,
          status: prev.address ? 'connected' : prev.status,
          walletNetwork: label || 'Network not reported by wallet',
          networkVerified: null,
          message: null,
        }));
        return 'unknown';
      }

      if (networkPassphrase === NETWORK_PASSPHRASE) {
        setState((prev) => ({
          ...prev,
          walletNetwork: label || 'Testnet',
          networkVerified: true,
          status: prev.status === 'wrong-network' ? 'connected' : prev.status,
          message: prev.status === 'wrong-network' ? null : prev.message,
        }));
        return 'testnet';
      }
      setState((prev) => ({
        ...prev,
        status: prev.address ? 'wrong-network' : prev.status,
        walletNetwork: label || 'Unsupported network',
        networkVerified: false,
        message: 'Your wallet is on a different network. Switch it to Stellar Testnet to continue.',
      }));
      return 'wrong-network';
    } catch {
      // Several Stellar modules (Albedo, xBull, Rabet, ...) do not implement getNetwork().
      // Do not drop the connection; Testnet is enforced on every signed transaction XDR.
      setState((prev) => ({
        ...prev,
        walletNetwork: prev.walletNetwork ?? 'Testnet (enforced on signing)',
        networkVerified: prev.networkVerified ?? null,
      }));
      return 'unknown';
    }
  }, []);

  // Re-check both account and network while connected (including wrong-network so
  // switching the wallet back to Testnet recovers without reconnecting).
  useEffect(() => {
    if ((state.status !== 'connected' && state.status !== 'wrong-network') || !state.address) return;
    let active = true;
    const check = async () => {
      try {
        const module = StellarWalletsKit.selectedModule;
        // Never poll modules that open popups or in-app approvals. In particular
        // WalletConnect would start a fresh pairing and xBull would re-open its
        // connect prompt. Their network check below is safe and non-interactive.
        if (SILENT_ADDRESS_IDS.has(module.productId)) {
          const { address } = await module.getAddress({ skipRequestAccess: true });
          if (!active || !address) return;
          setState((prev) => {
            if (prev.address !== address) {
              return {
                ...prev,
                address,
                walletName: selectedModuleName() ?? prev.walletName,
                walletNetwork: null,
                networkVerified: null,
                message: null,
              };
            }
            return prev;
          });
        }
      } catch {
        // Some modules do not support silent address polling; keep the connected state.
      }
      await verifyNetwork();
    };
    // Check immediately on connect/account change, then poll to catch extension switches.
    void check();
    const timer = window.setInterval(() => {
      void check();
    }, 6000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [state.address, state.status, verifyNetwork]);

  const openModal = useCallback(() => {
    walletConnectRetriesRef.current = 0;
    setModalOpen(true);
    void refreshOptions();
  }, [refreshOptions]);

  const closeModal = useCallback(() => setModalOpen(false), []);

  // WalletConnect's SignClient initializes asynchronously after page load, so
  // its availability can initially be false even with valid configuration.
  // Keep re-checking briefly while the selector is open instead of asking the
  // user to close and reopen it.
  useEffect(() => {
    if (!modalOpen || !WALLET_CONNECT_MODULE) return;
    const walletConnectOption = options.find((option) => option.id === WALLET_CONNECT_ID);
    if (walletConnectOption?.isAvailable) {
      walletConnectRetriesRef.current = 0;
      return;
    }
    if (walletConnectRetriesRef.current >= 10) return;
    const timer = window.setTimeout(() => {
      walletConnectRetriesRef.current += 1;
      void refreshOptions(true);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [modalOpen, options, refreshOptions]);

  const chooseWallet = useCallback(
    async (walletId: string) => {
      initKit();
      const list = optionsRef.current.length > 0 ? optionsRef.current : await refreshOptions();
      const option = list.find((w) => w.id === walletId);
      if (!option) {
        setState({ ...INITIAL, status: 'error', message: 'This Stellar wallet is not in the supported list.' });
        return;
      }
      if (!option.isAvailable) {
        setState({
          ...INITIAL,
          status: 'error',
          message:
            option.id === WALLET_CONNECT_ID
              ? 'WalletConnect is still starting up or could not initialize. Check your connection and try again.'
              : option.supportsDirectMobile
                ? `${option.name} is not detected in this browser. Install it from ${option.url}, or open OrbitGuard inside the wallet's in-app browser where its provider is injected. No WalletConnect Project ID is required for direct connections.`
                : `${option.name} is not installed or available in this browser. Install it from ${option.url} and reload, or choose a web wallet.`,
        });
        return;
      }

      hasConnectedRef.current = true;
      setState({ ...INITIAL, status: 'connecting', walletName: option.name });
      try {
        StellarWalletsKit.setWallet(option.id);
        // Official kit flow: fetchAddress() calls the selected module's getAddress()
        // and stores the public key in kit memory.
        const { address } = await StellarWalletsKit.fetchAddress();
        const { address: confirmed } = await StellarWalletsKit.getAddress();
        const publicKey = confirmed || address;
        if (!publicKey || !StrKey.isValidEd25519PublicKey(publicKey)) {
          throw new Error('The wallet did not return a valid Stellar public address.');
        }
        setModalOpen(false);
        setState((prev) => ({
          ...prev,
          status: 'connected',
          address: publicKey,
          walletName: option.name,
          walletNetwork: null,
          networkVerified: null,
          message: null,
        }));
        await verifyNetwork();
      } catch (error) {
        hasConnectedRef.current = false;
        setState({
          ...INITIAL,
          status: 'error',
          message: messageFromError(error, option.name),
        });
      }
    },
    [refreshOptions, verifyNetwork],
  );

  const disconnect = useCallback(async () => {
    hasConnectedRef.current = false;
    try {
      await StellarWalletsKit.disconnect();
    } finally {
      setModalOpen(false);
      setState(INITIAL);
    }
  }, []);

  const signTransaction = useCallback(
    async (xdrString: string) => {
      initKit();
      const { address, status } = state;
      if (status !== 'connected' || !address) {
        throw new Error('Connect a Stellar wallet on Testnet before signing.');
      }
      const net = await verifyNetwork();
      if (net === 'wrong-network') {
        setState((prev) => ({
          ...prev,
          status: 'wrong-network',
          message: 'Your wallet is on a different network. Switch it to Stellar Testnet to continue.',
        }));
        throw new Error('Your wallet is not on Stellar Testnet.');
      }
      const result = await StellarWalletsKit.signTransaction(xdrString, {
        networkPassphrase: NETWORK_PASSPHRASE,
        address,
      });
      if (!result.signedTxXdr) {
        throw new Error('Your wallet did not return a signed transaction.');
      }
      return result;
    },
    [state, verifyNetwork],
  );

  return { ...state, options, optionsLoading, modalOpen, openModal, closeModal, chooseWallet, disconnect, verifyNetwork, signTransaction };
}

