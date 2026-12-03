'use client';

import {
  LEGAL_VERSION,
  type LoginResponse,
  type SignUpRole,
  type User,
} from '@pocket/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { usePollarSession } from '@/components/pollar-session';
import { ApiError, api, getToken, setToken, subscribeToken } from '@/lib/api';
import { forgetWallet } from '@/lib/wallet';

/** `unreachable`: there is a session but the API cannot be asked about it. */
type Status = 'loading' | 'signed-out' | 'signed-in' | 'unreachable';

/**
 * The first sign-in of a new wallet, waiting for the user to pick a role. It
 * only needs the Pollar session, which is already open.
 */
interface PendingSignUp {
  stellarAddress: string;
}

interface AuthContextValue {
  status: Status;
  user: User | null;
  pendingSignUp: PendingSignUp | null;
  /** Open Pollar's login: email, Google or a wallet the user holds. */
  signInWithPollar: () => void;
  /** Whether Pollar sign-in is available in this deployment. */
  pollarAvailable: boolean;
  /** Pollar is still ending the previous session: a new login would be wiped by it. */
  pollarClosing: boolean;
  /** What went wrong while turning a Pollar session into a Pocket one. */
  pollarError: unknown;
  /** Finish a first sign-in by choosing startup or specialist. */
  chooseRole: (role: SignUpRole) => Promise<void>;
  cancelSignUp: () => void;
  signOut: () => void;
  /** Reload the user, for example after they completed their account details. */
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const ME = ['auth', 'me'] as const;

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const pollar = usePollarSession();
  const [pendingSignUp, setPendingSignUp] = useState<PendingSignUp | null>(null);
  // A failure while picking up a Pollar session has no click to report to, so it
  // is kept here for the connect screen to show.
  const [pollarError, setPollarError] = useState<unknown>(null);
  // Pollar ends a session with a round trip to its server, about a second.
  // A login started meanwhile would be wiped when the old one finishes ending,
  // so the address being closed is kept until Pollar lets go of it.
  const [closing, setClosing] = useState<string | null>(null);
  const pollarClosing = closing !== null && pollar.ready && pollar.address === closing;
  // If Pollar never answers, the way in must not stay locked.
  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => setClosing(null), 10_000);
    return () => clearTimeout(timer);
  }, [closing]);
  // The token lives in localStorage: undefined while rendering on the server.
  const token = useSyncExternalStore(subscribeToken, getToken, () => undefined);

  const me = useQuery({
    queryKey: ME,
    queryFn: () => api<User>('/users/me'),
    enabled: Boolean(token),
    retry: false,
    staleTime: 60_000,
  });

  // Coming back to the tab picks up what changed elsewhere, such as the account
  // details completed in another tab.
  useEffect(() => {
    if (!token) return;
    const onFocus = () => void queryClient.invalidateQueries({ queryKey: ME });
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [token, queryClient]);

  // An expired or revoked token signs the user out.
  useEffect(() => {
    if (me.error instanceof ApiError && me.error.status === 401) setToken(null);
  }, [me.error]);

  // Another account signed in (here or in another tab) or the session ended:
  // nothing loaded for the previous one may show. A sign-in in this tab has
  // just loaded its own user, which stays.
  const previousToken = useRef(token);
  const keepUser = useRef(false);
  useEffect(() => {
    const previous = previousToken.current;
    previousToken.current = token;
    if (previous === undefined || previous === token) return;
    if (keepUser.current) {
      keepUser.current = false;
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== ME[0] });
    } else {
      queryClient.clear();
    }
  }, [token, queryClient]);

  const status: Status =
    token === undefined || (token && me.isPending)
      ? 'loading'
      : token && me.data
        ? 'signed-in'
        : token && me.error && !(me.error instanceof ApiError && me.error.status === 401)
          ? 'unreachable'
          : 'signed-out';

  const finishLogin = useCallback(
    (response: LoginResponse) => {
      queryClient.clear();
      queryClient.setQueryData(ME, response.user);
      setPendingSignUp(null);
      keepUser.current = true;
      setToken(response.accessToken);
    },
    [queryClient],
  );

  /**
   * Turn the open Pollar session into a Pocket one. Pollar already proved who
   * the user is, so this only trades its token for Pocket's.
   */
  const loginWithPollar = useCallback(
    async (role?: SignUpRole) => {
      const accessToken = pollar.getAccessToken();
      if (!accessToken || !pollar.address) return;
      try {
        finishLogin(
          await api<LoginResponse>('/auth/pollar', {
            method: 'POST',
            // A role means a new account, created only from the step where
            // the user ticked the Terms and Privacy Policy.
            body: { accessToken, ...(role ? { role, acceptTerms: LEGAL_VERSION } : {}) },
          }),
        );
      } catch (error) {
        // An account Pocket has never seen: ask for the role and come back.
        if (error instanceof ApiError && error.code === 'ROLE_REQUIRED') {
          setPendingSignUp({ stellarAddress: pollar.address });
          return;
        }
        throw error;
      }
    },
    [pollar, finishLogin],
  );

  // Pollar signs the user in through its own modal, so the session appears
  // without Pocket asking. Pick it up once, as soon as Pollar confirms it.
  const claimed = useRef(false);
  useEffect(() => {
    if (!pollar.ready || token || pendingSignUp) return;
    if (claimed.current) return;
    claimed.current = true;
    void loginWithPollar().catch((error: unknown) => {
      claimed.current = false;
      setPollarError(error);
    });
  }, [pollar.ready, token, pendingSignUp, loginWithPollar]);

  // Only once Pollar's session is really gone may a new one be picked up.
  // Pollar clears it after a round trip to its server; until then its old
  // session is still there and would sign the user straight back in.
  useEffect(() => {
    if (!pollar.ready) claimed.current = false;
  }, [pollar.ready]);

  /**
   * Pollar's login window closes itself only when a login completes. Opened
   * over a Pollar session that already exists, it would never close and its
   * layer would swallow every click on the page. So with a session in place,
   * use it instead of asking to log in again.
   */
  const signInWithPollar = useCallback(() => {
    if (pollarClosing) return;
    if (!pollar.ready) {
      setClosing(null);
      pollar.openLogin();
      return;
    }
    claimed.current = true;
    void loginWithPollar().catch((error: unknown) => {
      claimed.current = false;
      setPollarError(error);
    });
  }, [pollar, pollarClosing, loginWithPollar]);

  /** End the Pollar session, and remember it is closing until it is gone. */
  const closePollar = useCallback(() => {
    if (!pollar.ready) return;
    setClosing(pollar.address);
    pollar.signOut();
  }, [pollar]);

  const chooseRole = useCallback(
    async (role: SignUpRole) => {
      if (!pendingSignUp) return;
      if (!pollar.getAccessToken()) {
        // The Pollar session ended while the role was being picked: say so
        // instead of a button that does nothing.
        setPendingSignUp(null);
        throw new Error(
          'Tu sesión se cerró antes de crear la cuenta. Vuelve a entrar e inténtalo de nuevo',
        );
      }
      await loginWithPollar(role);
    },
    [pendingSignUp, pollar, loginWithPollar],
  );

  const signOut = useCallback(() => {
    // End the session on the server too, so a copy of the token stops working.
    // Best effort: signing out locally must not wait for the network.
    if (getToken()) void api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    setToken(null);
    setPendingSignUp(null);
    setPollarError(null);
    // Stays claimed while Pollar is still signed in; see the effect above.
    claimed.current = pollar.ready;
    closePollar();
    // The wallet a user holds is forgotten too, on a shared computer.
    void forgetWallet();
    queryClient.clear();
  }, [queryClient, pollar, closePollar]);

  const refreshUser = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ME });
  }, [queryClient]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user: status === 'signed-in' ? (me.data ?? null) : null,
      pendingSignUp,
      signInWithPollar,
      pollarAvailable: pollar.available,
      pollarClosing,
      pollarError,
      chooseRole,
      cancelSignUp: () => {
        setPendingSignUp(null);
        closePollar();
      },
      signOut,
      refreshUser,
    }),
    [
      status,
      me.data,
      pendingSignUp,
      signInWithPollar,
      pollar,
      pollarClosing,
      closePollar,
      pollarError,
      chooseRole,
      signOut,
      refreshUser,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
