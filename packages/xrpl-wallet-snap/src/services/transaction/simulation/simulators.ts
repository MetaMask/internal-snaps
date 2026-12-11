import { BigNumber } from 'bignumber.js';
import type { MPTokenAuthorize, Payment, TrustSet } from 'xrpl';
import {
  convertTxFlagsToNumber,
  MPTokenAuthorizeFlags,
  PaymentFlags,
} from 'xrpl';

import type {
  KnownCaip19IouAssetId,
  KnownCaip19MptAssetId,
} from '../../../api';
import {
  BASE_RESERVE_DROPS,
  DROPS_PER_XRP,
  XRP_PER_BASE_RESERVE_ACCOUNT,
} from '../../../constants';
import {
  getSlip44AssetId,
  toCaip19IouAssetId,
  toCaip19MptAssetId,
} from '../../../utils';
import { MptHolderStatus } from '../../on-chain-account';
import { IouPaymentStruct, NativePaymentStruct } from '../api';
import {
  InsufficientBalanceException,
  InsufficientBalanceToCoverBaseReserveException,
  InvalidAmountForCreateAccountException,
  InvalidAssetForCreateAccountException,
  MptHoldingNotFoundException,
  RemoveMptWithNonZeroBalanceException,
  RemoveTrustlineWithNonZeroBalanceException,
  RequiresDestinationTagException,
  TransactionValidationException,
  TrustlineExceedLimitException,
  TrustlineFrozenException,
  TrustlineNotAuthorizedException,
  TrustlineNotFoundException,
  UnsupportedTransactionTypeException,
} from '../exceptions';
import { assertDestinationTagIfNeeded, isIouPaymentAmt } from '../utils';
import { PaymentType } from './api';
import type {
  AccountState,
  LineState,
  MptState,
  SimulationContext,
  SimulationState,
  TypedTransactionSimulator,
} from './api';
import {
  createdAccount,
  getAccount,
  getIouPaymentDebit,
  getSpendable,
  maxDeliverableUnderTransferRate,
  shouldSkipValidationException,
} from './utils';

const ACCOUNT_RESERVE_DROPS = new BigNumber(
  XRP_PER_BASE_RESERVE_ACCOUNT,
).multipliedBy(DROPS_PER_XRP);

const OWNER_RESERVE_DROPS = new BigNumber(BASE_RESERVE_DROPS);

type SimulatedPaymentAmount =
  | {
      kind: typeof PaymentType.Native;
      amount: BigNumber;
      assetId: ReturnType<typeof getSlip44AssetId>;
    }
  | {
      kind: typeof PaymentType.Iou;
      amount: BigNumber;
      assetId: KnownCaip19IouAssetId;
      issuer: string;
    };

/**
 * Validates and applies a `Payment`, including native and IOU amounts.
 */
