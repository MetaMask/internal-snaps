import {
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder as StellarSdkTransactionBuilder,
  Account,
} from '@stellar/stellar-sdk';

import { KnownCaip2ChainId } from '../../api';
import {
  createMockAccountWithBalances,
  horizonSource,
} from '../on-chain-account/__mocks__/onChainAccount.fixtures';
import { OnChainAccount } from '../on-chain-account/OnChainAccount';
import { generateStellarAddress } from '../wallet/__mocks__/wallet.fixtures';
import { TransactionValidationException } from './exceptions';
import { Transaction } from './Transaction';
import {
  SupportedOperations,
  TransactionSimulator,
} from './TransactionSimulator';

/**
 * Builds a sandwich `Begin(sponsor) → changeTrust(sponsored) → End(sponsored)` envelope.
 *
 * @param params - Builder params.
 * @param params.sponsorId - Sponsor account (begin-op source).
 * @param params.sponsoredId - Sponsored account (tx source and end-op source).
 * @param params.endSource - Override the end-op source (to build malformed sandwiches).
 * @param params.omitEnd - Drop the end op (to build an unclosed sandwich).
 * @returns A wrapped transaction.
 */
function buildSandwich(params: {
  sponsorId: string;
  sponsoredId: string;
  endSource?: string;
  omitEnd?: boolean;
}): Transaction {
  const { sponsorId, sponsoredId, endSource, omitEnd } = params;
  const issuer = Keypair.random().publicKey();
  const builder = new StellarSdkTransactionBuilder(
    new Account(sponsoredId, '1'),
    { fee: '100', networkPassphrase: Networks.PUBLIC },
  );
  builder.addOperation(
    Operation.beginSponsoringFutureReserves({
      sponsoredId,
      source: sponsorId,
    }),
  );
  builder.addOperation(
    Operation.changeTrust({
      asset: new Asset('USDC', issuer),
      limit: '922337203685.4775807',
    }),
  );
  if (!omitEnd) {
    builder.addOperation(
      Operation.endSponsoringFutureReserves({
        source: endSource ?? sponsoredId,
      }),
    );
  }
  return new Transaction(builder.setTimeout(30).build());
}

describe('TransactionSimulator (sponsorship sandwich)', () => {
  const simulator = new TransactionSimulator();
  let wallet: string;
  let onChainAccount: OnChainAccount;
  let sponsorId: string;

  beforeEach(() => {
    wallet = generateStellarAddress();
    sponsorId = generateStellarAddress();
    // Nearly no native balance: an unsponsored trustline would be rejected.
    const acc = createMockAccountWithBalances(wallet, '1', {
      nativeBalance: 1.1,
      subentryCount: 0,
      assets: [],
    });
    onChainAccount = new OnChainAccount(
      acc,
      KnownCaip2ChainId.Mainnet,
      horizonSource(acc, KnownCaip2ChainId.Mainnet),
    );
  });

  it('accepts a sponsored trustline even when the spendable balance cannot cover a reserve', () => {
    const tx = buildSandwich({ sponsorId, sponsoredId: wallet });

    const states = simulator.simulate(tx, onChainAccount, {
      expectedOPTypes: [SupportedOperations.ChangeTrust],
    });
    const last = states[states.length - 1];
    const account = last?.accounts.get(wallet);

    expect(account).toMatchObject({ subentryCount: 1, numSponsored: 1 });
    expect(account?.trustlines.values().next().value).toMatchObject({
      sponsored: true,
    });
  });

  it('throws when an EndSponsoringFutureReserves does not match the sponsored account', () => {
    const tx = buildSandwich({
      sponsorId,
      sponsoredId: wallet,
      endSource: generateStellarAddress(),
    });

    expect(() => simulator.simulate(tx, onChainAccount)).toThrow(
      TransactionValidationException,
    );
  });

  it('throws when the sandwich is never closed', () => {
    const tx = buildSandwich({ sponsorId, sponsoredId: wallet, omitEnd: true });

    expect(() => simulator.simulate(tx, onChainAccount)).toThrow(
      TransactionValidationException,
    );
  });
});
