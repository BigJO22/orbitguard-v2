import { useCallback, useEffect, useRef, useState } from 'react';
import { StrKey } from '@stellar/stellar-sdk';
import { StellarWalletsKit } from '@creit.tech/stellar-wallets-kit/sdk';
import { defaultModules } from '@creit.tech/stellar-wallets-kit/modules/utils';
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

export interface WalletOption extends ISupportedWallet {
  /** True for wallets that work through a web/QR bridge without a browser extension. */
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
 */
const SUPPORTED_STELLAR_WALLET_IDS = new Set([
  'varial',   // Varial (successor to Freighter)
  'xbull',    // xBull (web/QR bridge)
  'albedo',   // Albedo (web wallet)
  'rabet',    // Rabet
  'lobstr',   // LOBSTR
  'hana',     // Hana Wallet
  'scopuly',  // Scopuly
  'ghostsig', // GHOSTSIG (SEP-43)
  'fordefi',  // Fordefi
]);

const WEB_BRIDGE_IDS = new Set(['xbull', 'albedo', 'ghostsig']);

const STELLAR_MODULES = defaultModules({
  filterBy: (module) => SUPPORTED_STELLAR_WALLET_IDS.has(module.productId),
});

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
  const raw =
    error && typeof error === 'object' && 'message' in error
      ? String((error as { message: unknown }).message)
      : typeof error === 'string'
        ? error
        : '';
  const who = walletName ? ` in ${walletName}` : '';
  if (/reject|denied|declin|cancel|user closed/i.test(raw)) {
    return `Connection request was rejected or cancelled${who}. No wallet was connected.`;
  }
  if (/not installed|not connected|is not available/i.test(raw)) {
    return `${walletName ?? 'This wallet'} is not installed or available in this browser.`;
  }
  if (/network/i.test(raw)) {
    return `Wallet network error${who}: ${raw}. Switch to Stellar Testnet and try again.`;
  }
  return raw
    ? `Could not connect${who}: ${raw}`
    : `Could not connect${who}. Check that the wallet extension is installed and unlocked.`;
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
  // Kit signals fire immediately on subscription with any address left in
  // localStorage from a previous session; never restore a connection silently.
  const hasConnectedRef = useRef(false);

  const refreshOptions = useCallback(async () => {
    initKit();
    setOptionsLoading(true);
    try {
      const wallets = await StellarWalletsKit.refreshSupportedWallets();
      const mapped: WalletOption[] = wallets.map((w) => ({
        ...w,
        webBridge: WEB_BRIDGE_IDS.has(w.id),
      }));
      optionsRef.current = mapped;
      setOptions(mapped);
      return mapped;
    } finally {
      setOptionsLoading(false);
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
    setModalOpen(true);
    void refreshOptions();
  }, [refreshOptions]);

  const closeModal = useCallback(() => setModalOpen(false), []);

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
          message: `${option.name} is not installed or available in this browser. Install it from ${option.url} and reload, or choose a web/QR wallet.`,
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
        if (!/^G[A-Z2-7]{55}$/.test(publicKey)) {
          throw new Error('The wallet did not return a valid Stellar public key.');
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