export class PaymentSimulator implements TypedTransactionSimulator<Payment> {
  /**
   * Checks the destination tag and balances.
   *
   * Deposit authorization is checked before simulation starts.
   *
   * @param ctx - Accounts and chain id.
   * @param transaction - Payment JSON.
   */
  validate(ctx: SimulationContext, transaction: Payment): void {
    const sender = getAccount(ctx.state, transaction.Account);
    const destination = transaction.Destination;
    const destinationState = ctx.state.accounts.get(destination);

    if (
      transaction.Account !== destination &&
      !shouldSkipValidationException(
        ctx.skipExceptions,
        RequiresDestinationTagException,
      )
    ) {
      assertDestinationTagIfNeeded(
        transaction.DestinationTag,
        destination,
        destinationState?.requireDestTag === true,
      );
    }

    if (this.#applyPathPayment(ctx, transaction, false)) {
      return;
    }

    const payment = this.#paymentAmount(ctx, transaction.Amount);
    if (payment.kind === PaymentType.Native) {
      this.#validateNative({
        sender,
        destinationState,
        amount: payment.amount,
      });
      return;
    }

    if (destinationState === undefined) {
      throw new InvalidAssetForCreateAccountException(payment.assetId);
    }

    if (payment.kind === PaymentType.Iou) {
      this.#validateIou({
        sender,
        senderId: transaction.Account,
        destinationState,
        destination,
        assetId: payment.assetId,
        amount: payment.amount,
        sendMax: isIouPaymentAmt(transaction.SendMax)
          ? new BigNumber(transaction.SendMax.value)
          : payment.amount,
        issuer: payment.issuer,
        issuerState: ctx.state.accounts.get(payment.issuer),
        skipExceptions: ctx.skipExceptions,
      });
    }
  }

  /**
   * Moves the payment amount onto the snapshot.
   *
   * @param ctx - Accounts to update.
   * @param transaction - Payment JSON that already passed {@link validate}.
   */
  apply(ctx: SimulationContext, transaction: Payment): void {
    if (this.#applyPathPayment(ctx, transaction, true)) {
      return;
    }

    const sender = getAccount(ctx.state, transaction.Account);
    const destination = transaction.Destination;
    const payment = this.#paymentAmount(ctx, transaction.Amount);

    if (payment.kind === PaymentType.Native) {
      this.#applyNative({
        state: ctx.state,
        sender,
        destination,
        amount: payment.amount,
      });
    } else if (payment.kind === PaymentType.Iou) {
      this.#applyIou({
        state: ctx.state,
        sender,
        senderId: transaction.Account,
        destination,
        assetId: payment.assetId,
        amount: payment.amount,
        issuer: payment.issuer,
      });
    } else {
      throw new UnsupportedTransactionTypeException('MPT Payment');
    }
  }

  /**
   * Checks path-payment bounds without attempting to price the route.
   *
   * @param ctx - Simulation snapshot and scope.
   * @param transaction - Payment to check.
   * @param apply - Whether to apply conservative spend and delivery bounds.
   * @returns True when handled as a path payment.
   */
  #applyPathPayment(
    ctx: SimulationContext,
    transaction: Payment,
    apply: boolean,
  ): boolean {
    const { Account, Destination, SendMax, DeliverMin, Paths } = transaction;
    const flags = convertTxFlagsToNumber(transaction);
    // eslint-disable-next-line no-bitwise -- XRPL flags are a protocol bitmask.
    const partial = (flags & PaymentFlags.tfPartialPayment) !== 0;
    if (SendMax === undefined && Paths === undefined && !partial) {
      return false;
    }
    const delivery = this.#paymentAmount(ctx, transaction.Amount);
    const source = this.#paymentAmount(ctx, SendMax ?? transaction.Amount);
    const sourceAssetId = source.assetId;
    if (Paths === undefined && !partial && sourceAssetId === delivery.assetId) {
      return false;
    }

    const minimum =
      DeliverMin === undefined
        ? undefined
        : this.#paymentAmount(ctx, DeliverMin);
    this.#validatePathPaymentBounds(
      source,
      delivery,
      minimum,
      partial,
      SendMax !== undefined,
    );
    const sender = getAccount(ctx.state, Account);
    const receiver = ctx.state.accounts.get(Destination);
    if (receiver === undefined) {
      this.#validatePathPaymentAccountCreation(delivery, partial);
    }

    const sourceLine =
      source.kind === PaymentType.Iou && Account !== source.issuer
        ? this.#pathPaymentTrustline(ctx, sender, Account, source)
        : undefined;
    const balance =
      source.kind === PaymentType.Native
        ? getSpendable(sender)
        : sourceLine?.balance;
    if (balance?.isLessThan(source.amount)) {
      throw new InsufficientBalanceException(
        balance.toString(),
        source.amount.toString(),
        sourceAssetId,
      );
    }

    const proceeds = minimum?.amount ?? delivery.amount;
    const destinationLine = this.#checkPathPaymentDestination(
      ctx,
      receiver,
      Destination,
      delivery,
      proceeds,
    );

    // ponytail: use spend and delivery bounds for later legs; exact proceeds
    // and remaining trust-line capacity require ledger-backed simulation.
    if (!apply) {
      return true;
    }

    if (source.kind === PaymentType.Native) {
      sender.nativeRawBalance = sender.nativeRawBalance.minus(source.amount);
    } else if (sourceLine !== undefined) {
      sourceLine.balance = sourceLine.balance.minus(source.amount);
    }

    if (delivery.kind === PaymentType.Native) {
      this.#creditNative(ctx.state, Destination, proceeds);
    } else if (destinationLine !== undefined) {
      destinationLine.balance = destinationLine.balance.plus(proceeds);
    }
    return true;
  }

  #validatePathPaymentBounds(
    source: SimulatedPaymentAmount,
    delivery: SimulatedPaymentAmount,
    minimum: SimulatedPaymentAmount | undefined,
    partial: boolean,
    hasSendMax: boolean,
  ): void {
    if (
      !hasSendMax ||
      !source.amount.isGreaterThan(0) ||
      !delivery.amount.isGreaterThan(0) ||
      partial !== (minimum !== undefined) ||
      (minimum !== undefined &&
        (minimum.assetId !== delivery.assetId ||
          !minimum.amount.isGreaterThan(0) ||
          minimum.amount.isGreaterThan(delivery.amount)))
    ) {
      throw new TransactionValidationException(
        'Invalid XRPL path payment bounds',
      );
    }
  }

  #validatePathPaymentAccountCreation(
    delivery: SimulatedPaymentAmount,
    partial: boolean,
  ): void {
    if (delivery.kind !== PaymentType.Native) {
      throw new InvalidAssetForCreateAccountException(delivery.assetId);
    }
    if (partial) {
      throw new TransactionValidationException(
        'Partial XRPL payment cannot create an account',
      );
    }
    if (delivery.amount.isLessThan(ACCOUNT_RESERVE_DROPS)) {
      throw new InvalidAmountForCreateAccountException(
        delivery.amount.toFixed(0),
      );
    }
  }

  #checkPathPaymentDestination(
    ctx: SimulationContext,
    receiver: AccountState | undefined,
    destination: string,
    delivery: SimulatedPaymentAmount,
    proceeds: BigNumber,
  ): LineState | undefined {
    if (
      receiver === undefined ||
      delivery.kind !== PaymentType.Iou ||
      destination === delivery.issuer
    ) {
      return undefined;
    }
    const line = this.#pathPaymentTrustline(
      ctx,
      receiver,
      destination,
      delivery,
    );
    if (line.balance.plus(proceeds).isGreaterThan(line.limit)) {
      throw new TrustlineExceedLimitException(delivery.assetId);
    }
    return line;
  }

  #pathPaymentTrustline(
    ctx: SimulationContext,
    account: AccountState,
    address: string,
    { assetId, issuer }: { assetId: KnownCaip19IouAssetId; issuer: string },
  ): LineState {
    const issuerState = ctx.state.accounts.get(issuer);
    if (issuerState === undefined) {
      throw new TransactionValidationException(
        `Issuer ${issuer} could not be loaded for ${assetId}`,
      );
    }
    if (issuerState.globalFreeze) {
      throw new TrustlineFrozenException(assetId, issuer);
    }
    const line = account.trustlines.get(assetId);
    this.#assertTrustline(
      line,
      assetId,
      address,
      issuerState.requireAuthorization,
    );
    return line;
  }

  /**
   * Debits XRP from the sender and credits the destination (or creates it).
   *
   * @param params - Snapshot, sender, destination, and amount.
   * @param params.state - Simulation accounts.
   * @param params.sender - Sender simulation state.
   * @param params.destination - Destination classic address.
   * @param params.amount - Amount in drops.
   */
  #applyNative(params: {
    state: SimulationState;
    sender: AccountState;
    destination: string;
    amount: BigNumber;
  }): void {
    const { state, sender, destination, amount } = params;
    sender.nativeRawBalance = sender.nativeRawBalance.minus(amount);
    this.#creditNative(state, destination, amount);
  }

  #creditNative(
    state: SimulationState,
    destination: string,
    amount: BigNumber,
  ): void {
    const destinationState = state.accounts.get(destination);
    if (destinationState === undefined) {
      state.accounts.set(destination, createdAccount(amount));
      return;
    }
    destinationState.nativeRawBalance =
      destinationState.nativeRawBalance.plus(amount);
  }

  /**
   * Debits the sender trust line (with transfer fee when needed) and credits
   * the receiver. Redeem to issuer only debits; issuer payout only credits.
   *
   * @param params - Snapshot, parties, asset, and amount.
   * @param params.state - Simulation accounts.
   * @param params.sender - Sender simulation state.
   * @param params.senderId - Sender classic address.
   * @param params.destination - Destination classic address.
   * @param params.assetId - CAIP-19 IOU id.
   * @param params.amount - Delivered issued amount.
   * @param params.issuer - Issuer classic address.
   */
  #applyIou(params: {
    state: SimulationState;
    sender: AccountState;
    senderId: string;
    destination: string;
    assetId: KnownCaip19IouAssetId;
    amount: BigNumber;
    issuer: string;
  }): void {
    const { state, sender, senderId, destination, assetId, amount, issuer } =
      params;

    if (destination === issuer) {
      const senderLine = sender.trustlines.get(assetId);
      if (senderLine !== undefined) {
        senderLine.balance = senderLine.balance.minus(amount);
      }
      return;
    }

    const destinationState = state.accounts.get(destination);
    if (destinationState === undefined) {
      throw new InvalidAssetForCreateAccountException(assetId);
    }
    const receiverLine = destinationState.trustlines.get(assetId);
    if (receiverLine === undefined) {
      throw new TrustlineNotFoundException(assetId, destination);
    }
    // Issuer payouts create IOU without a sender trust line.
    if (senderId !== issuer) {
      const senderLine = sender.trustlines.get(assetId);
      if (senderLine === undefined) {
        throw new TrustlineNotFoundException(assetId, senderId);
      }
      const issuerState = state.accounts.get(issuer);
      const senderDebit = getIouPaymentDebit({
        amount,
        senderId,
        destination,
        issuer,
        transferRate: issuerState?.transferRate ?? 0,
      });
      senderLine.balance = senderLine.balance.minus(senderDebit);
    }
    receiverLine.balance = receiverLine.balance.plus(amount);
  }

  /**
   * Reads a native or IOU amount.
   *
   * @param ctx - Chain id used to build the IOU asset id.
   * @param amount - XRP drops or issued amount.
   * @returns The amount and its asset id.
   */
  #paymentAmount(
    ctx: SimulationContext,
    amount: Payment['Amount'],
  ): SimulatedPaymentAmount {
    if (NativePaymentStruct.is(amount)) {
      return {
        kind: PaymentType.Native,
        amount: new BigNumber(amount),
        assetId: getSlip44AssetId(ctx.scope),
      };
    } else if (IouPaymentStruct.is(amount)) {
      return {
        kind: PaymentType.Iou,
        amount: new BigNumber(amount.value),
        assetId: toCaip19IouAssetId(ctx.scope, amount.currency, amount.issuer),
        issuer: amount.issuer,
      };
    }
    throw new UnsupportedTransactionTypeException('MPT Payment');
  }

  /**
   * Checks a native payment against spendable XRP and the account reserve.
   *
   * @param params - Sender, destination, and amount.
   * @param params.sender - Sender simulation state.
   * @param params.destinationState - Destination state, or `undefined` when unfunded.
   * @param params.amount - Amount in drops.
   */
  #validateNative(params: {
    sender: AccountState;
    destinationState: AccountState | undefined;
    amount: BigNumber;
  }): void {
    const { sender, destinationState, amount } = params;
    const spendable = getSpendable(sender);
    if (spendable.isLessThan(amount)) {
      throw new InsufficientBalanceException(
        spendable.toFixed(0),
        amount.toFixed(0),
      );
    }
    if (
      destinationState === undefined &&
      amount.isLessThan(ACCOUNT_RESERVE_DROPS)
    ) {
      throw new InvalidAmountForCreateAccountException(amount.toFixed(0));
    }
  }

  /**
   * Checks both sides of an IOU payment.
   *
   * @param params - Sender, receiver, asset, and amount.
   * @param params.sender - Sender simulation state.
   * @param params.senderId - Sender classic address.
   * @param params.destinationState - Receiver simulation state.
   * @param params.destination - Receiver classic address.
   * @param params.assetId - CAIP-19 IOU id.
   * @param params.amount - Issued amount.
   * @param params.sendMax - Explicit source cap, or the delivery amount if omitted.
   * @param params.issuer - Issuer classic address.
   * @param params.issuerState - Issuer snapshot, when that account was loaded.
   */
  #validateIou(params: {
    sender: AccountState;
    senderId: string;
    destinationState: AccountState;
    destination: string;
    assetId: KnownCaip19IouAssetId;
    amount: BigNumber;
    issuer: string;
    issuerState: AccountState | undefined;
    sendMax: BigNumber;
    skipExceptions: SimulationContext['skipExceptions'];
  }): void {
    const {
      sender,
      senderId,
      destinationState,
      destination,
      assetId,
      amount,
      issuer,
      issuerState,
      sendMax,
      skipExceptions,
    } = params;
    const senderLine = sender.trustlines.get(assetId);
    const receiverLine = destinationState.trustlines.get(assetId);

    this.#assertIssuerNotGloballyFrozen({
      issuerState,
      senderId,
      destination,
      assetId,
      issuer,
    });

    // account_lines leaves out peer_authorized when it is false. Only check
    // authorization when the issuer has lsfRequireAuth; otherwise omit is normal.
    const issuerRequiresAuth = issuerState?.requireAuthorization === true;
    // Individual / peer freeze still allows direct payments with the issuer
    // (redeem or issuer payout). Holder-to-holder payments remain blocked.
    const isDirectWithIssuer = senderId === issuer || destination === issuer;
    const transferRate = issuerState?.transferRate ?? 0;
    const senderDebit = getIouPaymentDebit({
      amount,
      senderId,
      destination,
      issuer,
      transferRate,
    });

    // Issuer → holder payout: the issuer does not hold a trust line to itself.
    if (senderId !== issuer) {
      this.#assertTrustline(senderLine, assetId, senderId, issuerRequiresAuth, {
        checkFreeze: !isDirectWithIssuer,
      });

      if (senderLine.balance.isLessThan(senderDebit)) {
        throw new InsufficientBalanceException(
          // Calculate the maximum amount that can be debited after applying the transfer rate.
          maxDeliverableUnderTransferRate(
            senderLine.balance,
            isDirectWithIssuer ? 0 : transferRate,
          ).toString(),
          amount.toString(),
          assetId,
        );
      }
    }
    if (senderDebit.gt(sendMax)) {
      throw new TransactionValidationException(
        'XRPL IOU payment debit exceeds SendMax',
      );
    }

    // Sending the currency back to its issuer redeems it. The issuer does not
    // hold a trust line to itself, and No Ripple does not block that payment.
    if (destination === issuer) {
      return;
    }

    this.#assertTrustline(
      receiverLine,
      assetId,
      destination,
      issuerRequiresAuth,
      { checkFreeze: !isDirectWithIssuer },
    );

    // Self-payment debits and credits the same line and nets to zero in apply.
    // Comparing balance + amount to the limit would false-fail.
    if (destination === senderId) {
      return;
    }

    const delivered = receiverLine.balance.plus(amount);
    if (
      delivered.isGreaterThan(receiverLine.limit) &&
      !shouldSkipValidationException(
        skipExceptions,
        TrustlineExceedLimitException,
      )
    ) {
      throw new TrustlineExceedLimitException(assetId);
    }
  }

  #assertTrustline(
    trustline: LineState | undefined,
    assetId: KnownCaip19IouAssetId,
    accountAddress: string,
    issuerRequiresAuth: boolean,
    options: { checkFreeze?: boolean } = {},
  ): asserts trustline is LineState {
    const { checkFreeze = true } = options;
    if (trustline === undefined) {
      throw new TrustlineNotFoundException(assetId, accountAddress);
    }
    this.#assertLineAuthorized(
      trustline,
      assetId,
      accountAddress,
      issuerRequiresAuth,
    );
    if (checkFreeze) {
      this.#assertLineNotFrozen(trustline, assetId, accountAddress);
    }
  }

  /**
   * Rejects an IOU movement that is not directly to or from a frozen issuer.
   *
   * A global freeze stops holders from paying each other. A holder can still
   * redeem to the issuer, and the issuer can still pay a holder.
   *
   * @param params - Issuer snapshot and the two payment parties.
   * @param params.issuerState - Issuer account, when it was loaded.
   * @param params.senderId - Sender classic address.
   * @param params.destination - Receiver classic address.
   * @param params.assetId - CAIP-19 IOU id.
   * @param params.issuer - Issuer classic address.
   * @see https://xrpl.org/docs/concepts/tokens/fungible-tokens/freezes
   */
  #assertIssuerNotGloballyFrozen(params: {
    issuerState: AccountState | undefined;
    senderId: string;
    destination: string;
    assetId: KnownCaip19IouAssetId;
    issuer: string;
  }): void {
    const { issuerState, senderId, destination, assetId, issuer } = params;
    // Redeem to issuer / issuer payout is allowed under a global freeze.
    if (senderId === issuer || destination === issuer) {
      return;
    }
    // Holder-to-holder: issuer must be preloaded so we can see lsfGlobalFreeze.
    // Missing issuer would otherwise silently skip the freeze check.
    if (issuerState === undefined) {
      throw new TransactionValidationException(
        `Issuer ${issuer} could not be loaded for global-freeze checks on ${assetId}`,
      );
    }
    if (issuerState.globalFreeze) {
      throw new TrustlineFrozenException(assetId, issuer);
    }
  }

  /**
   * Rejects a line the issuer has not authorized when Require Auth is enabled.
   *
   * @param line - Trust line from the account snapshot.
   * @param assetId - CAIP-19 IOU id.
   * @param accountAddress - Holder address.
   * @param issuerRequiresAuth - Issuer AccountRoot `lsfRequireAuth`.
   */
  #assertLineAuthorized(
    line: LineState,
    assetId: KnownCaip19IouAssetId,
    accountAddress: string,
    issuerRequiresAuth: boolean,
  ): void {
    if (issuerRequiresAuth && line.peerAuthorized !== true) {
      throw new TrustlineNotAuthorizedException(assetId, accountAddress);
    }
  }

  /**
   * Rejects a line frozen by the holder or the issuer.
   *
   * `freeze` is this account's freeze. `freezePeer` is the issuer's freeze.
   * Either blocks holder-to-holder payments. Direct payments with the issuer
   * (redeem / issuer payout) skip this check — see {@link #validateIou}.
   *
   * @param line - Trust line from the account snapshot.
   * @param assetId - CAIP-19 IOU id.
   * @param accountAddress - Holder address.
   * @see https://xrpl.org/docs/concepts/tokens/fungible-tokens/freezes
   */
  #assertLineNotFrozen(
    line: LineState,
    assetId: KnownCaip19IouAssetId,
    accountAddress: string,
  ): void {
    if (line.freeze === true || line.freezePeer === true) {
      throw new TrustlineFrozenException(assetId, accountAddress);
    }
  }
}

