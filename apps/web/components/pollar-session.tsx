'use client';

import { Networks } from '@creit.tech/stellar-wallets-kit';
import type { PollarClientConfig, WalletAdapter } from '@pollar/core';
import { PollarProvider as PollarSdkProvider, usePollar } from '@pollar/react';
import '@pollar/react/styles.css';
import { stellarWalletsKitAdapters } from '@pollar/stellar-wallets-kit-adapter';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { KIT_REPLACES, walletRefusal } from '@/lib/wallet';

/** How the wallet of a Pollar session is held. */
export type PollarCustody = 'internal' | 'external' | 'smart';

/** One asset the wallet holds, as Pollar reports it. */
export interface PollarBalance {
  code: string;
  /** Decimal string, or null while Pollar has no answer for it. */
  balance: string | null;
}

export interface PollarSession {
  /** Whether Pocket was built with a Pollar key at all. */
  available: boolean;
  /** A session that can sign: logged in and confirmed by Pollar's server. */
  ready: boolean;
  address: string | null;
  custody: PollarCustody | null;
  /** google, email... or, for a wallet the user holds, the kit wallet id (freighter, xbull...). */
  provider: string | null;
  /** Read at call time: the token is refreshed behind our back. */
  getAccessToken: () => string | null;
  /** Open Pollar's login modal: social, email or a wallet. */
  openLogin: () => void;
  signOut: () => void;
  /**
   * Sign a transaction with the session's wallet and return the signed XDR,
   * ready for Pocket to broadcast through Trustless Work. Pollar signs for a
   * wallet it created; a wallet the user holds is asked to sign.
   */
  signXdr: (xdr: string) => Promise<string>;
  /** What the wallet holds, or null until it is loaded. */
  balances: PollarBalance[] | null;
  balancesLoading: boolean;
  /** Load or reload the balances. */
  refreshBalances: () => Promise<void>;
  /** Pollar's own screens: address with QR, history, fiat ramp. */
  openReceive: () => void;
  openHistory: () => void;
  openRamp: () => void;
}

const PUBLISHABLE_KEY = process.env.NEXT_PUBLIC_POLLAR_PUBLISHABLE_KEY;
const NETWORK =
  process.env.NEXT_PUBLIC_STELLAR_NETWORK === 'mainnet' ? 'mainnet' : 'testnet';

/** What the app sees when Pocket runs without a Pollar key. */
const UNAVAILABLE: PollarSession = {
  available: false,
  ready: false,
  address: null,
  custody: null,
  provider: null,
  getAccessToken: () => null,
  openLogin: () => {},
  signOut: () => {},
  balances: null,
  balancesLoading: false,
  refreshBalances: () => Promise.resolve(),
  signXdr: () => Promise.reject(new Error('Pollar no está configurado en este entorno')),
  openReceive: () => {},
  openHistory: () => {},
  openRamp: () => {},
};

const PollarSessionContext = createContext<PollarSession>(UNAVAILABLE);

/**
 * The same kit adapter under the type of the Pollar button it replaces. The
 * adapter keeps its own id for the kit; only Pollar sees the new type.
 */
