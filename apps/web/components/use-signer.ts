'use client';

import { useCallback, useMemo } from 'react';
import { useAuth } from '@/components/auth-provider';
import { usePollarSession } from '@/components/pollar-session';
import { checkTransaction } from '@/lib/tx-check';
import { requireSignedBy, requireWalletNetwork, type SignXdr } from '@/lib/wallet';

export interface Signer {
  /** Whether signing can start now: Pocket asks the wallet when the action runs. */
  ready: boolean;
  /** Who signs: Pollar, for a wallet it created, or the user's own wallet. */
  kind: 'pollar' | 'wallet';
  sign: SignXdr;
}

/**
 * Who signs the escrow steps of the signed-in user. Every signature goes
 * through the Pollar session: Pollar signs for a wallet it created, and asks a
 * wallet the user holds (Freighter, xBull...) to sign through Stellar Wallets
 * Kit. Either way the signature comes from the address that holds the escrow
 * role.
 *
 * Without a Pollar session for that address (it expired, or the account
 * signed in before Pollar handled wallets), Pollar's login opens, so the user
 * can sign in and press the same button again.
 */
export function useSigner(): Signer {
  const { user } = useAuth();
  const pollar = usePollarSession();
  const address = user?.stellarAddress;
  const ownWallet = user?.walletCustody === 'external';
  const pollarReady = pollar.ready && pollar.address === address;

  const sign = useCallback<SignXdr>(
    async (xdr, networkPassphrase, purpose) => {
      if (!address) {
        return Promise.reject(new Error('Inicia sesión antes de firmar una transacción'));
      }
      // Whoever signs, the transaction must be the step the user pressed.
      checkTransaction(xdr, networkPassphrase, address, purpose);
      if (pollarReady) {
        if (pollar.custody !== 'external') return pollar.signXdr(xdr);
        await requireWalletNetwork(pollar.provider, networkPassphrase);
        const signed = await pollar.signXdr(xdr);
        requireSignedBy(signed, address, networkPassphrase);
        return signed;
      }
      if (pollar.ready) {
        // Pollar is open, but on another account: its login window would not
        // help, it only opens over no session.
        return Promise.reject(
          new Error(
            ownWallet
              ? 'Conectaste otra wallet. Cierra sesión en Pocket y vuelve a entrar con la wallet de esta cuenta'
              : 'Pollar tiene la sesión iniciada con otra cuenta. Cierra sesión en Pocket y vuelve a iniciar sesión con esta cuenta',
          ),
        );
      }
      if (!pollar.available) {
        return Promise.reject(new Error('Pocket no puede pedir firmas en este momento'));
      }
      // Opening the login here means the user can sign in and press the same
      // button again, instead of hunting for where to reconnect.
      pollar.openLogin();
      return Promise.reject(
        new Error(
          ownWallet
            ? 'Conecta tu wallet en la ventana que se abrió (elige Wallet) e inténtalo otra vez'
            : 'Tu sesión de Pollar expiró. Vuelve a iniciar sesión e inténtalo otra vez',
        ),
      );
    },
    [pollarReady, ownWallet, pollar, address],
  );

  return useMemo(
    () => ({
      // A wallet the user holds is asked when the action runs (through Pollar's
      // login first if needed), so it is ready as soon as there is an address.
      ready: pollarReady || (ownWallet && Boolean(address)),
      kind:
        ownWallet || (pollarReady && pollar.custody === 'external') ? 'wallet' : 'pollar',
      sign,
    }),
    [pollarReady, ownWallet, address, pollar.custody, sign],
  );
}