/**
 * Validates and applies a `TrustSet` that adds, updates, or removes a trust line.
 */
export class TrustSetSimulator implements TypedTransactionSimulator<TrustSet> {
  /**
   * Checks a trust-line add or remove.
   *
   * A new line must leave enough XRP for one owner reserve. A zero limit
   * removes the line only when it exists and its balance is zero.
   *
   * @param ctx - Accounts for the holder.
   * @param transaction - TrustSet JSON.
   */
  validate(ctx: SimulationContext, transaction: TrustSet): void {
    const holder = getAccount(ctx.state, transaction.Account);
    const { assetId, limit, line } = this.#line(ctx, transaction, holder);

    if (limit.isZero()) {
      if (line === undefined) {
        throw new TrustlineNotFoundException(assetId, transaction.Account);
      }
      if (!line.balance.isZero()) {
        throw new RemoveTrustlineWithNonZeroBalanceException(
          `Trust line ${assetId} still holds ${line.balance.toString()}`,
        );
      }
      return;
    }

    if (line === undefined) {
      const spendable = getSpendable(holder);
      if (spendable.isLessThan(OWNER_RESERVE_DROPS)) {
        throw new InsufficientBalanceToCoverBaseReserveException(
          spendable.toFixed(0),
          OWNER_RESERVE_DROPS.toFixed(0),
        );
      }
    }
  }