function underType(adapter: WalletAdapter, type: string): WalletAdapter {
  return new Proxy(adapter, {
    get(target, key) {
      if (key === 'type') return type;
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * The wallets people bring (Varial, xBull, Lobstr, Albedo...), offered under
 * "Wallet" in Pollar's login window through Stellar Wallets Kit. Pollar has
 * the wallet sign a SEP-10 challenge, so the address is proven, and uses the
 * wallet as it is: nothing is created or activated for it. Every later
 * signature is asked of the same wallet. The kit is a global singleton, so
 * this runs in the browser only (on the server it returns no wallets).
 */
function ownWallets(): WalletAdapter[] {
  return stellarWalletsKitAdapters({
    network: NETWORK === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET,
    logLevel: 'warn',
  }).map((adapter) => {
    const replaces = KIT_REPLACES[String(adapter.type)];
    return replaces ? underType(adapter, replaces) : adapter;
  });
}

/**
 * Pollar's SDK, mounted once around the app: the one way into Pocket, by
 * email, Google or a wallet. Without a publishable key the tree renders
 * untouched and nobody can sign in.
 */
export function PollarSessionProvider({ children }: { children: React.ReactNode }) {
  // Built once: Pollar keeps one client per config object.
  const [client] = useState<PollarClientConfig | null>(() =>
    PUBLISHABLE_KEY
      ? { apiKey: PUBLISHABLE_KEY, stellarNetwork: NETWORK, walletAdapters: ownWallets() }
      : null,
  );
  if (!client) return <>{children}</>;

  return (
    <PollarSdkProvider client={client}>
      <PollarSessionBridge wallets={client.walletAdapters ?? []}>
        {children}
      </PollarSessionBridge>
    </PollarSdkProvider>
  );
}

function PollarSessionBridge({
  wallets,
  children,
}: {
  wallets: WalletAdapter[];
  children: React.ReactNode;
}) {
  const {
    wallet,
    verified,
    isAuthenticated,
    getClient,
    logout,
    openLoginModal,
    openReceiveModal,
    openTxHistoryModal,
    openRampModal,
    walletBalance,
    refreshWalletBalance,
  } = usePollar();

  // Pollar opens its login window on top of the page and closes it a second
  // after a login completes. When the session was already there, that moment
  // never comes, and the window's layer would block every click. Once the
  // session is confirmed, close a login window left open.
  const confirmed = Boolean(isAuthenticated && verified);
  useEffect(() => {
    if (!confirmed) return;
    const timer = setTimeout(() => {
      const overlay = document.querySelector<HTMLElement>('.pollar-overlay');
      // Clicking the layer itself is how the window closes; with a session in
      // place it does not cancel anything.
      if (overlay && overlay.querySelector('.pollar-logo')) overlay.click();
    }, 2500);
    return () => clearTimeout(timer);
  }, [confirmed]);

  const openLogin = useCallback(() => {
    // With a session in place the window would never close on its own.
    if (isAuthenticated) return;
    openLoginModal();
  }, [isAuthenticated, openLoginModal]);

  const getAccessToken = useCallback(() => {
    const state = getClient().getAuthState();
    return state.step === 'authenticated' ? state.session.token.accessToken : null;
  }, [getClient]);

  const signXdr = useCallback(
    async (xdr: string) => {
      // A wallet the user holds: Pollar's signTx would ask this same adapter,
      // but it drops any refusal that is not an Error (the kit's are plain
      // objects), so a cancel would read as a failure. Asked directly, the
      // wallet's own words come through.
      const own =
        wallet?.custody === 'external'
          ? wallets.find((adapter) => adapter.type === wallet.provider)
          : undefined;
      if (own?.signTransaction) {
        try {
          const { signedTxXdr } = await own.signTransaction(xdr, {
            accountToSign: wallet!.address,
          });
          return signedTxXdr;
        } catch (error) {
          throw new Error(walletRefusal(messageOf(error)));
        }
      }
      // Sponsorship is turned down on purpose. With it, Pollar answers with the
      // signed transaction wrapped in a fee bump paid by the app, and Trustless
      // Work refuses a fee bump on its send endpoint with "Bad request". The
      // wallet pays its own fee instead, which is a fraction of a cent and comes
      // out of the XLM Pollar gives every new wallet.
      const outcome = await getClient().signTx(xdr, { skipSponsorship: true });
      if (outcome.status !== 'signed') {
        throw new Error(
          outcome.message ??
            (outcome.details ? walletRefusal(outcome.details) : undefined) ??
            'Pollar no pudo firmar esta transacción',
        );
      }
      return outcome.signedXdr;
    },
    [getClient, wallet, wallets],
  );

  const value = useMemo<PollarSession>(
    () => ({
      available: true,
      // Signing is gated on `verified`: a session restored from storage is only
      // a guess until Pollar's server confirms it.
      ready: Boolean(isAuthenticated && verified && wallet?.address),
      address: wallet?.address ?? null,
      custody: (wallet?.custody as PollarCustody | undefined) ?? null,
      provider: wallet?.provider ?? null,
      getAccessToken,
      openLogin,
      signOut: logout,
      signXdr,
      balances:
        walletBalance.step === 'loaded'
          ? walletBalance.data.balances.map((asset) => ({
              code: asset.code,
              balance: asset.balance,
            }))
          : null,
      balancesLoading: walletBalance.step === 'loading',
      refreshBalances: refreshWalletBalance,
      openReceive: openReceiveModal,
      openHistory: openTxHistoryModal,
      openRamp: openRampModal,
    }),
    [
      isAuthenticated,
      verified,
      wallet?.address,
      wallet?.custody,
      wallet?.provider,
      getAccessToken,
      openLogin,
      logout,
      signXdr,
      walletBalance,
      refreshWalletBalance,
      openReceiveModal,
      openTxHistoryModal,
      openRampModal,
    ],
  );

  return (
    <PollarSessionContext.Provider value={value}>
      {children}
    </PollarSessionContext.Provider>
  );
}

/** What a wallet said when it failed: an Error, or the plain { message } the kit throws. */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return 'Tu wallet no pudo firmar esta transacción';
}

/** The Pollar session, safe to call anywhere: it reports itself unavailable. */
export function usePollarSession(): PollarSession {
  return useContext(PollarSessionContext);
}
