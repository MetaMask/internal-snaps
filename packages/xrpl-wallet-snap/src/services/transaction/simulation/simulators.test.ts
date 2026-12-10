import { BigNumber } from 'bignumber.js';
import type { MPTokenAuthorize, Payment, TrustSet } from 'xrpl';
import { MPTokenAuthorizeFlags, PaymentFlags } from 'xrpl';

import { KnownCaip2ChainId } from '../../../api';
import { toCaip19IouAssetId, toCaip19MptAssetId } from '../../../utils';
import { MptHolderStatus } from '../../on-chain-account';
import {
  InsufficientBalanceException,
  InsufficientBalanceToCoverBaseReserveException,
  InvalidAmountForCreateAccountException,
  InvalidAssetForCreateAccountException,
  MptHoldingNotFoundException,
  RemoveMptWithNonZeroBalanceException,
  RequiresDestinationTagException,
  TransactionValidationException,
  TrustlineExceedLimitException,
  TrustlineFrozenException,
  TrustlineNotAuthorizedException,
  TrustlineNotFoundException,
} from '../exceptions';
import type { AccountState, LineState, SimulationContext } from './api';
import {
  MPTokenAuthorizeSimulator,
  PaymentSimulator,
  TrustSetSimulator,
} from './simulators';

const holder = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const issuer = 'rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY';
const assetId = toCaip19IouAssetId(KnownCaip2ChainId.Mainnet, 'USD', issuer);
const mptIssuanceId = '05FAA0DF561E39FA605779B829BB5974E82B40AF173D6AF3';
const mptAssetId = toCaip19MptAssetId(KnownCaip2ChainId.Mainnet, mptIssuanceId);
/** 1% transfer fee. */
const TRANSFER_RATE_1_PERCENT = 1_010_000_000;

function account(
  balance: string,
  freeze = false,
  globalFreeze = false,
  requireAuthorization = false,
  /**
   * Issuer authorization on the holder's line. Pass `null` to omit the field
   * (as `account_lines` does when unauthorized). Default params cannot express
   * that with `undefined`.
   */
  peerAuthorized: boolean | null = true,
  transferRate = 0,
  freezePeer = false,
): AccountState {
  return {
    nativeRawBalance: new BigNumber('10000000'),
    ownerCount: 1,
    sponsoringAccountCount: 0,
    sponsoringOwnerCount: 0,
    sponsoredOwnerCount: 0,
    paysOwnBaseReserve: true,
    requireDestTag: false,
    globalFreeze,
    requireAuthorization,
    transferRate,
    trustlines: new Map([
      [
        assetId,
        {
          balance: new BigNumber(balance),
          limit: new BigNumber('100'),
          peerAuthorized: peerAuthorized ?? undefined,
          freeze,
          freezePeer,
        },
      ],
    ]),
    mptokens: new Map(),
  };
}

function context(
  issuerLines = false,
  holderFreeze = false,
  issuerGlobalFreeze = false,
  issuerRequireAuthorization = false,
  holderPeerAuthorized: boolean | null = true,
  holderFreezePeer = false,
): SimulationContext {
  const issuerAccount = account(
    '0',
    false,
    issuerGlobalFreeze,
    issuerRequireAuthorization,
  );
  if (!issuerLines) {
    issuerAccount.trustlines = new Map();
  }
  return {
    scope: KnownCaip2ChainId.Mainnet,
    state: {
      accounts: new Map([
        [
          holder,
          account(
            '5',
            holderFreeze,
            false,
            false,
            holderPeerAuthorized,
            0,
            holderFreezePeer,
          ),
        ],
        [issuer, issuerAccount],
      ]),
    },
  };
}

function requireAccount(
  ctx: SimulationContext,
  accountId: string,
): AccountState {
  const state = ctx.state.accounts.get(accountId);
  if (state === undefined) {
    throw new Error(`Missing account ${accountId}`);
  }
  return state;
}

