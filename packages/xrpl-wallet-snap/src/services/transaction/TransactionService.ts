import type { Transaction as KeyringTransaction } from '@metamask/keyring-api';
import type { Logger } from '@metamask/snap-networks-utils';
import { pushToMapSet } from '@metamask/snap-networks-utils';
import { assert } from '@metamask/superstruct';
import { BigNumber } from 'bignumber.js';
import type { Transaction as XrplTransaction } from 'xrpl';

import type {
  KnownCaip19AssetId,
  KnownCaip19AssetIdOrSlip44Id,
  KnownCaip19IouAssetId,
  KnownCaip19MptAssetId,
  KnownCaip2ChainId,
} from '../../api';
import { XrplTransactionStringStruct } from '../../api';
import type { AnyErrorConstructor } from '../../utils';
import {
  isIouAssetId,
  isSlip44Id,
  parseIouAsset,
  trackError,
} from '../../utils';
import type { NetworkService } from '../network';
import { AccountNotActivatedException } from '../network';
import type { OnChainAccountService } from '../on-chain-account';
import { OnChainAssetType } from '../on-chain-account';
import type { OnChainAccount } from '../on-chain-account/OnChainAccount';
import {
  InsufficientBalanceException,
  InsufficientBalanceToCoverFeeException,
  TransactionBuilderException,
  TransactionDeserializationException,
  TransactionValidationException,
} from './exceptions';
import type { KeyringTransactionRequest } from './KeyringTransactionBuilder';
import { KeyringTransactionBuilder } from './KeyringTransactionBuilder';
import { Transaction } from './Transaction';
import type { TransactionAutofillerOptions } from './TransactionAutofiller';
import { TransactionAutofiller } from './TransactionAutofiller';
import { TransactionBuilder } from './TransactionBuilder';
import { TransactionFeeEstimator } from './TransactionFeeEstimator';
import type { TransactionRepository } from './TransactionRepository';
import type { TransactionSimulatorOptions } from './TransactionSimulator';
import { TransactionSimulator } from './TransactionSimulator';
import {
  assertAccountScopeMatch,
  emitAccountTransactionsUpdated,
  statusFromTxResponse,
} from './utils';

type AddressAssetIdsPair = {
  address: string;
  assetIds: KnownCaip19AssetId[];
};

export class TransactionService {
  readonly #logger: Logger;

  readonly #transactionRepository: TransactionRepository;

  readonly #networkService: NetworkService;

  readonly #transactionBuilder: TransactionBuilder;

  readonly #keyringTransactionBuilder: KeyringTransactionBuilder;

  readonly #transactionAutofiller: TransactionAutofiller;

  readonly #transactionFeeEstimator: TransactionFeeEstimator;

  readonly #transactionSimulator: TransactionSimulator;

  readonly #onChainAccountService: OnChainAccountService;

