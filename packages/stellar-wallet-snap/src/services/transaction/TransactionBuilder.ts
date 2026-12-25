import type {
  Transaction as StellarSdkTransaction,
  xdr,
} from '@stellar/stellar-sdk';
import {
  Account,
  Address,
  Contract,
  FeeBumpTransaction,
  Operation,
  ScInt,
  TransactionBuilder as StellarSdkTransactionBuilder,
} from '@stellar/stellar-sdk';

import type {
  KnownCaip2ChainId,
  KnownCaip19AssetIdOrSlip44Id,
  KnownCaip19Sep41AssetId,
  KnownCaip19ClassicAssetId,
  KnownCaip19Slip44Id,
} from '../../api';
import { AppConfig } from '../../config';
import {
  getAssetReference,
  isSep41Id,
  isSlip44Id,
  normalizeAmount,
  rethrowIfInstanceElseThrow,
} from '../../utils';
import { caip2ChainIdToNetwork } from '../network/utils';
import type { OnChainAccount } from '../on-chain-account/OnChainAccount';
import {
  InvalidAssetForCreateAccountException,
  TransactionBuilderException,
  TransactionValidationException,
} from './exceptions';
import { resolveStellarMemo } from './memo';
import { Transaction } from './Transaction';
import { assertAssetScopeMatch, caip19ToStellarAsset } from './utils';

/**
 * Builds Stellar transactions (e.g. change trust, create account) and rebuilds existing
 * transactions with an updated sequence. All methods return a {@link Transaction} wrapper.
 */