  /**
   * Writes the trust-line change onto the snapshot.
   *
   * @param ctx - Accounts to update.
   * @param transaction - TrustSet JSON that already passed {@link validate}.
   */
  apply(ctx: SimulationContext, transaction: TrustSet): void {
    const holder = getAccount(ctx.state, transaction.Account);
    const { assetId, limit, line } = this.#line(ctx, transaction, holder);

    if (limit.isZero()) {
      holder.trustlines.delete(assetId);
      holder.ownerCount = Math.max(0, holder.ownerCount - 1);
      return;
    }

    if (line === undefined) {
      holder.trustlines.set(assetId, {
        balance: new BigNumber(0),
        limit,
        // Holder TrustSet from MM does not authorize the line. Keep this false.
        // If the issuer has lsfRequireAuth, payment validation should fail until
        // they authorize. If they don't, peerAuthorized is ignored anyway.
        peerAuthorized: false,
        freeze: false,
        freezePeer: false,
      });
      holder.ownerCount += 1;
      return;
    }

    line.limit = limit;
  }

  /**
   * Reads the trust line this TrustSet targets.
   *
   * @param ctx - Scope used to build the asset id.
   * @param transaction - TrustSet JSON.
   * @param holder - Holder simulation state.
   * @returns The asset id, requested limit, and current line when one exists.
   */
  #line(
    ctx: SimulationContext,
    transaction: TrustSet,
    holder: AccountState,
  ): {
    assetId: KnownCaip19IouAssetId;
    limit: BigNumber;
    line: LineState | undefined;
  } {
    const { currency, issuer, value } = transaction.LimitAmount;
    const assetId = toCaip19IouAssetId(ctx.scope, currency, issuer);
    return {
      assetId,
      limit: new BigNumber(value),
      line: holder.trustlines.get(assetId),
    };
  }
}