function requireLine(state: AccountState): LineState {
  const line = state.trustlines.get(assetId);
  if (line === undefined) {
    throw new Error(`Missing trust line ${assetId}`);
  }
  return line;
}

function redeem(): Payment {
  return {
    TransactionType: 'Payment',
    Account: holder,
    Destination: issuer,
    Amount: { currency: 'USD', issuer, value: '1.5' },
    Fee: '12',
    Sequence: 1,
  };
}

describe('PaymentSimulator IOU', () => {
  const simulator = new PaymentSimulator();

  it('redeems a balance to the issuer without a trust line on the issuer', () => {
    const ctx = context();

    expect(() => simulator.validate(ctx, redeem())).not.toThrow();
    simulator.apply(ctx, redeem());

    const balance = ctx.state.accounts
      .get(holder)
      ?.trustlines.get(assetId)?.balance;
    expect(balance?.toString()).toBe('3.5');
  });

  it('still requires the holder trust line when paying the issuer', () => {
    const ctx = context();
    ctx.state.accounts.get(holder)?.trustlines.clear();

    expect(() => simulator.validate(ctx, redeem())).toThrow(
      TrustlineNotFoundException,
    );
  });

  it('rejects a payment between holders when the issuer has a global freeze', () => {
    const peer = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
    const ctx = context(true, false, true);
    ctx.state.accounts.set(peer, account('0'));
    const payment: Payment = {
      ...redeem(),
      Destination: peer,
    };

    expect(() => simulator.validate(ctx, payment)).toThrow(
      TrustlineFrozenException,
    );
  });

  it('rejects holder-to-holder payments when the issuer was not preloaded', () => {
    const peer = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
    const ctx = context(true);
    ctx.state.accounts.delete(issuer);
    ctx.state.accounts.set(peer, account('0'));
    const payment: Payment = {
      ...redeem(),
      Destination: peer,
    };

    expect(() => simulator.validate(ctx, payment)).toThrow(
      TransactionValidationException,
    );
  });

  it('allows a redeem to the issuer during a global freeze', () => {
    const ctx = context(false, false, true);

    expect(() => simulator.validate(ctx, redeem())).not.toThrow();
  });

  it('allows a redeem to the issuer when the holder froze the trust line', () => {
    const ctx = context(false, true);

    expect(() => simulator.validate(ctx, redeem())).not.toThrow();
  });

  it('allows a redeem to the issuer when the issuer froze the trust line', () => {
    const ctx = context(false, false, false, false, true, true);

    expect(() => simulator.validate(ctx, redeem())).not.toThrow();
  });

  it('allows an issuer payout when the holder line is frozen', () => {
    const ctx = context(false, true);
    const payment: Payment = {
      TransactionType: 'Payment',
      Account: issuer,
      Destination: holder,
      Amount: { currency: 'USD', issuer, value: '1' },
      Fee: '12',
      Sequence: 1,
    };

    expect(() => simulator.validate(ctx, payment)).not.toThrow();
  });

  it('rejects a holder-to-holder payment when a party line is frozen', () => {
    const peer = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
    const ctx = context(true, true);
    ctx.state.accounts.set(peer, account('0'));
    const payment: Payment = {
      ...redeem(),
      Destination: peer,
    };

    expect(() => simulator.validate(ctx, payment)).toThrow(
      TrustlineFrozenException,
    );
  });

  it('allows a direct payment when both lines have No Ripple set', () => {
    const peer = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
    const ctx = context(true);
    ctx.state.accounts.set(peer, account('0'));
    const payment: Payment = {
      ...redeem(),
      Destination: peer,
    };

    expect(() => simulator.validate(ctx, payment)).not.toThrow();
  });

  it('skips destination-tag checks when RequiresDestinationTagException is listed', () => {
    const peer = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
    const ctx = context(true);
    const peerState = account('0');
    peerState.requireDestTag = true;
    ctx.state.accounts.set(peer, peerState);
    ctx.skipExceptions = [RequiresDestinationTagException];
    const payment: Payment = {
      ...redeem(),
      Destination: peer,
      Amount: { currency: 'USD', issuer, value: '1' },
    };

    expect(() => simulator.validate(ctx, payment)).not.toThrow();
  });

  it('skips trust-line limit checks when TrustlineExceedLimitException is listed', () => {
    const peer = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
    const ctx = context(true);
    ctx.state.accounts.set(peer, account('99'));
    ctx.skipExceptions = [TrustlineExceedLimitException];
    const payment: Payment = {
      ...redeem(),
      Destination: peer,
      Amount: { currency: 'USD', issuer, value: '5' },
    };

    expect(() => simulator.validate(ctx, payment)).not.toThrow();
  });

  it('still throws destination-tag errors when skipExceptions does not include them', () => {
    const peer = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
    const ctx = context(true);
    const peerState = account('0');
    peerState.requireDestTag = true;
    ctx.state.accounts.set(peer, peerState);
    ctx.skipExceptions = [TrustlineExceedLimitException];
    const payment: Payment = {
      ...redeem(),
      Destination: peer,
      Amount: { currency: 'USD', issuer, value: '1' },
    };

    expect(() => simulator.validate(ctx, payment)).toThrow(
      RequiresDestinationTagException,
    );
  });

  it('rejects an issuer payout when RequireAuth is set and peer_authorized is omitted', () => {
    const ctx = context(false, false, false, true, null);
    const payment: Payment = {
      TransactionType: 'Payment',
      Account: issuer,
      Destination: holder,
      Amount: { currency: 'USD', issuer, value: '1' },
      Fee: '12',
      Sequence: 1,
    };

    expect(() => simulator.validate(ctx, payment)).toThrow(
      TrustlineNotAuthorizedException,
    );
  });

  it('rejects an issuer payout when RequireAuth is set and peerAuthorized is false', () => {
    const ctx = context(false, false, false, true, false);
    const payment: Payment = {
      TransactionType: 'Payment',
      Account: issuer,
      Destination: holder,
      Amount: { currency: 'USD', issuer, value: '1' },
      Fee: '12',
      Sequence: 1,
    };

    expect(() => simulator.validate(ctx, payment)).toThrow(
      TrustlineNotAuthorizedException,
    );
  });

  it('allows an issuer payout when RequireAuth is set and the holder is authorized', () => {
    const ctx = context(false, false, false, true, true);
    const payment: Payment = {
      TransactionType: 'Payment',
      Account: issuer,
      Destination: holder,
      Amount: { currency: 'USD', issuer, value: '1' },
      Fee: '12',
      Sequence: 1,
    };

    expect(() => simulator.validate(ctx, payment)).not.toThrow();
  });

  it('allows a payment when peer_authorized is omitted and the issuer does not require auth', () => {
    const peer = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
    const ctx = context(true, false, false, false, null);
    ctx.state.accounts.set(peer, account('0', false, false, false, null));
    const payment: Payment = {
      ...redeem(),
      Destination: peer,
      Amount: { currency: 'USD', issuer, value: '1' },
    };

    expect(() => simulator.validate(ctx, payment)).not.toThrow();
  });

  it('rejects a holder-to-holder payment that cannot cover a 1% transfer fee', () => {
    const peer = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
    const ctx = context(true);
    requireAccount(ctx, issuer).transferRate = TRANSFER_RATE_1_PERCENT;
    ctx.state.accounts.set(peer, account('0'));
    // Holder has exactly 5; delivering 5 costs 5.05 with a 1% fee.
    const payment: Payment = {
      ...redeem(),
      Destination: peer,
      Amount: { currency: 'USD', issuer, value: '5' },
    };

    expect(() => simulator.validate(ctx, payment)).toThrow(
      InsufficientBalanceException,
    );
  });

  it('enforces the implicit and explicit IOU SendMax including the issuer transfer fee', () => {
    const peer = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
    const ctx = context(true);
    requireAccount(ctx, issuer).transferRate = TRANSFER_RATE_1_PERCENT;
    ctx.state.accounts.set(peer, account('0'));
    const amount = { currency: 'USD', issuer, value: '4' };
    const payment: Payment = { ...redeem(), Destination: peer, Amount: amount };

    expect(() => simulator.validate(ctx, payment)).toThrow(
      TransactionValidationException,
    );
    expect(() =>
      simulator.validate(ctx, { ...payment, SendMax: amount }),
    ).toThrow(TransactionValidationException);
    expect(() =>
      simulator.validate(ctx, {
        ...payment,
        SendMax: { ...amount, value: '4.04' },
      }),
    ).not.toThrow();
  });

  it('debits the transfer fee on holder-to-holder apply and credits the delivery amount', () => {
    const peer = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
    const ctx = context(true);
    requireAccount(ctx, issuer).transferRate = TRANSFER_RATE_1_PERCENT;
    ctx.state.accounts.set(peer, account('0'));
    requireLine(requireAccount(ctx, holder)).balance = new BigNumber('10');
    const payment: Payment = {
      ...redeem(),
      Destination: peer,
      Amount: { currency: 'USD', issuer, value: '5' },
      SendMax: { currency: 'USD', issuer, value: '5.05' },
    };

    expect(() => simulator.validate(ctx, payment)).not.toThrow();
    simulator.apply(ctx, payment);

    expect(
      ctx.state.accounts
        .get(holder)
        ?.trustlines.get(assetId)
        ?.balance.toString(),
    ).toBe('4.95');
    expect(
      ctx.state.accounts.get(peer)?.trustlines.get(assetId)?.balance.toString(),
    ).toBe('5');
  });

  it('does not charge a transfer fee when redeeming to the issuer', () => {
    const ctx = context(false);
    requireAccount(ctx, issuer).transferRate = TRANSFER_RATE_1_PERCENT;
    const payment = redeem();

    expect(() => simulator.validate(ctx, payment)).not.toThrow();
    simulator.apply(ctx, payment);

    expect(
      ctx.state.accounts
        .get(holder)
        ?.trustlines.get(assetId)
        ?.balance.toString(),
    ).toBe('3.5');
  });
});