export class TransactionBuilder {
  /**
   * Builds a change-trust operation transaction for the given asset.
   *
   * @param params - Options object.
   * @param params.baseFee - The fee per operation.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.assetId - CAIP-19 asset id for the classic token asset.
   * @param params.onChainAccount - Source account (sequence and account id for the transaction).
   * @param params.limit - [optional] limit of the trustline.
   * @returns An unsigned transaction ready for signing.
   * @throws {TransactionBuilderException} If building fails.
   */
  changeTrust({
    baseFee,
    scope,
    assetId,
    onChainAccount,
    limit,
  }: {
    baseFee: string;
    scope: KnownCaip2ChainId;
    assetId: KnownCaip19ClassicAssetId;
    onChainAccount: OnChainAccount;
    limit?: string;
  }): Transaction {
    assertAssetScopeMatch(assetId, scope);

    try {
      const operationOpt: Parameters<typeof Operation.changeTrust>[0] = {
        asset: caip19ToStellarAsset(assetId),
      };
      if (limit !== undefined) {
        operationOpt.limit = limit;
      }
      const changeTrustOp = Operation.changeTrust(operationOpt);
      // Removing a trustline (limit 0) never creates a reserve, so only additions are sponsored.
      const isAddingTrustline = limit !== '0';
      const operations =
        AppConfig.sponsorship.trustlinesEnabled && isAddingTrustline
          ? this.#wrapInSponsorship({
              sponsoredId: onChainAccount.accountId,
              operations: [changeTrustOp],
            })
          : [changeTrustOp];
      return this.#buildTransaction({
        onChainAccount,
        operations,
        timeout: this.#getTimeout(),
        scope,
        fee: baseFee,
      });
    } catch (error: unknown) {
      throw new TransactionBuilderException(
        'Failed to build change trust transaction',
        { cause: error },
      );
    }
  }

  /**
   * Builds a single `invokeHostFunction` transaction calling SEP-41 `transfer(from, to, amount)`.
   * Amount must be in the token's smallest units (i128).
   *
   * @param params - Transfer build input.
   * @param params.scope - CAIP-2 chain id.
   * @param params.onChainAccount - Source account (sender is `onChainAccount.accountId`; sequence for the tx).
   * @param params.assetId - SEP-41 CAIP-19 asset id (contract reference in CAIP form).
   * @param params.destination - Recipient Stellar account id (`G…`).
   * @param params.amount - Amount in the token's smallest units (i128).
   * @param params.baseFee - Per-operation inclusion fee in stroops.
   * @param params.memo - Optional Stellar memo value to attach to the envelope.
   * @returns Wrapped unsigned transaction with one `invokeHostFunction` op.
   */
  sep41Transfer(params: {
    scope: KnownCaip2ChainId;
    onChainAccount: OnChainAccount;
    assetId: KnownCaip19Sep41AssetId;
    destination: string;
    amount: BigNumber;
    baseFee: BigNumber;
    memo?: string;
  }): Transaction {
    const {
      scope,
      onChainAccount,
      assetId,
      destination,
      amount,
      baseFee,
      memo,
    } = params;

    assertAssetScopeMatch(assetId, scope);

    try {
      // If it is a SEP-41 asset, the asset reference is the token address
      const tokenAddress = getAssetReference(assetId);

      const token = new Contract(tokenAddress);
      // Contract token transfer function expects the amount in the token's smallest units (i128),
      // so we don't need to convert to human readable units here
      const amountScv = new ScInt(amount.toFixed(0), {
        type: 'i128',
      }).toScVal();
      const op = token.call(
        'transfer',
        Address.fromString(onChainAccount.accountId).toScVal(),
        Address.fromString(destination).toScVal(),
        amountScv,
      );

      return this.#buildTransaction({
        onChainAccount,
        operations: [op],
        timeout: this.#getTimeout(),
        scope,
        fee: baseFee.toString(),
        memo,
      });
    } catch (error: unknown) {
      return rethrowIfInstanceElseThrow(
        error,
        [TransactionValidationException, TransactionBuilderException],
        new TransactionBuilderException(
          'Failed to build sep41 transfer transaction',
          { cause: error },
        ),
      );
    }
  }

  /**
   * Builds a sponsored account creation: the sponsor creates `newAccountId` with a zero starting
   * balance, and the sponsor pays its base reserve.
   *
   * The sponsor is the transaction source (it pays the fee and consumes the sequence number). Both
   * the sponsor and the new account must sign: the sponsor through the relay, the new account
   * with its own key on `EndSponsoringFutureReserves`.
   *
   * @param params - Options object.
   * @param params.baseFee - The fee per operation.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.sponsorAccount - On-chain state of the configured sponsor (sequence and account id).
   * @param params.newAccountId - The new account to create, a `G…` address.
   * @returns An unsigned transaction ready for signing by the sponsor and the new account.
   * @throws {TransactionBuilderException} When `sponsorAccount` is not the configured sponsor, or building fails.
   */
  createSponsoredAccount(params: {
    baseFee: string;
    scope: KnownCaip2ChainId;
    sponsorAccount: OnChainAccount;
    newAccountId: string;
  }): Transaction {
    const { baseFee, scope, sponsorAccount, newAccountId } = params;

    try {
      if (sponsorAccount.accountId !== AppConfig.sponsorship.sponsorAccountId) {
        throw new TransactionBuilderException(
          'Sponsored account creation must be sourced by the configured sponsor account',
        );
      }

      const createAccountOp = Operation.createAccount({
        startingBalance: '0',
        destination: newAccountId,
      });

      return this.#buildTransaction({
        onChainAccount: sponsorAccount,
        operations: this.#wrapInSponsorship({
          sponsoredId: newAccountId,
          operations: [createAccountOp],
        }),
        timeout: this.#getTimeout(),
        scope,
        fee: baseFee,
      });
    } catch (error: unknown) {
      return rethrowIfInstanceElseThrow(
        error,
        [TransactionBuilderException],
        new TransactionBuilderException(
          'Failed to build sponsored create account transaction',
          { cause: error },
        ),
      );
    }
  }

  /**
   * Builds a sponsored account activation that also opens the account's first classic trustline,
   * in one atomic transaction: the sponsor creates `newAccountId` with a zero starting balance,
   * then the new account adds the trustline. The sponsor pays both base reserves and the
   * trustline reserve.
   *
   * The sponsor is the transaction source. The new account signs its `ChangeTrust` and
   * `EndSponsoringFutureReserves` ops; the sponsor signature is added by the relay.
   *
   * @param params - Options object.
   * @param params.baseFee - The fee per operation.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.sponsorAccount - On-chain state of the configured sponsor (sequence and account id).
   * @param params.newAccountId - The new account to activate, a `G…` address.
   * @param params.assetId - The classic asset to open a trustline for.
   * @param params.limit - [optional] limit of the trustline.
   * @returns An unsigned transaction ready for signing by the sponsor and the new account.
   * @throws {TransactionBuilderException} When `sponsorAccount` is not the configured sponsor, or building fails.
   */
  createActivatingChangeTrust(params: {
    baseFee: string;
    scope: KnownCaip2ChainId;
    sponsorAccount: OnChainAccount;
    newAccountId: string;
    assetId: KnownCaip19ClassicAssetId;
    limit?: string;
  }): Transaction {
    const { baseFee, scope, sponsorAccount, newAccountId, assetId, limit } =
      params;

    try {
      if (sponsorAccount.accountId !== AppConfig.sponsorship.sponsorAccountId) {
        throw new TransactionBuilderException(
          'Sponsored account activation must be sourced by the configured sponsor account',
        );
      }

      assertAssetScopeMatch(assetId, scope);

      // The sponsor creates the account with a zero starting balance, so the account never holds XLM.
      // The sponsor covers the account reserves (1 XLM) and the trustline reserve (0.5 XLM).
      const createAccountOp = Operation.createAccount({
        startingBalance: '0',
        destination: newAccountId,
      });
      const changeTrustOpt: Parameters<typeof Operation.changeTrust>[0] = {
        asset: caip19ToStellarAsset(assetId),
        source: newAccountId,
      };
      if (limit !== undefined) {
        changeTrustOpt.limit = limit;
      }

      return this.#buildTransaction({
        onChainAccount: sponsorAccount,
        operations: this.#wrapInSponsorship({
          sponsoredId: newAccountId,
          operations: [createAccountOp, Operation.changeTrust(changeTrustOpt)],
        }),
        timeout: this.#getTimeout(),
        scope,
        fee: baseFee,
      });
    } catch (error: unknown) {
      return rethrowIfInstanceElseThrow(
        error,
        [TransactionBuilderException],
        new TransactionBuilderException(
          'Failed to build sponsored account activation transaction',
          { cause: error },
        ),
      );
    }
  }

  #send(params: {
    baseFee: string;
    scope: KnownCaip2ChainId;
    asset: KnownCaip19ClassicAssetId | KnownCaip19Slip44Id;
    onChainAccount: OnChainAccount;
    destination: string;
    amount: BigNumber;
    memo?: string;
  }): Transaction {
    const { amount, baseFee, scope, asset, onChainAccount, destination, memo } =
      params;
    return this.#buildTransaction({
      onChainAccount,
      operations: [
        Operation.payment({
          asset: caip19ToStellarAsset(asset),
          amount: amount.toString(),
          destination,
        }),
      ],
      timeout: this.#getTimeout(),
      scope,
      fee: baseFee,
      memo,
    });
  }

  #createAccount(params: {
    baseFee: string;
    scope: KnownCaip2ChainId;
    onChainAccount: OnChainAccount;
    destination: string;
    amount: BigNumber;
    memo?: string;
  }): Transaction {
    const { amount, baseFee, scope, onChainAccount, destination, memo } =
      params;

    const createAccountOp = Operation.createAccount({
      startingBalance: amount.toString(),
      destination,
    });

    // Account creation is never sandwiched here: sponsoring a new account needs its key to sign
    // EndSponsoringFutureReserves, and an external recipient's key is not held by the Snap. The
    // send falls back to a plain CreateAccount, where the sent XLM funds the account's reserve.
    return this.#buildTransaction({
      onChainAccount,
      operations: [createAccountOp],
      timeout: this.#getTimeout(),
      scope,
      fee: baseFee,
      memo,
    });
  }

  /**
   * Builds a transfer operation transaction for the given asset.
   * If the destination is not activated, a create account operation is added.
   * If the destination is activated, a payment operation is added.
   *
   * @param params - Options object.
   * @param params.onChainAccount - Source account (sequence and account id for the transaction).
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.assetId - Native (slip44), classic, or SEP-41 CAIP-19 asset id.
   * @param params.amount - Amount in the asset's smallest units (stroops for native/classic; token minor units for SEP-41).
   * @param params.destination - Recipient address and on-chain activation flag.
   * @param params.destination.address - Recipient Stellar account id (`G…`).
   * @param params.destination.isActivated - Whether the destination account exists and is funded on-chain.
   * @param params.baseFee - Per-operation inclusion fee in stroops.
   * @param params.memo - Optional Stellar memo value to attach to the envelope.
   * @returns An unsigned transaction ready for signing.
   * @throws {InvalidAssetForCreateAccountException} When the destination is unfunded and the asset is not native.
   * @throws {InvalidMemoException} When the optional memo cannot be attached as text or id.
   * @throws {TransactionBuilderException} If building fails.
   */
  transfer(params: {
    onChainAccount: OnChainAccount;
    scope: KnownCaip2ChainId;
    assetId: KnownCaip19AssetIdOrSlip44Id;
    amount: BigNumber;
    destination: {
      address: string;
      isActivated: boolean;
    };
    baseFee: BigNumber;
    memo?: string;
  }): Transaction {
    const {
      onChainAccount,
      scope,
      amount,
      assetId,
      destination,
      baseFee,
      memo,
    } = params;
    const { address: toAddress, isActivated } = destination;

    assertAssetScopeMatch(assetId, scope);

    try {
      if (isSep41Id(assetId)) {
        return this.sep41Transfer({
          scope,
          onChainAccount,
          assetId,
          destination: toAddress,
          amount,
          baseFee,
          memo,
        });
      }

      // Convert the amount to human readable units,
      // it is required for stellar classic assets transfer
      const normalizedAmount = normalizeAmount(amount);

      if (isActivated) {
        return this.#send({
          baseFee: baseFee.toString(),
          onChainAccount,
          scope,
          asset: assetId,
          destination: toAddress,
          amount: normalizedAmount,
          memo,
        });
      }
      // Unfunded destination → createAccount only.
      if (!isSlip44Id(assetId)) {
        throw new InvalidAssetForCreateAccountException(assetId);
      }

      return this.#createAccount({
        baseFee: baseFee.toString(),
        onChainAccount,
        scope,
        amount: normalizedAmount,
        destination: toAddress,
        memo,
      });
    } catch (error: unknown) {
      return rethrowIfInstanceElseThrow(
        error,
        [TransactionValidationException, TransactionBuilderException],
        new TransactionBuilderException(
          'Failed to build transfer transaction',
          { cause: error },
        ),
      );
    }
  }

  /**
   * Rebuilds a transaction with a new sequence number (e.g. after `txBadSeq`).
   *
   * For Soroban / SEP-41 envelopes, {@link StellarSdkTransactionBuilder.cloneFrom}
   * does not copy `sorobanData`; this method reattaches it via
   * {@link StellarSdkTransactionBuilder.setSorobanData} so resource fee and
   * footprint survive the sequence bump.
   *
   * @param params - Options object.
   * @param params.transaction - The original transaction.
   * @param params.sequenceNumber - The new sequence number.
   * @returns A new transaction with updated sequence.
   * @throws {TransactionBuilderException} If rebuilding fails.
   */
  rebuildTxnWithNewSeq(params: {
    transaction: Transaction;
    sequenceNumber: string;
  }): Transaction {
    const { transaction, sequenceNumber } = params;
    try {
      const rawTransaction = transaction.getRaw();

      if (rawTransaction instanceof FeeBumpTransaction) {
        throw new TransactionBuilderException(
          'Rebuilding fee bump transactions is not supported',
        );
      }

      const builder = StellarSdkTransactionBuilder.cloneFrom(rawTransaction);
      builder.source = new Account(rawTransaction.source, sequenceNumber);

      // cloneFrom intentionally omits Soroban ext data — reattach when present.
      const sorobanData = getSorobanTransactionData(rawTransaction);
      if (sorobanData) {
        builder.setSorobanData(sorobanData);
      }

      return new Transaction(builder.build());
    } catch (error: unknown) {
      return rethrowIfInstanceElseThrow(
        error,
        [TransactionBuilderException],
        new TransactionBuilderException('Failed to rebuild transaction', {
          cause: error,
        }),
      );
    }
  }

  /**
   * Wraps operations in a sponsorship sandwich: BeginSponsoringFutureReserves (sourced by the
   * sponsor), the operations, then EndSponsoringFutureReserves (sourced by the sponsored account).
   *
   * Stellar requires BOTH the sponsor and the sponsored account to sign a sandwich. The sponsor
   * signature is added by the relay after the user signs; see `TransactionService.sendTransaction`.
   *
   * @param params - Options object.
   * @param params.sponsoredId - The account whose reserves the sponsor pays for.
   * @param params.operations - The operations to sandwich.
   * @returns The full operation list including the begin/end markers.
   * @throws {TransactionBuilderException} When no sponsor account is configured.
   */
  #wrapInSponsorship({
    sponsoredId,
    operations,
  }: {
    sponsoredId: string;
    operations: xdr.Operation[];
  }): xdr.Operation[] {
    const sponsorId = AppConfig.sponsorship.sponsorAccountId;
    if (sponsorId.length === 0) {
      throw new TransactionBuilderException(
        'Sponsored mode is enabled but no sponsor account is configured (STELLAR_SPONSOR_ACCOUNT_ID)',
      );
    }
    return [
      Operation.beginSponsoringFutureReserves({
        sponsoredId,
        source: sponsorId,
      }),
      ...operations,
      Operation.endSponsoringFutureReserves({
        source: sponsoredId,
      }),
    ];
  }

  #buildTransaction({
    onChainAccount,
    operations,
    timeout,
    scope,
    fee,
    memo,
  }: {
    onChainAccount: OnChainAccount;
    operations: xdr.Operation[];
    timeout: number;
    scope: KnownCaip2ChainId;
    fee: string;
    memo?: string;
  }): Transaction {
    const accountInstance = new Account(
      onChainAccount.accountId,
      onChainAccount.sequenceNumber,
    );

    const networkPassphrase = caip2ChainIdToNetwork(scope);
    const resolvedMemo = resolveStellarMemo(memo);
    const builder = new StellarSdkTransactionBuilder(accountInstance, {
      fee,
      networkPassphrase,
      ...(resolvedMemo ? { memo: resolvedMemo } : {}),
    });

    for (const operation of operations) {
      builder.addOperation(operation);
    }

    const inner = builder.setTimeout(timeout).build();
    return new Transaction(inner);
  }

  #getTimeout(): number {
    return AppConfig.transaction.timeout;
  }
}

/**
 * Reads `xdr.SorobanTransactionData` from a classic (v1) envelope when present.
 *
 * @param transaction - Raw Stellar SDK transaction.
 * @returns Soroban ext data, or `undefined` for classic-only envelopes.
 */
function getSorobanTransactionData(
  transaction: StellarSdkTransaction,
): xdr.SorobanTransactionData | undefined {
  const envelope = transaction.toEnvelope();
  if (envelope.type !== 'envelopeTypeTx') {
    return undefined;
  }

  const { ext } = envelope.value.tx;
  return ext.type === 'sorobanData' ? ext.value : undefined;
}
