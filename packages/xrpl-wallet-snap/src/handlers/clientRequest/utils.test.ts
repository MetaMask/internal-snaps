import { BigNumber } from 'bignumber.js';

import { KnownCaip2ChainId } from '../../api';
import { CONFIRMED_TRANSACTION_FEE_BUFFER_RATIO } from '../../constants';
import { MAX_IOU } from '../../constants';
import { USDC_IOU } from '../../services/asset-metadata/__mocks__/assets.fixtures';
import { Transaction } from '../../services/transaction';
import {
  DepositNotAuthorizedException,
  InsufficientBalanceException,
  InsufficientBalanceToCoverBaseReserveException,
  InsufficientBalanceToCoverFeeException,
  InvalidAmountForCreateAccountException,
  InvalidAssetForCreateAccountException,
  InvalidDestinationTagException,
  MptHoldingNotFoundException,
  RemoveMptWithNonZeroBalanceException,
  RemoveTrustlineWithNonZeroBalanceException,
  RequiresDestinationTagException,
  TransactionExpireException,
  TransactionValidationException,
  TrustlineExceedLimitException,
  TrustlineNotAuthorizedException,
  TrustlineNotFoundException,
} from '../../services/transaction';
import { ChangeTrustOptAction } from './api';
import {
  assertRefreshedTransactionFeeWithinBuffer,
  getDestinationTagValidationErrorKey,
  getTxnErrorMessageKey,
  resolveChangeTrustLimit,
} from './utils';

const destinationAddress = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
const senderAddress = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const assetId = USDC_IOU;
const scope = KnownCaip2ChainId.Mainnet;

function buildFeeTransaction(feeDrops: string): Transaction {
  return new Transaction(
    {
      TransactionType: 'Payment',
      Account: senderAddress,
      Destination: destinationAddress,
      Amount: '1000000',
      Fee: feeDrops,
      Sequence: 1,
    },
    scope,
  );
}

function feeAtBufferLimit(confirmedFee: string): string {
  return new BigNumber(confirmedFee)
    .multipliedBy(CONFIRMED_TRANSACTION_FEE_BUFFER_RATIO)
    .toFixed(0);
}

function feeJustOverBuffer(confirmedFee: string): string {
  return new BigNumber(feeAtBufferLimit(confirmedFee)).plus(1).toFixed(0);
}

describe('assertRefreshedTransactionFeeWithinBuffer', () => {
  const confirmedFee = '100';

  it('allows a refreshed fee within the 20% buffer', () => {
    expect(() =>
      assertRefreshedTransactionFeeWithinBuffer({
        confirmedTransaction: buildFeeTransaction(confirmedFee),
        refreshedTransaction: buildFeeTransaction(
          feeAtBufferLimit(confirmedFee),
        ),
      }),
    ).not.toThrow();
  });

  it('allows a refreshed fee lower than the confirmed fee', () => {
    expect(() =>
      assertRefreshedTransactionFeeWithinBuffer({
        confirmedTransaction: buildFeeTransaction(confirmedFee),
        refreshedTransaction: buildFeeTransaction('50'),
      }),
    ).not.toThrow();
  });

  it('throws when the refreshed fee exceeds the 20% buffer', () => {
    expect(() =>
      assertRefreshedTransactionFeeWithinBuffer({
        confirmedTransaction: buildFeeTransaction(confirmedFee),
        refreshedTransaction: buildFeeTransaction(
          feeJustOverBuffer(confirmedFee),
        ),
      }),
    ).toThrow(TransactionValidationException);
  });
});