describe('PaymentSimulator path payments', () => {
  const simulator = new PaymentSimulator();
  const peer = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
  const xrpDelivery: Payment = {
    ...redeem(),
    Destination: peer,
    Amount: '1000000',
    SendMax: { currency: 'USD', issuer, value: '2' },
  };

  it('creates an unfunded destination with a non-partial XRP delivery at the base reserve', () => {
    const ctx = context();

    expect(() => simulator.validate(ctx, xrpDelivery)).not.toThrow();
    expect(ctx.state.accounts.has(peer)).toBe(false);
    simulator.apply(ctx, xrpDelivery);

    expect(requireAccount(ctx, peer).nativeRawBalance.toFixed()).toBe(
      '1000000',
    );
    expect(requireLine(requireAccount(ctx, holder)).balance.toFixed()).toBe(
      '3',
    );
  });

  it.each([
    [{ Amount: '999999' }, InvalidAmountForCreateAccountException],
    [
      { Flags: PaymentFlags.tfPartialPayment, DeliverMin: '1000000' },
      TransactionValidationException,
    ],
    [
      { Amount: { currency: 'USD', issuer, value: '1' }, SendMax: '1000000' },
      InvalidAssetForCreateAccountException,
    ],
  ] as const)('rejects an unfunded destination for %j', (overrides, error) => {
    expect(() =>
      simulator.validate(context(), { ...xrpDelivery, ...overrides }),
    ).toThrow(error);
  });

  it('checks and credits the delivery floor for a partial IOU payment', () => {
    const ctx = context();
    const receiver = account('95');
    ctx.state.accounts.set(peer, receiver);
    const amount = { currency: 'USD', issuer, value: '10' };
    const payment: Payment = {
      ...redeem(),
      Destination: peer,
      Amount: amount,
      SendMax: '1000000',
    };
    const partial: Payment = {
      ...payment,
      Flags: PaymentFlags.tfPartialPayment,
      DeliverMin: { ...amount, value: '4' },
    };

    expect(() => simulator.validate(ctx, payment)).toThrow(
      TrustlineExceedLimitException,
    );
    expect(() =>
      simulator.validate(ctx, { ...payment, DeliverMin: partial.DeliverMin }),
    ).toThrow(TransactionValidationException);
    expect(() =>
      simulator.validate(ctx, {
        ...partial,
        DeliverMin: { ...amount, value: '6' },
      }),
    ).toThrow(TrustlineExceedLimitException);
    expect(() => simulator.validate(ctx, partial)).not.toThrow();
    simulator.apply(ctx, partial);
    expect(requireLine(receiver).balance.toFixed()).toBe('99');
  });
});

