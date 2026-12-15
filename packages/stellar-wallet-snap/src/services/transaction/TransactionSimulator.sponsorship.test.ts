import {
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder as StellarSdkTransactionBuilder,
  Account,
} from '@stellar/stellar-sdk';

import { KnownCaip2ChainId } from '../../api';
import { AppConfig } from '../../config';
import {
  createMockAccountWithBalances,
  horizonSource,
} from '../on-chain-account/__mocks__/onChainAccount.fixtures';
import { OnChainAccount } from '../on-chain-account/OnChainAccount';
import { generateStellarAddress } from '../wallet/__mocks__/wallet.fixtures';
import { buildMockClassicTransaction } from './__mocks__/transaction.fixtures';
import {
  InsufficientBalanceToCoverFeeException,
  InvalidAmountForCreateAccountException,
  TransactionValidationException,
} from './exceptions';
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

  describe('sponsored account creation', () => {
    /**
     * Builds `Begin(sponsor → new) → createAccount(0, sponsor) → End(new)`.
     *
     * @param newAccountId - The account being created and sponsored.
     * @returns A wrapped transaction sourced by the sponsor.
     */
    const buildAccountCreationSandwich = (
      newAccountId: string,
    ): Transaction => {
      const builder = new StellarSdkTransactionBuilder(
        new Account(sponsorId, '1'),
        { fee: '100', networkPassphrase: Networks.PUBLIC },
      );
      builder.addOperation(
        Operation.beginSponsoringFutureReserves({
          sponsoredId: newAccountId,
          source: sponsorId,
        }),
      );
      builder.addOperation(
        Operation.createAccount({
          destination: newAccountId,
          startingBalance: '0',
        }),
      );
      builder.addOperation(
        Operation.endSponsoringFutureReserves({ source: newAccountId }),
      );
      return new Transaction(builder.setTimeout(30).build());
    };

    it('accepts a zero starting balance and sponsors the new account reserves', () => {
      const newAccountId = generateStellarAddress();
      const sponsorRaw = createMockAccountWithBalances(sponsorId, '1', {
        nativeBalance: 100,
        subentryCount: 0,
        assets: [],
      });
      const sponsorAccount = new OnChainAccount(
        sponsorRaw,
        KnownCaip2ChainId.Mainnet,
        horizonSource(sponsorRaw, KnownCaip2ChainId.Mainnet),
      );

      const states = simulator.simulate(
        buildAccountCreationSandwich(newAccountId),
        sponsorAccount,
        { expectedOPTypes: [SupportedOperations.CreateAccount] },
      );
      const last = states[states.length - 1];

      expect(last?.accounts.get(newAccountId)).toMatchObject({
        numSponsored: 2,
        numSponsoring: 0,
      });
      expect(last?.accounts.get(newAccountId)?.nativeRawBalance.isZero()).toBe(
        true,
      );
      expect(last?.accounts.get(sponsorId)).toMatchObject({
        numSponsoring: 2,
      });
    });

    it('still rejects a zero starting balance without a sponsorship sandwich', () => {
      const newAccountId = generateStellarAddress();
      const builder = new StellarSdkTransactionBuilder(
        new Account(sponsorId, '1'),
        { fee: '100', networkPassphrase: Networks.PUBLIC },
      );
      builder.addOperation(
        Operation.createAccount({
          destination: newAccountId,
          startingBalance: '0',
        }),
      );
      const tx = new Transaction(builder.setTimeout(30).build());
      const sponsorRaw = createMockAccountWithBalances(sponsorId, '1', {
        nativeBalance: 100,
        subentryCount: 0,
        assets: [],
      });
      const sponsorAccount = new OnChainAccount(
        sponsorRaw,
        KnownCaip2ChainId.Mainnet,
        horizonSource(sponsorRaw, KnownCaip2ChainId.Mainnet),
      );

      expect(() => simulator.simulate(tx, sponsorAccount)).toThrow(
        InvalidAmountForCreateAccountException,
      );
    });
  });

  describe('when gas sponsorship is enabled', () => {
    type MutableSponsorship = { gasEnabled: boolean };
    const sponsorship = AppConfig.sponsorship as MutableSponsorship;
    const originalGasEnabled = sponsorship.gasEnabled;

    afterEach(() => {
      sponsorship.gasEnabled = originalGasEnabled;
    });

    it('does not require the account to cover the network fee', () => {
      // Spendable balance is exactly zero: a 100 stroop fee cannot be paid by the user.
      const zeroAccount = createMockAccountWithBalances(wallet, '1', {
        nativeBalance: 1,
        subentryCount: 0,
        assets: [],
      });
      const zeroSpendable = new OnChainAccount(
        zeroAccount,
        KnownCaip2ChainId.Mainnet,
        horizonSource(zeroAccount, KnownCaip2ChainId.Mainnet),
      );
      const tx = buildSandwich({ sponsorId, sponsoredId: wallet });

      sponsorship.gasEnabled = false;
      expect(() => simulator.simulate(tx, zeroSpendable)).toThrow(
        InsufficientBalanceToCoverFeeException,
      );

      sponsorship.gasEnabled = true;
      const states = simulator.simulate(tx, zeroSpendable);
      const feeSnapshot = states[0]?.accounts.get(wallet);
      expect(feeSnapshot?.nativeRawBalance.toFixed(0)).toBe(
        String(zeroSpendable.nativeRawBalance.toFixed(0)),
      );
    });

    it('still enforces the base reserve for unsponsored operations', () => {
      // Spendable balance is below the reserve needed for a new trustline.
      const tx = buildMockClassicTransaction(
        [
          {
            type: 'changeTrust',
            params: {
              asset: { code: 'USDC', issuer: sponsorId },
              limit: '100',
            },
          },
        ],
        {
          networkPassphrase: Networks.PUBLIC,
          source: { accountId: wallet, sequence: '1' },
        },
      );
      sponsorship.gasEnabled = true;

      expect(() => simulator.simulate(tx, onChainAccount)).toThrow(
        TransactionValidationException,
      );
    });
  });

  describe('sponsor-funded source', () => {
    /**
     * Builds a sponsored trustline sandwich sourced by the sponsor: `Begin(sponsor → new) → CreateAccount(0) → Change trust(new) → End(new)`.
     *
     * @returns A wrapped transaction sourced by the sponsor.
     */
    const buildActivationSandwich = (): Transaction => {
      const newAccountId = generateStellarAddress();
      const builder = new StellarSdkTransactionBuilder(
        new Account(sponsorId, '1'),
        { fee: '100', networkPassphrase: Networks.PUBLIC },
      );
      builder.addOperation(
        Operation.beginSponsoringFutureReserves({
          sponsoredId: newAccountId,
          source: sponsorId,
        }),
      );
      builder.addOperation(
        Operation.createAccount({
          destination: newAccountId,
          startingBalance: '0',
        }),
      );
      builder.addOperation(
        Operation.changeTrust({
          asset: new Asset('USDC', generateStellarAddress()),
          source: newAccountId,
        }),
      );
      builder.addOperation(
        Operation.endSponsoringFutureReserves({ source: newAccountId }),
      );
      return new Transaction(builder.setTimeout(30).build());
    };

    it('validates with a minimal RPC account (sequence only) when sponsorFunded is set', () => {
      // The RPC account has no balance or reserve data, as returned by NetworkService.getAccount.
      const minimalSponsor = new OnChainAccount(
        new Account(sponsorId, '1'),
        KnownCaip2ChainId.Mainnet,
      );
      const tx = buildActivationSandwich();

      expect(() =>
        simulator.simulate(tx, minimalSponsor, {
          expectedOPTypes: [
            SupportedOperations.CreateAccount,
            SupportedOperations.ChangeTrust,
          ],
          sponsorFunded: true,
        }),
      ).not.toThrow();
    });

    it('still requires the sponsor balance data when sponsorFunded is not set', () => {
      const minimalSponsor = new OnChainAccount(
        new Account(sponsorId, '1'),
        KnownCaip2ChainId.Mainnet,
      );
      const tx = buildActivationSandwich();

      expect(() =>
        simulator.simulate(tx, minimalSponsor, {
          expectedOPTypes: [
            SupportedOperations.CreateAccount,
            SupportedOperations.ChangeTrust,
          ],
        }),
      ).toThrow('Balance not available');
    });
  });
});
