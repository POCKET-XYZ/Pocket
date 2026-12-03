'use client';

import { StellarWalletsKit } from '@creit.tech/stellar-wallets-kit';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { api } from './api';
import { NETWORK, type TxPurpose } from './tx-check';

/**
 * Pollar ships its own Freighter and Albedo buttons. The kit has both too
 * (Freighter under its new name, Varial), so the kit's take their place under
 * Pollar's types: each wallet shows once, with its icon, and every wallet
 * signs the same way. Kit wallet id to the Pollar type it signs in under.
 */
export const KIT_REPLACES: Record<string, string> = {
  varial: 'freighter-native',
  albedo: 'albedo-native',
};

/** The kit wallet behind a Pollar wallet type. */
function kitWalletId(pollarType: string): string {
  return (
    Object.keys(KIT_REPLACES).find((id) => KIT_REPLACES[id] === pollarType) ?? pollarType
  );
}

const NETWORK_NAMES: Record<string, string> = {
  'Public Global Stellar Network ; September 2015': 'la red principal (Mainnet)',
  'Test SDF Network ; September 2015': 'la red de pruebas (Testnet)',
};

function networkName(passphrase: string): string {
  return NETWORK_NAMES[passphrase] ?? 'otra red';
}

/**
 * Stop before asking a wallet the user holds for a signature it would refuse,
 * or for one on the wrong network: say which network to switch to. `walletId`
 * is the wallet type Pollar signed them in with. Wallets that cannot report
 * their network (Lobstr, Rabet, xBull) are let through.
 */
export async function requireWalletNetwork(
  walletId: string | null,
  expected: string | undefined,
): Promise<void> {
  if (!expected || !walletId) return;
  let actual: string | undefined;
  try {
    StellarWalletsKit.setWallet(kitWalletId(walletId));
    ({ networkPassphrase: actual } = await StellarWalletsKit.getNetwork());
  } catch {
    return;
  }
  if (actual && actual !== expected) {
    throw new Error(
      `Tu wallet está en ${networkName(actual)}. Cámbiala a ${networkName(expected)} e inténtalo de nuevo.`,
    );
  }
}

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * An extension signs with whatever account is active in it. When that is not
 * the account signed in to Pocket, say so plainly instead of letting the
 * network refuse a signature from the wrong key.
 */
export function requireSignedBy(
  signedXdr: string,
  address: string,
  networkPassphrase?: string,
) {
  let hints: string[];
  try {
    // Without a passphrase from the API, read it on the network Pocket runs on.
    const tx = TransactionBuilder.fromXDR(signedXdr, networkPassphrase ?? NETWORK);
    hints = tx.signatures.map((signature) => hex(signature.hint.toBytes()));
  } catch {
    return; // Not readable here: the API still checks the signature.
  }
  const expected = hex(Keypair.fromPublicKey(address).signatureHint());
  if (!hints.includes(expected)) {
    throw new Error(
      `Tu wallet firmó con otra cuenta. Cámbiala a ${address.slice(0, 4)}...${address.slice(-4)}, la cuenta con la que iniciaste sesión, e inténtalo de nuevo.`,
    );
  }
}

/**
 * What a wallet extension answers when the person turns the request down,
 * in Spanish. Anything else is left as the wallet wrote it.
 */
export function walletRefusal(message: string): string {
  return /reject|declin|denied|cancel/i.test(message)
    ? 'Cancelaste la firma en tu wallet'
    : message;
}

/** A transaction the API prepared for the user's wallet. */
export interface PreparedTransaction {
  operationId: string;
  xdr: string;
  networkPassphrase: string;
}

/**
 * Signs a transaction with whichever wallet the user signed in with. Use
 * `useSigner()` to get one instead of picking a wallet by hand.
 */
export type SignXdr = (
  xdr: string,
  networkPassphrase: string | undefined,
  purpose: TxPurpose,
) => Promise<string>;

/** Where a money step is, for the screen to say so. */
export type SigningStage = 'preparing' | 'signing' | 'sending';

/**
 * The loop every money step follows: the API prepares the transaction, the
 * user's wallet signs it, and the API broadcasts it and checks the result on
 * chain. Pocket never holds a key, whoever signs. `onStage` hears each step as
 * it starts.
 */
export async function prepareSignSubmit<T>(
  sign: SignXdr,
  purpose: TxPurpose,
  preparePath: string,
  submitPath: string,
  extra: Record<string, unknown> = {},
  onStage?: (stage: SigningStage) => void,
): Promise<T> {
  onStage?.('preparing');
  const prepared = await api<PreparedTransaction>(preparePath, { method: 'POST' });
  onStage?.('signing');
  const signedXdr = await sign(prepared.xdr, prepared.networkPassphrase, purpose);
  onStage?.('sending');
  return api<T>(submitPath, { method: 'POST', body: { signedXdr, ...extra } });
}

/**
 * True when the user closed the kit's wallet picker instead of failing. Only
 * that exact rejection: the kit also uses code -1 for any wallet error without
 * a code of its own, and those must be shown.
 */
export function isWalletDismissed(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    (error as { message: unknown }).message === 'The user closed the modal.'
  );
}

/**
 * Make the kit forget the wallet a user signed in with, on a shared computer.
 * Pollar's logout drops its session but leaves the kit's choice behind.
 */
export async function forgetWallet(): Promise<void> {
  try {
    await StellarWalletsKit.disconnect();
  } catch {
    // No wallet was picked in this browser.
  }
}