describe('getTxnErrorMessageKey', () => {
  it.each([
    {
      error: new InvalidDestinationTagException(),
      message: 'confirmation.destinationTag.error.invalid',
    },
    {
      error: new DepositNotAuthorizedException(
        senderAddress,
        destinationAddress,
      ),
      message: 'confirmation.txnError.depositNotAuthorized',
    },
    {
      error: new InsufficientBalanceException('0', '1'),
      message: 'confirmation.txnError.insufficientBalance',
    },
    {
      error: new InsufficientBalanceToCoverFeeException('0', '1'),
      message: 'confirmation.txnError.insufficientBalanceToCoverFee',
    },
    {
      error: new InsufficientBalanceToCoverBaseReserveException('0', '1'),
      message: 'confirmation.txnError.insufficientBalanceToCoverBaseReserve',
    },
    {
      error: new RequiresDestinationTagException(destinationAddress),
      message: 'confirmation.txnError.requireDestTag',
    },
    {
      error: new InvalidAmountForCreateAccountException('0.5'),
      message: 'confirmation.txnError.invalidCreateAccountAmount',
    },
    {
      error: new InvalidAssetForCreateAccountException(assetId),
      message: 'confirmation.txnError.invalidCreateAccountAsset',
    },
    {
      error: new TrustlineNotAuthorizedException(assetId, destinationAddress),
      message: 'confirmation.txnError.trustlineNotAuthorized',
    },
    {
      error: new TrustlineNotFoundException(assetId, destinationAddress),
      message: 'confirmation.txnError.trustlineNotFound',
    },
    {
      error: new TrustlineExceedLimitException(assetId),
      message: 'confirmation.txnError.trustlineExceedLimit',
    },
    {
      error: new RemoveTrustlineWithNonZeroBalanceException('balance'),
      message: 'confirmation.txnError.trustlineNonZeroBalance',
    },
    {
      error: new MptHoldingNotFoundException(assetId, destinationAddress),
      message: 'confirmation.txnError.mptHoldingNotFound',
    },
    {
      error: new RemoveMptWithNonZeroBalanceException('balance'),
      message: 'confirmation.txnError.mptNonZeroBalance',
    },
    {
      error: new TransactionExpireException(0),
      message: 'confirmation.txnError.expired',
    },
    {
      error: new TransactionValidationException('unknown'),
      message: 'confirmation.txnError.generic',
    },
    {
      error: new TrustlineNotFoundException(assetId, senderAddress),
      senderAddress,
      message: 'confirmation.txnError.trustlineNotFoundOnAccount',
    },
    {
      error: new MptHoldingNotFoundException(assetId, senderAddress),
      senderAddress,
      message: 'confirmation.txnError.mptHoldingNotFoundOnAccount',
    },
  ])(
    'maps $message',
    ({ error, senderAddress: sender = senderAddress, message }) => {
      expect(getTxnErrorMessageKey(error, sender)).toBe(message);
    },
  );
});

describe('getDestinationTagValidationErrorKey', () => {
  it('returns null for empty or whitespace-only values', () => {
    expect(getDestinationTagValidationErrorKey('')).toBeNull();
    expect(getDestinationTagValidationErrorKey('   ')).toBeNull();
  });

  it('returns null for valid destination tag values', () => {
    expect(getDestinationTagValidationErrorKey('0')).toBeNull();
    expect(getDestinationTagValidationErrorKey('42')).toBeNull();
    expect(getDestinationTagValidationErrorKey('4294967295')).toBeNull();
  });

  it('returns invalid when the value is not a UInt32 destination tag', () => {
    expect(getDestinationTagValidationErrorKey('not-a-tag')).toBe(
      'confirmation.destinationTag.error.invalid',
    );
    expect(getDestinationTagValidationErrorKey('4294967296')).toBe(
      'confirmation.destinationTag.error.invalid',
    );
    expect(getDestinationTagValidationErrorKey('-1')).toBe(
      'confirmation.destinationTag.error.invalid',
    );
  });
});

describe('resolveChangeTrustLimit', () => {
  it('forces delete to 0', () => {
    expect(resolveChangeTrustLimit(ChangeTrustOptAction.Delete, '1000')).toBe(
      '0',
    );
  });

  it('keeps an explicit add limit', () => {
    expect(resolveChangeTrustLimit(ChangeTrustOptAction.Add, '1000')).toBe(
      '1000',
    );
  });

  it('defaults omitted add limit to MAX_IOU', () => {
    expect(resolveChangeTrustLimit(ChangeTrustOptAction.Add)).toBe(MAX_IOU);
  });
});