/**
 * Validates and applies holder `MPTokenAuthorize` (opt-in / opt-out).
 *
 * Issuer allow-list (`Holder` set) is not modeled here.
 */
export class MPTokenAuthorizeSimulator implements TypedTransactionSimulator<MPTokenAuthorize> {
  /**
   * Checks MPT authorize / unauthorize for the signing holder.
   *
   * @param ctx - Accounts for the holder.
   * @param transaction - MPTokenAuthorize JSON.
   */
  validate(ctx: SimulationContext, transaction: MPTokenAuthorize): void {
    if (transaction.Holder !== undefined) {
      throw new UnsupportedTransactionTypeException(
        'MPTokenAuthorize with Holder (issuer allow-list) is not supported',
      );
    }

    const holder = getAccount(ctx.state, transaction.Account);
    const { assetId, holding, unauthorize } = this.#holding(
      ctx,
      transaction,
      holder,
    );

    if (unauthorize) {
      if (holding === undefined) {
        throw new MptHoldingNotFoundException(assetId, transaction.Account);
      }
      // Spendable `balance` can be 0 while tokens remain locked / frozen.
      // Opt-out requires the holder object to be empty (mptAmount and locked).
      if (!holding.mptAmount.isZero() || !holding.lockedAmount.isZero()) {
        throw new RemoveMptWithNonZeroBalanceException(
          `MPT ${assetId} still holds ${holding.mptAmount.toString()} (locked ${holding.lockedAmount.toString()})`,
        );
      }
      return;
    }