  constructor({
    logger,
    transactionRepository,
    networkService,
    onChainAccountService,
  }: {
    logger: Logger;
    transactionRepository: TransactionRepository;
    networkService: NetworkService;
    onChainAccountService: OnChainAccountService;
  }) {
    this.#logger = logger.withPrefix('[🧾 TransactionService]');
    this.#transactionRepository = transactionRepository;
    this.#networkService = networkService;
    this.#transactionBuilder = new TransactionBuilder();
    this.#onChainAccountService = onChainAccountService;
    this.#keyringTransactionBuilder = new KeyringTransactionBuilder();
    this.#transactionFeeEstimator = new TransactionFeeEstimator({
      networkService,
    });
    this.#transactionAutofiller = new TransactionAutofiller({
      networkService,
      transactionFeeEstimator: this.#transactionFeeEstimator,
    });
    this.#transactionSimulator = new TransactionSimulator({
      networkService,
      logger,
    });
  }

  /**
   * Gets the keyring transaction builder.
   *
   * @returns The keyring transaction builder.
   */
  get keyringTransactionBuilder(): KeyringTransactionBuilder {
    return this.#keyringTransactionBuilder;
  }

  /**
   * Creates a validated change trust transaction.
   *
   * @param params - The parameters for the transaction.
   * @param params.onChainAccount - The on-chain account.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.assetId - The CAIP-19 IOU asset ID.
   * @param params.limit - The limit for the trustline, 0 for delete trustline.
   * @returns A promise that resolves to the validated transaction.
   */
  async createValidatedChangeTrustTransaction(params: {
    onChainAccount: OnChainAccount;
    scope: KnownCaip2ChainId;
    assetId: KnownCaip19IouAssetId;
    limit?: string;
  }): Promise<Transaction> {
    const { onChainAccount, scope, assetId, limit } = params;
    assertAccountScopeMatch(onChainAccount, scope);

    const transaction = this.#transactionBuilder.changeTrust({
      onChainAccount,
      assetId,
      limit,
    });

    return await this.#autoFillAndValidate(
      transaction,
      scope,
      onChainAccount,
      [],
    );
  }

  /**
   * Creates a validated MPTokenAuthorize (holder authorize / unauthorize).
   *
   * @param params - The parameters for the transaction.
   * @param params.onChainAccount - The on-chain account.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.assetId - The CAIP-19 MPT asset ID.
   * @param params.authorize - `true` to authorize; `false` to unauthorize.
   * @returns A promise that resolves to the validated transaction.
   */
  async createValidatedMptAuthorizeTransaction(params: {
    onChainAccount: OnChainAccount;
    scope: KnownCaip2ChainId;
    assetId: KnownCaip19MptAssetId;
    authorize: boolean;
  }): Promise<Transaction> {
    const { onChainAccount, scope, assetId, authorize } = params;
    assertAccountScopeMatch(onChainAccount, scope);

    const transaction = this.#transactionBuilder.mptAuthorize({
      onChainAccount,
      assetId,
      authorize,
    });

    return await this.#autoFillAndValidate(
      transaction,
      scope,
      onChainAccount,
      [],
    );
  }

  /**
   * Minimum validation for spendable amount of the asset.
   * It does not cover IOU TransferRate, IOU freeze, IOU RequireAuth, or destination validation.
   *
   * @param params - Sender snapshot, asset, and ledger amount.
   * @param params.onChainAccount - The on-chain account.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.assetId - The CAIP-19 asset ID.
   * @param params.amount - The amount to check.
   * @param params.useCache - When true, reuse cached network reads.
   * @throws {InsufficientBalanceToCoverFeeException} When spendable XRP cannot cover the fee.
   * @throws {InsufficientBalanceException} When the asset balance cannot cover the amount.
   * @throws {TransactionValidationException} When the asset type is unsupported.
   */
  async assertSenderCanCoverSendAmount(params: {
    onChainAccount: OnChainAccount;
    scope: KnownCaip2ChainId;
    assetId: KnownCaip19AssetIdOrSlip44Id;
    amount: BigNumber;
    useCache?: boolean;
  }): Promise<void> {
    const { onChainAccount, scope, assetId, amount, useCache = false } = params;
    assertAccountScopeMatch(onChainAccount, scope);

    const fee = await this.#transactionFeeEstimator.getBaseFee(
      onChainAccount.scope,
      {
        useCache,
      },
    );
    const spendableXrp = onChainAccount.nativeSpendableBalance;
    if (spendableXrp.isLessThan(fee)) {
      throw new InsufficientBalanceToCoverFeeException(
        spendableXrp.toFixed(0),
        fee.toFixed(0),
      );
    }

    if (isSlip44Id(assetId)) {
      const spendableAfterFee = spendableXrp.minus(fee);
      if (spendableAfterFee.isLessThan(amount)) {
        throw new InsufficientBalanceException(
          spendableAfterFee.toFixed(0),
          amount.toFixed(0),
          assetId,
        );
      }
      return;
    }

    if (isIouAssetId(assetId)) {
      const entry = onChainAccount.getAsset(assetId);
      const balance =
        entry?.type === OnChainAssetType.Iou ? entry.balance : new BigNumber(0);
      if (balance.isLessThan(amount)) {
        throw new InsufficientBalanceException(
          balance.toString(),
          amount.toString(),
          assetId,
        );
      }
      return;
    }

    throw new TransactionValidationException(
      `Unsupported asset for amount-input balance check: ${assetId}`,
    );
  }

  /**
   * Creates a validated send transaction (native or IOU).
   *
   * When `skipExceptions` includes {@link RequiresDestinationTagException} or
   * {@link TrustlineExceedLimitException}, those checks are suppressed during
   * simulation (e.g. confirm-send dest-tag drafts). RequireAuth is always
   * enforced.
   *
   * IOU payments cannot fund a new account: after preload omits an unactivated
   * destination, simulation throws {@link InvalidAssetForCreateAccountException}.
   *
   * @param params - The parameters for the transaction.
   * @param params.onChainAccount - The on-chain account.
   * @param params.amount - Ledger amount (drops for native, display units for IOU).
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.assetId - The CAIP-19 asset ID.
   * @param params.destination - The destination address.
   * @param params.destinationTag - Optional XRPL `DestinationTag` (UInt32).
   * @param params.skipExceptions - Validation exception constructors to suppress.
   * @param params.useCache - When true, reuse cached network reads.
   * @param params.autoFill - Autofill field selection / force-refresh overrides.
   * @returns The autofilled, validated transaction.
   */
  async createValidatedSendTransaction(params: {
    onChainAccount: OnChainAccount;
    scope: KnownCaip2ChainId;
    amount: BigNumber;
    assetId: KnownCaip19AssetIdOrSlip44Id;
    destination: string;
    destinationTag?: number;
    skipExceptions?: readonly AnyErrorConstructor[];
    useCache?: boolean;
    autoFill?: TransactionAutofillerOptions;
  }): Promise<{
    transaction: Transaction;
    invokedAccounts: OnChainAccount[];
  }> {
    const {
      onChainAccount,
      scope,
      skipExceptions,
      useCache = false,
      autoFill,
      assetId,
      destination,
      destinationTag,
      amount,
    } = params;
    assertAccountScopeMatch(onChainAccount, scope);

    // Unactivated IOU destinations are omitted here and rejected in simulation
    // (`InvalidAssetForCreateAccountException`).
    const accountsToBeLoaded = await this.#preloadInvokedAccounts(
      onChainAccount,
      this.#extractAddressAssetIdsPairs({
        onChainAccount,
        assetId,
        destination,
      }),
    );

    const transferRate = isIouAssetId(assetId)
      ? this.#iouTransferRateForSend({
          assetId,
          senderId: onChainAccount.accountId,
          destination,
          onChainAccount,
          invokedAccounts: accountsToBeLoaded,
        })
      : undefined;

    const draft = this.#buildSendPaymentDraft({
      onChainAccount,
      amount,
      assetId,
      destination,
      destinationTag,
      transferRate,
    });
    const transaction = await this.#autoFillAndValidate(
      draft,
      scope,
      onChainAccount,
      accountsToBeLoaded,
      {
        skipExceptions,
        useCache,
        autoFill,
      },
    );
    return {
      transaction,
      invokedAccounts: accountsToBeLoaded,
    };
  }

  /**
   * Counterparties the send flow must load before building and simulating.
   *
   * - Native: destination (when not the source).
   * - IOU: destination with the payment asset; issuer AccountRoot with no
   *   trust line (`TransferRate` / freeze / RequireAuth). When destination is
   *   the issuer, one load covers both.
   *
   * @param params - Send parties and asset.
   * @returns One entry per address to fetch.
   */
  #extractAddressAssetIdsPairs(params: {
    onChainAccount: OnChainAccount;
    assetId: KnownCaip19AssetIdOrSlip44Id;
    destination: string;
  }): AddressAssetIdsPair[] {
    const { onChainAccount, assetId, destination } = params;
    const addressAssetIdsMap = new Map<string, Set<KnownCaip19AssetId>>();

    const add = (address: string, lineAssetId?: KnownCaip19AssetId): void => {
      if (address === onChainAccount.accountId) {
        return;
      }
      pushToMapSet(
        addressAssetIdsMap,
        address,
        lineAssetId,
        (_key, value) => value === undefined,
      );
    };

    if (isSlip44Id(assetId)) {
      add(destination);
    } else if (isIouAssetId(assetId)) {
      add(destination, assetId);
      add(parseIouAsset(assetId).assetIssuer);
    }

    return [...addressAssetIdsMap.entries()].map(([address, assetIds]) => ({
      address,
      assetIds: [...assetIds],
    }));
  }

  /**
   * Issuer `TransferRate` for an IOU send, from already-loaded accounts.
   *
   * Issuer ↔ holder transfers are exempt from transfer fees.
   *
   * @param params - Parties and loaded accounts.
   * @returns AccountRoot `TransferRate` in billionths, or `0` when no fee.
   */
  #iouTransferRateForSend(params: {
    assetId: KnownCaip19IouAssetId;
    senderId: string;
    destination: string;
    onChainAccount: OnChainAccount;
    invokedAccounts: readonly OnChainAccount[];
  }): number {
    const { assetId, senderId, destination, onChainAccount, invokedAccounts } =
      params;
    const { assetIssuer } = parseIouAsset(assetId);
    if (senderId === assetIssuer || destination === assetIssuer) {
      return 0;
    }
    const issuerAccount =
      onChainAccount.accountId === assetIssuer
        ? onChainAccount
        : invokedAccounts.find((account) => account.accountId === assetIssuer);
    return issuerAccount?.transferRate ?? 0;
  }

  /**
   * Builds an unsigned native or IOU Payment draft.
   *
   * @param params - Send parameters.
   * @returns Unsigned XRPL Payment JSON.
   */
  #buildSendPaymentDraft(params: {
    onChainAccount: OnChainAccount;
    amount: BigNumber;
    assetId: KnownCaip19AssetIdOrSlip44Id;
    destination: string;
    destinationTag?: number;
    transferRate?: number;
  }): XrplTransaction {
    const {
      onChainAccount,
      amount,
      assetId,
      destination,
      destinationTag,
      transferRate,
    } = params;

    if (isSlip44Id(assetId)) {
      return this.#transactionBuilder.nativePayment({
        assetId,
        onChainAccount,
        amount,
        destination,
        destinationTag,
      });
    }
    if (isIouAssetId(assetId)) {
      return this.#transactionBuilder.iouPayment({
        onChainAccount,
        assetId,
        amount,
        destination,
        destinationTag,
        transferRate,
      });
    }
    throw new TransactionBuilderException(
      `Unsupported asset for send: ${assetId}`,
    );
  }

  /**
   * Creates a validated swap transaction from an encoded transaction blob.
   *
   * @param _params - The parameters for the transaction.
   * @param _params.onChainAccount - The on-chain account.
   * @param _params.scope - The CAIP-2 chain ID.
   * @param _params.transaction - Encoded transaction. Swaps are not supported yet.
   * @returns A promise that resolves to the validated transaction.
   */
  async createValidatedSwapTransaction(_params: {
    onChainAccount: OnChainAccount;
    scope: KnownCaip2ChainId;
    transaction: string;
  }): Promise<Transaction> {
    throw new TransactionBuilderException(
      'Swap transactions are not supported for XRPL yet',
    );
  }

  /**
   * Runs {@link TransactionAutofiller.autofill} on a draft and wraps the result.
   *
   * @param draft - Unsigned XRPL JSON.
   * @param scope - CAIP-2 chain ID.
   * @param options - Autofill options (`useCache`, `fillItems`, `forceRefresh`).
   * @returns Wrapped autofilled transaction.
   */
  async #autoFill(
    draft: XrplTransaction,
    scope: KnownCaip2ChainId,
    options: TransactionAutofillerOptions = {},
  ): Promise<Transaction> {
    const filled = await this.#transactionAutofiller.autofill(
      draft,
      scope,
      options,
    );
    return new Transaction(filled, scope);
  }

  /**
   * Create and save a pending keyring transaction.
   *
   * @param request - The request {@link KeyringTransactionRequest} to create the pending transaction for.
   * @returns A promise that resolves to the pending transaction.
   */
  async #savePendingKeyringTransaction(
    request: KeyringTransactionRequest,
  ): Promise<KeyringTransaction> {
    const transaction =
      this.#keyringTransactionBuilder.createTransaction(request);

    this.#logger.debug('Creating pending transaction', {
      transaction,
    });

    await this.#saveAndEmit(transaction);

    return transaction;
  }

  /**
   * Saves a pending keyring transaction without failing the caller when persistence errors.
   *
   * @param request - Pending transaction payload to persist.
   * @returns The saved keyring transaction, or `null` when persistence fails.
   */
  async savePendingKeyringTransaction(
    request: KeyringTransactionRequest,
  ): Promise<KeyringTransaction | null> {
    try {
      return await this.#savePendingKeyringTransaction(request);
    } catch (error: unknown) {
      await trackError(error);
      this.#logger.error('Failed to save pending transaction', { error });
      return null;
    }
  }

  /**
   * Loads every other account the transaction touches, then validates it.
   *
   * The source snapshot is already loaded. Other accounts are loaded here,
   * with only the trust lines the transaction uses.
   *
   * @param transaction - Autofilled transaction to check. A `Batch` is checked inner by inner.
   * @param onChainAccount - Source account. Spendable XRP and trust lines are read from this snapshot.
   * @param accountsToBeLoaded - Counterparties already fetched for this transaction.
   * @param options - Optional validation skips (destination tag / trust-line limit only).
   * @returns Preloaded accounts other than the source (omits unactivated destinations).
   * @throws {TransactionValidationException} When the transaction cannot be submitted.
   */
  async validateTransaction(
    transaction: Transaction,
    onChainAccount: OnChainAccount,
    accountsToBeLoaded: OnChainAccount[],
    options?: TransactionSimulatorOptions,
  ): Promise<void> {
    await this.#transactionSimulator.simulate(
      transaction,
      onChainAccount,
      accountsToBeLoaded,
      options,
    );
  }

  /**
   * Fills a draft, then validates it against preloaded accounts.
   *
   * @param draft - Unsigned XRPL JSON.
   * @param scope - CAIP-2 chain ID.
   * @param onChainAccount - Source account snapshot.
   * @param accountsToBeLoaded - Counterparties already fetched for this transaction.
   * @param options - Simulator skips plus optional autofill overrides.
   * @returns Wrapped autofilled transaction and accounts loaded for validation.
   */
  async #autoFillAndValidate(
    draft: XrplTransaction,
    scope: KnownCaip2ChainId,
    onChainAccount: OnChainAccount,
    accountsToBeLoaded: OnChainAccount[],
    options?: TransactionSimulatorOptions & {
      autoFill?: TransactionAutofillerOptions;
    },
  ): Promise<Transaction> {
    const transaction = await this.#autoFill(draft, scope, {
      ...options?.autoFill,
      useCache: options?.useCache === true,
    });
    await this.validateTransaction(
      transaction,
      onChainAccount,
      accountsToBeLoaded,
      options,
    );
    return transaction;
  }

  /**
   * Loads every non-source account referenced by the transaction, with the
   * trust lines / MPT holdings each one needs for validation.
   *
   * Accounts that are not funded are omitted. Other fetch errors propagate.
   *
   * @param source - Source account, already loaded (provides the scope).
   * @param addressAssetIdsPairs - Addresses and asset ids to bind.
   * @returns Funded accounts other than the source.
   */
  async #preloadInvokedAccounts(
    source: OnChainAccount,
    addressAssetIdsPairs: AddressAssetIdsPair[],
  ): Promise<OnChainAccount[]> {
    const results = await Promise.allSettled(
      addressAssetIdsPairs.map(async (load) =>
        this.#onChainAccountService.fetchAccountWithBalances(
          load.address,
          source.scope,
          load.assetIds,
        ),
      ),
    );

    const activatedAccounts = [];

    for (const result of results) {
      if (result.status === 'fulfilled') {
        activatedAccounts.push(result.value);
      } else if (!(result.reason instanceof AccountNotActivatedException)) {
        throw result.reason;
      }
    }

    this.#logger.debug('Preloaded invoked accounts', {
      count: activatedAccounts.length,
    });

    return activatedAccounts;
  }

  /**
   * Submits an already-signed transaction blob (`fail_hard`).
   *
   * @see https://xrpl.org/docs/concepts/transactions/reliable-transaction-submission
   *
   * @param params - Options object.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.signedTransaction - Signed XRPL `tx_blob` hex.
   * @returns The transaction hash from a `tesSUCCESS` submit.
   * @throws {TransactionSendException} When submission fails (including sequence mismatch).
   */
  async sendTransaction(params: {
    scope: KnownCaip2ChainId;
    signedTransaction: string;
  }): Promise<string> {
    const { scope, signedTransaction } = params;
    assert(signedTransaction, XrplTransactionStringStruct);
    return this.#networkService.sendTransaction(signedTransaction, scope);
  }

  /**
   * Finds all pending transactions for the given account ID from snap state.
   *
   * @param accountId - The account ID to find transactions for.
   * @returns A promise that resolves to an array of transactions.
   */
  async findByAccountId(accountId: string): Promise<KeyringTransaction[]> {
    return this.#transactionRepository.findByAccountId(accountId);
  }

  /**
   * Emits `AccountTransactionsUpdated`, then persists the transaction to snap state.
   *
   * Emit runs first so a failed emit skips the save and the caller can retry. If save
   * fails after a successful emit, the controller already has the update.
   *
   * @param transaction - The transaction to emit and save.
   */
  async #saveAndEmit(transaction: KeyringTransaction): Promise<void> {
    await emitAccountTransactionsUpdated([transaction]);
    await this.#transactionRepository.save(transaction);
  }

  /**
   * Looks up a transaction by hash on rippled.
   *
   * @param txId - XRPL transaction hash.
   * @param scope - CAIP-2 network.
   * @returns Wrapped transaction with status from `validated` / `meta`.
   */
  async fetchTransaction(
    txId: string,
    scope: KnownCaip2ChainId,
  ): Promise<Transaction> {
    const response = await this.#networkService.fetchTransaction(txId, scope);
    const txJson = response.tx_json;
    if (txJson === undefined) {
      throw new TransactionDeserializationException({
        cause: new Error(`Transaction ${txId} response omitted tx_json`),
      });
    }
    return new Transaction(txJson, scope, {
      status: statusFromTxResponse(response),
    });
  }

  async synchronize(
    _activatedAccountPairs: unknown,
    _scope: unknown,
  ): Promise<void> {
    // TODO: Implement this.
  }
}
