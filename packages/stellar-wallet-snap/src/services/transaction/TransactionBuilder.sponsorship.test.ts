import {
  Keypair,
  Transaction as StellarTransaction,
} from '@stellar/stellar-sdk';
import { BigNumber } from 'bignumber.js';

import { KnownCaip2ChainId } from '../../api';
import { AppConfig } from '../../config';
import { getSlip44AssetId, toSmallestUnit } from '../../utils';
import {
  createMockAccountWithBalances,
  DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
} from '../on-chain-account/__mocks__/onChainAccount.fixtures';
import { OnChainAccount } from '../on-chain-account/OnChainAccount';
import { generateStellarAddress } from '../wallet/__mocks__/wallet.fixtures';
import { TransactionBuilderException } from './exceptions';
import { TransactionBuilder } from './TransactionBuilder';

type MutableSponsorship = {
  gasEnabled: boolean;
  trustlinesEnabled: boolean;
  sponsorAccountId: string;
};

describe('TransactionBuilder (sponsored mode)', () => {
  const sponsorship = AppConfig.sponsorship as MutableSponsorship;
  const originalSponsorship = { ...sponsorship };
  const usdcAsset = `stellar:pubnet/asset:USDC-GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`;
  const sponsorId = Keypair.random().publicKey();
  let builder: TransactionBuilder;
  let onChainAccount: OnChainAccount;
  let accountId: string;

  beforeEach(() => {
    sponsorship.trustlinesEnabled = true;
    sponsorship.sponsorAccountId = sponsorId;
    builder = new TransactionBuilder();
    accountId = generateStellarAddress();
    onChainAccount = new OnChainAccount(
      createMockAccountWithBalances(
        accountId,
        '1',
        DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
      ),
      KnownCaip2ChainId.Mainnet,
    );
  });

  afterEach(() => {
    Object.assign(sponsorship, originalSponsorship);
  });

  const opTypesOf = (raw: StellarTransaction): string[] =>
    raw.operations.map((op) => op.type);

  it('wraps adding a trustline in a begin/op/end sandwich', () => {
    const transaction = builder.changeTrust({
      baseFee: '100',
      scope: KnownCaip2ChainId.Mainnet,
      assetId: usdcAsset,
      onChainAccount,
    });

    const { operations } = transaction.getRaw() as StellarTransaction;
    expect(opTypesOf(transaction.getRaw() as StellarTransaction)).toStrictEqual(
      [
        'beginSponsoringFutureReserves',
        'changeTrust',
        'endSponsoringFutureReserves',
      ],
    );
    // The sponsor is the begin-op source; the sponsored account ends the sandwich.
    expect(operations[0]?.source).toBe(sponsorId);
    expect(operations[2]?.source).toBe(accountId);
  });

  it('does not wrap removing a trustline (limit 0)', () => {
    const transaction = builder.changeTrust({
      baseFee: '100',
      scope: KnownCaip2ChainId.Mainnet,
      assetId: usdcAsset,
      onChainAccount,
      limit: '0',
    });

    expect(transaction.operationCount).toBe(1);
  });

  it('throws when sponsored mode is on but no sponsor account is configured', () => {
    sponsorship.sponsorAccountId = '';

    expect(() =>
      builder.changeTrust({
        baseFee: '100',
        scope: KnownCaip2ChainId.Mainnet,
        assetId: usdcAsset,
        onChainAccount,
      }),
    ).toThrow(TransactionBuilderException);
  });

  it('builds a plain create account for an unfunded destination in sponsored mode', () => {
    const transaction = builder.transfer({
      onChainAccount,
      scope: KnownCaip2ChainId.Mainnet,
      assetId: getSlip44AssetId(KnownCaip2ChainId.Mainnet),
      amount: toSmallestUnit(BigNumber(1)),
      destination: { address: generateStellarAddress(), isActivated: false },
      baseFee: new BigNumber(100),
    });

    expect(opTypesOf(transaction.getRaw() as StellarTransaction)).toStrictEqual(
      ['createAccount'],
    );
  });

  it('keeps the classic single-op trustline when sponsored mode is off', () => {
    sponsorship.trustlinesEnabled = false;

    const transaction = builder.changeTrust({
      baseFee: '100',
      scope: KnownCaip2ChainId.Mainnet,
      assetId: usdcAsset,
      onChainAccount,
    });

    expect(opTypesOf(transaction.getRaw() as StellarTransaction)).toStrictEqual(
      ['changeTrust'],
    );
  });
});