    if (holding === undefined) {
      const spendable = getSpendable(holder);
      if (spendable.isLessThan(OWNER_RESERVE_DROPS)) {
        throw new InsufficientBalanceToCoverBaseReserveException(
          spendable.toFixed(0),
          OWNER_RESERVE_DROPS.toFixed(0),
        );
      }
    }
  }

  /**
   * Writes the MPT holding change onto the snapshot.
   *
   * @param ctx - Accounts to update.
   * @param transaction - MPTokenAuthorize JSON that already passed {@link validate}.
   */
  apply(ctx: SimulationContext, transaction: MPTokenAuthorize): void {
    const holder = getAccount(ctx.state, transaction.Account);
    const { assetId, holding, unauthorize } = this.#holding(
      ctx,
      transaction,
      holder,
    );

    if (unauthorize) {
      holder.mptokens.delete(assetId);
      holder.ownerCount = Math.max(0, holder.ownerCount - 1);
      return;
    }

    if (holding === undefined) {
      holder.mptokens.set(assetId, {
        balance: new BigNumber(0),
        mptAmount: new BigNumber(0),
        lockedAmount: new BigNumber(0),
        mptAuthorized: MptHolderStatus.HolderOptedIn,
      });
      holder.ownerCount += 1;
    }
  }

  /**
   * Reads the MPT holding this authorize targets.
   *
   * Inactive (`mptAuthorized === 0`) watched rows are not holder objects — treat
   * them as missing so opt-in still reserves and writes {@link MptHolderStatus.HolderOptedIn}.
   *
   * @param ctx - Scope used to build the asset id.
   * @param transaction - MPTokenAuthorize JSON.
   * @param holder - Holder simulation state.
   * @returns The asset id, unauthorize flag, and current holding when one exists.
   */
  #holding(
    ctx: SimulationContext,
    transaction: MPTokenAuthorize,
    holder: AccountState,
  ): {
    assetId: KnownCaip19MptAssetId;
    unauthorize: boolean;
    holding: MptState | undefined;
  } {
    const assetId = toCaip19MptAssetId(
      ctx.scope,
      transaction.MPTokenIssuanceID,
    );
    const stored = holder.mptokens.get(assetId);
    // Omitted status means opted in (ledger default); `0` is Inactive/watched-only.
    const holding =
      stored !== undefined && stored.mptAuthorized !== MptHolderStatus.Inactive
        ? stored
        : undefined;
    return {
      assetId,
      unauthorize: this.#isMptUnauthorize(transaction),
      holding,
    };
  }

  /**
   * Whether an MPTokenAuthorize clears the holder MPT object.
   *
   * @param transaction - MPTokenAuthorize JSON.
   * @returns `true` when `tfMPTUnauthorize` is set.
   */
  #isMptUnauthorize(transaction: MPTokenAuthorize): boolean {
    const { Flags } = transaction;
    /* eslint-disable no-bitwise -- XRPL Flags are uint32 bitmasks */
    if (typeof Flags === 'number') {
      return (Flags & MPTokenAuthorizeFlags.tfMPTUnauthorize) !== 0;
    }
    /* eslint-enable no-bitwise */
    if (Flags !== undefined && typeof Flags === 'object') {
      return Flags.tfMPTUnauthorize === true;
    }
    return false;
  }
}
