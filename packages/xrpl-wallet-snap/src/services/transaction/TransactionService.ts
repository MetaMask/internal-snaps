import { TransactionStatus } from '@metamask/keyring-api';
import type { Transaction as KeyringTransaction } from '@metamask/keyring-api';
import type { Logger } from '@metamask/snap-networks-utils';
import { pushToMapSet } from '@metamask/snap-networks-utils';
import { assert } from '@metamask/superstruct';
import { BigNumber } from 'bignumber.js';
import { BatchFlags, GlobalFlags, hashes, xrpToDrops } from 'xrpl';
import type { Transaction as XrplTransaction } from 'xrpl';

import type {
  KnownCaip19AssetId,
  KnownCaip19AssetIdOrSlip44Id,
  KnownCaip19IouAssetId,
  KnownCaip19MptAssetId,
  KnownCaip2ChainId,
} from '../../api';
import { XrplTransactionStringStruct } from '../../api';
import { MAX_CAPPED_FEE_XRP } from '../../constants';
import type { AnyErrorConstructor } from '../../utils';
import {
  isIouAssetId,
  isSlip44Id,
  parseIouAsset,
  toCaip19IouAssetId,
  trackError,
} from '../../utils';
import type { NetworkService } from '../network';
import {
  AccountNotActivatedException,
  TransactionNotFoundException,
  XrplTransactionType,
} from '../network';
import type { BaseTxResponse } from '../network/api';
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
  assertMainnetTransaction,
  emitAccountTransactionsUpdated,
  isIouPaymentAmt,
  isSignedTransaction,
  normalizeTransactions,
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
   * Validates a Bridge API Payment or single-account atomic Batch without rewriting it.
   *
   * @param params - The parameters for the transaction.
   * @param params.onChainAccount - The on-chain account.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.transaction - Unsigned Bridge API `trade.txHex`.
   * @returns The validated transaction.
   */
  async createValidatedSwapTransaction(params: {
    onChainAccount: OnChainAccount;
    scope: KnownCaip2ChainId;
    transaction: string;
  }): Promise<Transaction> {
    const { onChainAccount, scope, transaction: txnString } = params;
    assertAccountScopeMatch(onChainAccount, scope);
    const transaction = Transaction.fromHex({ txnString, scope });
    assertMainnetTransaction(transaction);
    const raw = transaction.getRaw();
    const { Sequence: sequence } = raw;
    const legs = normalizeTransactions(transaction);

    if (
      raw.Account !== onChainAccount.accountId ||
      isSignedTransaction(raw) ||
      raw.Delegate !== undefined ||
      raw.Sponsor !== undefined ||
      raw.TicketSequence !== undefined ||
      !sequence ||
      sequence < Number(onChainAccount.sequenceNumber) ||
      // eslint-disable-next-line no-bitwise -- XRPL flags are a protocol bitmask.
      (Number(raw.Flags) & GlobalFlags.tfInnerBatchTxn) !== 0 ||
      !transaction.fee.isGreaterThan(0) ||
      transaction.fee.isGreaterThan(xrpToDrops(MAX_CAPPED_FEE_XRP))
    ) {
      throw new TransactionValidationException(
        'Invalid unsigned XRPL quote transaction',
      );
    }

    if (raw.TransactionType === XrplTransactionType.Batch) {
      const flags = Number(raw.Flags);
      if (
        flags !== BatchFlags.tfAllOrNothing ||
        raw.BatchSigners !== undefined ||
        legs.length < 2 ||
        legs.length > 8 ||
        legs.some((leg, index) => {
          const inner = leg.getRaw();
          return (
            inner.Account !== raw.Account ||
            inner.Delegate !== undefined ||
            inner.Sponsor !== undefined ||
            inner.TicketSequence !== undefined ||
            inner.Sequence !== sequence + index + 1 ||
            inner.Fee !== '0' ||
            inner.SigningPubKey !== ''
          );
        })
      ) {
        throw new TransactionValidationException(
          'Invalid single-account atomic XRPL quote batch',
        );
      }
    } else if (raw.TransactionType !== XrplTransactionType.Payment) {
      throw new TransactionValidationException(
        'XRPL quote must contain a Payment or Batch',
      );
    }

    if (
      !legs.some(
        (leg) => leg.transactionType === XrplTransactionType.Payment,
      ) ||
      legs.some(
        (leg) =>
          leg.transactionType !== XrplTransactionType.Payment &&
          leg.transactionType !== XrplTransactionType.TrustSet,
      )
    ) {
      throw new TransactionValidationException(
        'Unsupported XRPL quote operations',
      );
    }

    // Require the provider's expiry rather than silently extending the quote at sign time.
    if (raw.LastLedgerSequence === undefined) {
      throw new TransactionValidationException(
        'XRPL quote must specify a last ledger sequence',
      );
    }
    if (
      raw.LastLedgerSequence <=
      (await this.#networkService.fetchValidatedLedgerIndex(scope))
    ) {
      throw new TransactionValidationException(
        'XRPL quote transaction has expired',
      );
    }

    const invokedAccounts = await this.#loadSwapAccounts(onChainAccount, legs);
    await this.validateTransaction(
      transaction,
      onChainAccount,
      invokedAccounts,
    );
    return transaction;
  }

  #collectSwapAccountAssets(
    scope: KnownCaip2ChainId,
    account: string,
    legs: Transaction[],
  ): Map<string, Set<KnownCaip19AssetId>> {
    const accounts = new Map<string, Set<KnownCaip19AssetId>>();
    const add = (address: string, assetId?: KnownCaip19AssetId): void => {
      pushToMapSet(
        accounts,
        address,
        assetId,
        (_key, value) => value === undefined,
      );
    };
    for (const leg of legs) {
      const inner = leg.getRaw();
      // The SDK's Batch validation checks inner envelopes, not each operation's fields.
      Transaction.fromRaw(inner, scope);
      if (inner.TransactionType === XrplTransactionType.TrustSet) {
        add(account, leg.iouAssetIds[0]);
      } else if (inner.TransactionType === XrplTransactionType.Payment) {
        add(inner.Destination, leg.iouAssetIds[0]);
        add(account, leg.iouAssetIds[0]);
        for (const amount of [inner.Amount, inner.SendMax]) {
          if (isIouPaymentAmt(amount)) {
            add(amount.issuer);
          }
        }
        if (isIouPaymentAmt(inner.SendMax)) {
          const { currency, issuer } = inner.SendMax;
          add(account, toCaip19IouAssetId(scope, currency, issuer));
        }
      }
    }
    return accounts;
  }

  async #loadSwapAccounts(
    onChainAccount: OnChainAccount,
    legs: Transaction[],
  ): Promise<OnChainAccount[]> {
    const { accountId, scope } = onChainAccount;
    const accounts = this.#collectSwapAccountAssets(scope, accountId, legs);
    const sourceAssetIds = [...(accounts.get(accountId) ?? [])];
    accounts.delete(accountId);
    const [invokedAccounts] = await Promise.all([
      this.#preloadInvokedAccounts(
        onChainAccount,
        Array.from(accounts, ([address, assetIds]) => ({
          address,
          assetIds: [...assetIds],
        })),
      ),
      sourceAssetIds.length === 0
        ? undefined
        : this.#onChainAccountService.bindAssetsBalancesFromOnChain(
            onChainAccount,
            scope,
            sourceAssetIds,
          ),
    ]);
    return invokedAccounts;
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
   * Whether a still-missing submitted transaction can no longer validate.
   *
   * Per XRPL reliable submission: once the validated ledger index is greater
   * than the transaction's `LastLedgerSequence`, the hash will never appear.
   *
   * @param scope - CAIP-2 network.
   * @param lastLedgerSequence - Submit-time `LastLedgerSequence` bound.
   * @returns `true` when the validated ledger has passed the bound.
   */
  async hasPassedLastLedgerSequence(
    scope: KnownCaip2ChainId,
    lastLedgerSequence: number,
  ): Promise<boolean> {
    const ledgerIndex =
      await this.#networkService.fetchValidatedLedgerIndex(scope);
    return ledgerIndex > lastLedgerSequence;
  }

  /**
   * Looks up a transaction by hash on rippled.
   *
   * For a validated outer `Batch`, also fetches each inner leg (hash from
   * `RawTransaction`) in the outer ledger and rolls up Confirmed / Failed /
   * Submitted — outer `tesSUCCESS` alone is not settlement.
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
    const status = statusFromTxResponse(response);
    const transaction = new Transaction(txJson, scope, { status });
    if (
      status !== TransactionStatus.Confirmed ||
      txJson.TransactionType !== XrplTransactionType.Batch
    ) {
      return transaction;
    }

    // The outer Batch result only confirms that its fee and sequence were processed.
    return new Transaction(txJson, scope, {
      status: await this.#fetchBatchStatus(txId, response, transaction),
    });
  }

  /**
   * Checks that the inner legs committed under the outer Batch in the same ledger.
   *
   * @param txId - Outer Batch hash.
   * @param outer - Validated outer result.
   * @param transaction - Wrapped Batch with its inner legs.
   * @returns The combined settlement status.
   */
  async #fetchBatchStatus(
    txId: string,
    outer: BaseTxResponse,
    transaction: Transaction,
  ): Promise<TransactionStatus> {
    const { ledger_index: ledgerIndex } = outer;
    if (
      transaction.innerTransactions.length === 0 ||
      ledgerIndex === undefined
    ) {
      throw new TransactionDeserializationException({
        cause: new Error(
          `Batch ${txId} response omitted its inner transactions or ledger index`,
        ),
      });
    }
    const statuses = await Promise.all(
      transaction.innerTransactions.map(async (inner) => {
        try {
          const result = await this.#networkService.fetchTransaction(
            hashes.hashSignedTx(inner.getRaw()),
            transaction.scope,
            { ledgerIndex },
          );
          const status = statusFromTxResponse(result);
          if (status === TransactionStatus.Submitted) {
            return status;
          }
          const { meta } = result;
          return result.ledger_index === ledgerIndex &&
            meta !== null &&
            typeof meta === 'object' &&
            typeof meta.ParentBatchID === 'string' &&
            meta.ParentBatchID.toUpperCase() === txId.toUpperCase()
            ? status
            : TransactionStatus.Failed;
        } catch (error) {
          if (error instanceof TransactionNotFoundException) {
            return error.searchedAll === true
              ? TransactionStatus.Failed
              : TransactionStatus.Submitted;
          }
          throw error;
        }
      }),
    );
    if (statuses.includes(TransactionStatus.Failed)) {
      return TransactionStatus.Failed;
    }
    return statuses.includes(TransactionStatus.Submitted)
      ? TransactionStatus.Submitted
      : TransactionStatus.Confirmed;
  }

  async synchronize(
    _activatedAccountPairs: unknown,
    _scope: unknown,
  ): Promise<void> {
    // TODO: Implement this.
  }
}