describe('TrustSetSimulator', () => {
  const simulator = new TrustSetSimulator();

  function trustSet(value: string): TrustSet {
    return {
      TransactionType: 'TrustSet',
      Account: holder,
      Fee: '12',
      Sequence: 1,
      LimitAmount: {
        currency: 'USD',
        issuer,
        value,
      },
    };
  }

  it('marks a newly created trust line as unauthorized until the issuer authorizes', () => {
    const holderState = account('0');
    holderState.trustlines = new Map();
    holderState.ownerCount = 0;
    const ctx: SimulationContext = {
      scope: KnownCaip2ChainId.Mainnet,
      state: {
        accounts: new Map([[holder, holderState]]),
      },
    };

    expect(() => simulator.validate(ctx, trustSet('100'))).not.toThrow();
    simulator.apply(ctx, trustSet('100'));

    expect(
      ctx.state.accounts.get(holder)?.trustlines.get(assetId)?.peerAuthorized,
    ).toBe(false);
  });
});

describe('MPTokenAuthorizeSimulator', () => {
  const simulator = new MPTokenAuthorizeSimulator();

  function mptContext(withHolding = false, balance = '0'): SimulationContext {
    const holderState = account('0');
    holderState.trustlines = new Map();
    holderState.ownerCount = withHolding ? 1 : 0;
    if (withHolding) {
      holderState.mptokens.set(mptAssetId, {
        balance: new BigNumber(balance),
        mptAmount: new BigNumber(balance),
        lockedAmount: new BigNumber(0),
        mptAuthorized: MptHolderStatus.HolderOptedIn,
      });
    }
    return {
      scope: KnownCaip2ChainId.Mainnet,
      state: {
        accounts: new Map([[holder, holderState]]),
      },
    };
  }

  function authorizeTx(unauthorize = false): MPTokenAuthorize {
    return {
      TransactionType: 'MPTokenAuthorize',
      Account: holder,
      MPTokenIssuanceID: mptIssuanceId,
      Fee: '12',
      Sequence: 1,
      ...(unauthorize ? { Flags: MPTokenAuthorizeFlags.tfMPTUnauthorize } : {}),
    };
  }

  it('creates an MPT holding and locks an owner reserve on authorize', () => {
    const ctx = mptContext(false);

    expect(() => simulator.validate(ctx, authorizeTx())).not.toThrow();
    simulator.apply(ctx, authorizeTx());

    const holderState = ctx.state.accounts.get(holder);
    expect(holderState?.mptokens.get(mptAssetId)).toMatchObject({
      mptAuthorized: MptHolderStatus.HolderOptedIn,
    });
    expect(holderState?.ownerCount).toBe(1);
  });

  it('treats Inactive watched rows as missing and opts in on authorize', () => {
    const ctx = mptContext(false);
    const holderState = ctx.state.accounts.get(holder) as NonNullable<
      ReturnType<typeof ctx.state.accounts.get>
    >;
    holderState.mptokens.set(mptAssetId, {
      balance: new BigNumber(0),
      mptAmount: new BigNumber(0),
      lockedAmount: new BigNumber(0),
      mptAuthorized: MptHolderStatus.Inactive,
    });

    expect(() => simulator.validate(ctx, authorizeTx())).not.toThrow();
    simulator.apply(ctx, authorizeTx());

    expect(holderState.mptokens.get(mptAssetId)).toMatchObject({
      mptAuthorized: MptHolderStatus.HolderOptedIn,
    });
    expect(holderState.ownerCount).toBe(1);
  });

  it('rejects unauthorize when only an Inactive watched row exists', () => {
    const ctx = mptContext(false);
    const holderState = ctx.state.accounts.get(holder) as NonNullable<
      ReturnType<typeof ctx.state.accounts.get>
    >;
    holderState.mptokens.set(mptAssetId, {
      balance: new BigNumber(0),
      mptAmount: new BigNumber(0),
      lockedAmount: new BigNumber(0),
      mptAuthorized: MptHolderStatus.Inactive,
    });

    expect(() => simulator.validate(ctx, authorizeTx(true))).toThrow(
      MptHoldingNotFoundException,
    );
  });

  it('is a no-op apply when the holding already exists', () => {
    const ctx = mptContext(true);
    const before = ctx.state.accounts.get(holder)?.ownerCount;

    expect(() => simulator.validate(ctx, authorizeTx())).not.toThrow();
    simulator.apply(ctx, authorizeTx());

    expect(ctx.state.accounts.get(holder)?.ownerCount).toStrictEqual(before);
  });

  it('rejects authorize when spendable XRP cannot cover the owner reserve', () => {
    const ctx = mptContext(false);
    const holderState = ctx.state.accounts.get(holder) as NonNullable<
      ReturnType<typeof ctx.state.accounts.get>
    >;
    holderState.nativeRawBalance = new BigNumber('1000000');
    holderState.ownerCount = 0;

    expect(() => simulator.validate(ctx, authorizeTx())).toThrow(
      InsufficientBalanceToCoverBaseReserveException,
    );
  });

  it('rejects unauthorize when spendable is zero but mptAmount remains', () => {
    const ctx = mptContext(true, '0');
    const holderState = ctx.state.accounts.get(holder) as NonNullable<
      ReturnType<typeof ctx.state.accounts.get>
    >;
    holderState.mptokens.set(mptAssetId, {
      balance: new BigNumber(0),
      mptAmount: new BigNumber('1500000'),
      lockedAmount: new BigNumber('500000'),
      mptAuthorized: MptHolderStatus.HolderOptedIn,
    });

    expect(() => simulator.validate(ctx, authorizeTx(true))).toThrow(
      RemoveMptWithNonZeroBalanceException,
    );
  });

  it('removes a zero-balance holding on unauthorize', () => {
    const ctx = mptContext(true, '0');

    expect(() => simulator.validate(ctx, authorizeTx(true))).not.toThrow();
    simulator.apply(ctx, authorizeTx(true));

    expect(ctx.state.accounts.get(holder)?.mptokens.has(mptAssetId)).toBe(
      false,
    );
    expect(ctx.state.accounts.get(holder)?.ownerCount).toBe(0);
  });

  it('rejects unauthorize when the holding is missing', () => {
    const ctx = mptContext(false);

    expect(() => simulator.validate(ctx, authorizeTx(true))).toThrow(
      MptHoldingNotFoundException,
    );
  });

  it('rejects unauthorize when the holding has a non-zero balance', () => {
    const ctx = mptContext(true, '5');

    expect(() => simulator.validate(ctx, authorizeTx(true))).toThrow(
      RemoveMptWithNonZeroBalanceException,
    );
  });
});
