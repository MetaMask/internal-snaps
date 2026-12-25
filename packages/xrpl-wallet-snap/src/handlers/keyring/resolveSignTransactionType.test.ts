import { TransactionType } from '@metamask/keyring-api';
import { describe, expect, it } from 'vitest';
import { MPTokenAuthorizeFlags } from 'xrpl';

import { KnownCaip2ChainId } from '../../api';
import { Transaction } from '../../services/transaction';
import {
  isSameCurrencyPayment,
  resolveSignTransactionType,
} from './resolveSignTransactionType';

const scope = KnownCaip2ChainId.Mainnet;
const account = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const destination = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
const issuer = 'rN7n7otQDd6FczFgLdlqtyMVea4Qrahag2';

describe('resolveSignTransactionType', () => {
  it('classifies a native Payment as Send', () => {
    const transaction = new Transaction(
      {
        TransactionType: 'Payment',
        Account: account,
        Destination: destination,
        Amount: '1000000',
        Fee: '12',
        Sequence: 1,
      },
      scope,
    );

    expect(resolveSignTransactionType(transaction)).toBe(TransactionType.Send);
  });

  it('classifies an IOU Payment without SendMax as Send', () => {
    const transaction = new Transaction(
      {
        TransactionType: 'Payment',
        Account: account,
        Destination: destination,
        Amount: { currency: 'USD', issuer, value: '10' },
        Fee: '12',
        Sequence: 1,
      },
      scope,
    );

    expect(resolveSignTransactionType(transaction)).toBe(TransactionType.Send);
  });

  it('classifies a same-currency Payment with SendMax as Send', () => {
    const transaction = new Transaction(
      {
        TransactionType: 'Payment',
        Account: account,
        Destination: destination,
        Amount: { currency: 'USD', issuer, value: '10' },
        SendMax: { currency: 'USD', issuer, value: '10.1' },
        Fee: '12',
        Sequence: 1,
      },
      scope,
    );

    expect(resolveSignTransactionType(transaction)).toBe(TransactionType.Send);
  });

  it('classifies a cross-currency Payment as Unknown until Swap is confirmed', () => {
    const transaction = new Transaction(
      {
        TransactionType: 'Payment',
        Account: account,
        Destination: account,
        Amount: { currency: 'USD', issuer, value: '10' },
        SendMax: '5000000',
        Fee: '12',
        Sequence: 1,
      },
      scope,
    );

    expect(resolveSignTransactionType(transaction)).toBe(
      TransactionType.Unknown,
    );
  });

  it('classifies TrustSet opt-in as TokenApprove', () => {
    const transaction = new Transaction(
      {
        TransactionType: 'TrustSet',
        Account: account,
        LimitAmount: { currency: 'USD', issuer, value: '100' },
        Fee: '12',
        Sequence: 1,
      },
      scope,
    );

    expect(resolveSignTransactionType(transaction)).toBe(
      TransactionType.TokenApprove,
    );
  });

  it('classifies TrustSet opt-out as TokenDisapprove', () => {
    const transaction = new Transaction(
      {
        TransactionType: 'TrustSet',
        Account: account,
        LimitAmount: { currency: 'USD', issuer, value: '0' },
        Fee: '12',
        Sequence: 1,
      },
      scope,
    );

    expect(resolveSignTransactionType(transaction)).toBe(
      TransactionType.TokenDisapprove,
    );
  });

  it('classifies MPTokenAuthorize as TokenApprove', () => {
    const transaction = new Transaction(
      {
        TransactionType: 'MPTokenAuthorize',
        Account: account,
        MPTokenIssuanceID: 'a'.repeat(48),
        Fee: '12',
        Sequence: 1,
      },
      scope,
    );

    expect(resolveSignTransactionType(transaction)).toBe(
      TransactionType.TokenApprove,
    );
  });

  it('classifies MPTokenAuthorize unauthorize as TokenDisapprove', () => {
    const transaction = new Transaction(
      {
        TransactionType: 'MPTokenAuthorize',
        Account: account,
        MPTokenIssuanceID: 'a'.repeat(48),
        Flags: MPTokenAuthorizeFlags.tfMPTUnauthorize,
        Fee: '12',
        Sequence: 1,
      },
      scope,
    );

    expect(resolveSignTransactionType(transaction)).toBe(
      TransactionType.TokenDisapprove,
    );
  });

  it('classifies unsupported transaction types as Unknown', () => {
    const transaction = new Transaction(
      {
        TransactionType: 'AccountSet',
        Account: account,
        Fee: '12',
        Sequence: 1,
      },
      scope,
    );

    expect(resolveSignTransactionType(transaction)).toBe(
      TransactionType.Unknown,
    );
  });
});

describe('isSameCurrencyPayment', () => {
  it('treats missing SendMax as same currency', () => {
    expect(
      isSameCurrencyPayment({
        TransactionType: 'Payment',
        Account: account,
        Destination: destination,
        Amount: '1',
      }),
    ).toBe(true);
  });

  it('detects different SendMax and Amount assets', () => {
    expect(
      isSameCurrencyPayment({
        TransactionType: 'Payment',
        Account: account,
        Destination: destination,
        Amount: { currency: 'USD', issuer, value: '1' },
        SendMax: '1',
      }),
    ).toBe(false);
  });
});
