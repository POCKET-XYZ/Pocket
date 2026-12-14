import type { ConfigService } from '@nestjs/config';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { SorobanReader } from './soroban-reader.service';
import type { StellarService } from './stellar.service';

describe('SorobanReader', () => {
  let reader: SorobanReader;
  let simulate: jest.Mock;
  let ledgerEntries: jest.Mock;

  beforeEach(() => {
    const config = { getOrThrow: () => 'https://soroban.example' };
    const stellar = {
      platformAddress: Keypair.random().publicKey(),
      networkPassphrase: Networks.TESTNET,
    };
    reader = new SorobanReader(
      config as unknown as ConfigService,
      stellar as unknown as StellarService,
    );
    simulate = jest.fn();
    ledgerEntries = jest.fn();
    // The RPC node is never reached in these tests.
    (reader as unknown as { server: object }).server = {
      simulateTransaction: simulate,
      getLedgerEntries: ledgerEntries,
    };
  });

  it.each([
    [
      'a contract id with a bad checksum',
      'CDGPEW77X2GQJMLLCARQDTHBIH4YKT5KT2SW2IFYIC57OV6PFKFRQ2O5',
    ],
    ['an account address', Keypair.random().publicKey()],
    ['an empty value', ''],
  ])('reads %s as no escrow, without asking the network', async (_label, id) => {
    await expect(reader.escrow(id)).resolves.toBeNull();
    await expect(reader.wasmHash(id)).resolves.toBeNull();
    expect(simulate).not.toHaveBeenCalled();
    expect(ledgerEntries).not.toHaveBeenCalled();
  });

  describe("the rent left on Trustless Work's code", () => {
    const DEPLOYER = 'CB2HSK3BTB5LCNDZNBMHELPI3DLS724GKFVFQQOXZBOYU2CIPAR5QDMD';
    const WASM = '2ddb5ef1f8f029ea93313ed7a6886f763eda7287d8a08bacc0a427ab0aa1dc1f';
    const LATEST = 65_997_432;
    const entriesUntil = (...until: number[]) => ({
      latestLedger: LATEST,
      entries: until.map((liveUntilLedgerSeq) => ({ liveUntilLedgerSeq })),
    });

    it('counts the days of whichever runs out first', async () => {
      // What mainnet answered on Dec 14, 2026.
      ledgerEntries.mockResolvedValue(entriesUntil(68_006_729, 68_006_782));
      await expect(reader.escrowRentDaysLeft(DEPLOYER, WASM)).resolves.toBe(116);
      ledgerEntries.mockResolvedValue(entriesUntil(68_006_729, LATEST + 17_280));
      await expect(reader.escrowRentDaysLeft(DEPLOYER, WASM)).resolves.toBe(1);
    });

    it.each([
      ['ran out', [LATEST - 10, 68_006_782]],
      ['is gone from the node', [68_006_729]],
    ])('reads 0 when one of them %s', async (_label, until) => {
      ledgerEntries.mockResolvedValue(entriesUntil(...until));
      await expect(reader.escrowRentDaysLeft(DEPLOYER, WASM)).resolves.toBe(0);
    });
  });
});
