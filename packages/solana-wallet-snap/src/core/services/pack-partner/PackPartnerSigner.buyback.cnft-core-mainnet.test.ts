import type { ExtendedKeyringAccount } from '@metamask/snap-networks-utils';
import { SYSTEM_PROGRAM_ADDRESS } from '@solana-program/system';
import { TOKEN_PROGRAM_ADDRESS, getTokenEncoder } from '@solana-program/token';
import {
  address,
  getBase64Decoder,
  getBase64Encoder,
  getTransactionDecoder,
} from '@solana/kit';
import type { Address } from '@solana/kit';
import type { Mock, MockInstance } from 'vitest';

import { Network } from '../../constants/solana';
import { fromTransactionToBase64String } from '../../sdk-extensions/codecs';
import * as DeriveSolanaKeypair from '../../utils/deriveSolanaKeypair';
import type { SolanaConnection } from '../connection';
import historical from './fixtures/cnft-core-mainnet-buyback.json';
import { PackPartnerSigner } from './PackPartnerSigner';

type SnapshotAccount = {
  owner: string;
  executable: boolean;
  lamports: bigint;
  data: string[];
};
const response = (value: unknown): { send: () => Promise<unknown> } => ({
  send: vi.fn().mockResolvedValue(value),
});
type Fixture = {
  sign: (amount?: string) => ReturnType<PackPartnerSigner['signBuyback']>;
  deriveKey: MockInstance<typeof DeriveSolanaKeypair.deriveSolanaKeypair>;
  reachedKeyDerivation: Error;
  rpc: {
    getMultipleAccounts: Mock;
    getAccountInfo: Mock;
    simulateTransaction: Mock;
    getFeeForMessage: Mock;
  };
  wire: string;
};

/**
 * Authentic mainnet Bubblegum V2 buyback, refunding 144 USDC via TransferChecked.
 * https://explorer.solana.com/tx/LiJvjyLyQUrdnki892RN4TgZRaVZkRDixLh61AzcsoFLyJd1iMpNxUbf5UM4wgR6g54gM2jPeghHnbvLpW6dn73
 *
 * Wire bytes, signatures and SOL/token balances come from getTransaction.
 * RPC account snapshots are reconstructed: SPL accounts use the recorded
 * balances with no delegation; shared collection/tree-config bytes were fetched
 * later at shared.slot and held unchanged. Other readonly accounts are mocked
 * as absent on both reads. This is not a historical bank replay: simulation
 * success is mocked, while the actual mainnet execution succeeded on-chain.
 *
 * No network policy, signature verification or guard is mocked. Stop at key
 * derivation after instruction and effect validation: we do not possess the
 * historical wallet's private key and must not pretend to sign for it.
 *
 * @returns The historical request with controlled RPC responses and key boundary.
 */
function fixture(): Fixture {
  const user = address('DoZoaML6MbUPjWZFnFkDmXRrHpkzpcDpB59gPRECVswz');
  const transaction = getTransactionDecoder().decode(
    getBase64Encoder().encode(historical.wire),
  );
  const wire = fromTransactionToBase64String({
    ...transaction,
    signatures: { ...transaction.signatures, [user]: undefined },
  });
  const snapshot = (key: Address, after: boolean): SnapshotAccount | null => {
    const index = historical.keys.indexOf(key);
    const balances = after ? historical.postBalances : historical.preBalances;
    const lamports = BigInt(balances[index] ?? 0);
    const tokens = after
      ? historical.postTokenBalances
      : historical.preTokenBalances;
    const token = tokens.find((entry) => entry.accountIndex === index);
    if (token) {
      return {
        owner: TOKEN_PROGRAM_ADDRESS,
        executable: false,
        lamports,
        data: [
          getBase64Decoder().decode(
            getTokenEncoder().encode({
              mint: address(token.mint),
              owner: address(token.owner),
              amount: BigInt(token.uiTokenAmount.amount),
              delegate: null,
              state: 1,
              isNative: null,
              delegatedAmount: 0n,
              closeAuthority: null,
            }),
          ),
          'base64',
        ],
      };
    }
    if (historical.signers.includes(key)) {
      return {
        owner: SYSTEM_PROGRAM_ADDRESS,
        executable: false,
        lamports,
        data: ['', 'base64'],
      };
    }
    const shared = historical.shared.accounts.find(
      (entry) => entry.address === key,
    );
    return shared ? { ...shared, lamports } : null;
  };
  const getMultipleAccounts = vi.fn((keys: Address[]) =>
    response({
      context: { slot: BigInt(historical.slot) },
      value: keys.map((key) => snapshot(key, false)),
    }),
  );
  const getAccountInfo = vi.fn(() => response({ value: historical.tree }));
  const simulateTransaction = vi.fn(
    (_wire: string, options: { accounts: { addresses: Address[] } }) =>
      response({
        value: {
          // eslint-disable-next-line id-denylist -- Solana RPC field name.
          err: null,
          accounts: options.accounts.addresses.map((key) =>
            snapshot(key, true),
          ),
        },
      }),
  );
  const getFeeForMessage = vi.fn();
  const rpc = {
    getMultipleAccounts,
    getAccountInfo,
    simulateTransaction,
    getFeeForMessage,
  };
  const connection = {
    getRpc: vi.fn(() => rpc),
  } as unknown as SolanaConnection;
  const reachedKeyDerivation = new Error('REACHED_KEY_DERIVATION');
  const deriveKey = vi
    .spyOn(DeriveSolanaKeypair, 'deriveSolanaKeypair')
    .mockRejectedValue(reachedKeyDerivation);
  const account = {
    address: user,
    scopes: [Network.Mainnet],
    entropySource: 'historical-fixture',
    derivationPath: ['m', "44'", "501'", "0'", "0'"],
  } as unknown as ExtendedKeyringAccount;
  const sign = async (
    amount = '144000000',
  ): ReturnType<PackPartnerSigner['signBuyback']> =>
    new PackPartnerSigner(connection).signBuyback(
      account,
      wire,
      {
        amount,
        assetAddress: address(historical.asset),
        expectedStandard: 'cnft-core',
      },
      Network.Mainnet,
    );
  return { sign, deriveKey, reachedKeyDerivation, rpc, wire };
}

describe('Pack Partner authentic mainnet cnft-core buyback', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('passes instruction and effect guards before requesting the historical wallet key', async () => {
    const { sign, deriveKey, reachedKeyDerivation, rpc, wire } = fixture();

    await expect(sign()).rejects.toBe(reachedKeyDerivation);

    expect(deriveKey).toHaveBeenCalledTimes(1);
    expect(rpc.simulateTransaction).toHaveBeenCalledWith(
      wire,
      expect.objectContaining({
        sigVerify: false,
        replaceRecentBlockhash: false,
      }),
    );
    expect(rpc.getAccountInfo).toHaveBeenCalledWith(
      historical.tree.address,
      expect.objectContaining({ dataSlice: { offset: 0, length: 0 } }),
    );
    expect(rpc.getFeeForMessage).not.toHaveBeenCalled();
  });

  it('rejects a confirmed refund that differs from the authentic mainnet payment', async () => {
    const { sign, deriveKey, rpc } = fixture();

    await expect(sign('144000001')).rejects.toThrow(
      'USDC transfer does not match confirmed intent',
    );

    expect(rpc.simulateTransaction).not.toHaveBeenCalled();
    expect(deriveKey).not.toHaveBeenCalled();
  });
});
