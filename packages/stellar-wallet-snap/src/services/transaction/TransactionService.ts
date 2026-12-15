import type { Transaction as KeyringTransaction } from '@metamask/keyring-api';
import type { Logger } from '@metamask/snap-networks-utils';

import type {
  KnownCaip19AssetIdOrSlip44Id,
  KnownCaip19ClassicAssetId,
  KnownCaip19Sep41AssetId,
  KnownCaip19Slip44Id,
  KnownCaip2ChainId,
} from '../../api';
import { AppConfig } from '../../config';
import { isSep41Id, isSlip44Id, trackError } from '../../utils';
import type { AnyErrorConstructor } from '../../utils';
import type { AccountService } from '../account';
import type { Sep41StellarAssetMetadata } from '../asset-metadata';
import type { NetworkService } from '../network';
import {
  AccountNotActivatedException,
  TransactionRetryableException,
} from '../network/exceptions';
import type { OnChainAccount } from '../on-chain-account/OnChainAccount';
import { RelayClient } from '../relay';
import type { ActivatedAccountPair } from '../sync/api';
import type { Wallet } from '../wallet';
import {
  InsufficientBalanceException,
  InvalidAssetForCreateAccountException,
  RequiresMemoException,
} from './exceptions';
import type { KeyringTransactionRequest } from './KeyringTransactionBuilder';
import { KeyringTransactionBuilder } from './KeyringTransactionBuilder';
import { Transaction } from './Transaction';
import type { TransactionBuilder } from './TransactionBuilder';
import { TransactionMapper } from './TransactionMapper';
import type { TransactionRepository } from './TransactionRepository';
import {
  SupportedOperations,
  TransactionSimulator,
} from './TransactionSimulator';
import type { TransactionSimulatorOptions } from './TransactionSimulator';
import { TransactionSynchronizeService } from './TransactionSynchronizeService';
import {
  assertMemoWhenDestinationRequires,
  assertTransactionScope,
  emitAccountTransactionsUpdated,
  isSponsoredTransaction,
} from './utils';

export class TransactionService {
  readonly #logger: Logger;

  readonly #transactionRepository: TransactionRepository;

  readonly #networkService: NetworkService;

  readonly #transactionBuilder: TransactionBuilder;

  readonly #keyringTransactionBuilder: KeyringTransactionBuilder;

  readonly #transactionSynchronizeService: TransactionSynchronizeService;

  readonly #relayClient: RelayClient;

  constructor({
    logger,
    transactionRepository,
    networkService,
    transactionBuilder,
    accountService,
    relayClient,
  }: {
    logger: Logger;
    transactionRepository: TransactionRepository;
    networkService: NetworkService;
    transactionBuilder: TransactionBuilder;
    accountService: AccountService;
    relayClient?: RelayClient;
  }) {
    this.#logger = logger.withPrefix('[🧾 TransactionService]');
    this.#transactionRepository = transactionRepository;
    this.#networkService = networkService;
    this.#transactionBuilder = transactionBuilder;
    this.#keyringTransactionBuilder = new KeyringTransactionBuilder();
    this.#relayClient =
      relayClient ?? new RelayClient({ url: AppConfig.sponsorship.relayUrl });
    const transactionMapper = new TransactionMapper({
      keyringTransactionBuilder: this.#keyringTransactionBuilder,
      logger,
    });
    this.#transactionSynchronizeService = new TransactionSynchronizeService({
      networkService,
      transactionRepository,
      transactionMapper,
      accountService,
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
   * Gets the per-operation inclusion fee for a transaction.
   *
   * @param scope - The CAIP-2 chain ID.
   * @returns A promise that resolves to the inclusion fee in stroops.
   */
  async getBaseFee(scope: KnownCaip2ChainId): Promise<BigNumber> {
    return this.#networkService.getBaseFeeWithCache(scope);
  }

  /**
   * Creates a validated change trust transaction.
   *
   * @param params - The parameters for the transaction.
   * @param params.onChainAccount - The on-chain account.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.assetId - The CAIP-19 classic asset ID.
   * @param params.limit - The limit for the trustline, 0 for delete trustline.
   *
   * @returns A promise that resolves to the validated transaction.
   */
  async createValidatedChangeTrustTransaction(params: {
    onChainAccount: OnChainAccount;
    scope: KnownCaip2ChainId;
    assetId: KnownCaip19ClassicAssetId;
    limit?: string;
  }): Promise<Transaction> {
    const { onChainAccount, scope, assetId, limit } = params;

    const baseFee = await this.getBaseFee(scope);

    const transaction = this.#transactionBuilder.changeTrust({
      onChainAccount,
      assetId,
      scope,
      baseFee: baseFee.toString(),
      limit,
    });

    this.validateTransaction(transaction, onChainAccount, {
      expectedOPTypes: [SupportedOperations.ChangeTrust],
    });

    return transaction;
  }

  /**
   * Creates a validated, sponsored account creation for a snap-held account (0 XLM starting balance).
   *
   * The sponsor is the transaction source. The transaction is returned unsigned: the caller signs it
   * with the new account's key (`EndSponsoringFutureReserves`), and the relay adds the sponsor signature.
   *
   * @param params - The parameters for the transaction.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.newAccountId - Address of the snap-held account to create and sponsor.
   * @returns The validated, unsigned transaction.
   */
  async createValidatedSponsoredAccountTransaction(params: {
    scope: KnownCaip2ChainId;
    newAccountId: string;
  }): Promise<Transaction> {
    const { scope, newAccountId } = params;

    const [baseFee, sponsorAccount] = await Promise.all([
      this.getBaseFee(scope),
      this.#networkService.getAccount(
        AppConfig.sponsorship.sponsorAccountId,
        scope,
      ),
    ]);

    const transaction = this.#transactionBuilder.createSponsoredAccount({
      baseFee: baseFee.toString(),
      scope,
      sponsorAccount,
      newAccountId,
    });

    this.validateTransaction(transaction, sponsorAccount, {
      expectedOPTypes: [SupportedOperations.CreateAccount],
      sponsorFunded: true,
    });

    return transaction;
  }

  /**
   * Creates a validated activation of a snap-held account that opens its first classic trustline in
   * the same sponsored transaction. The sponsor pays the account's base reserves and the trustline reserve.
   *
   * The transaction is returned unsigned: the caller signs it with the new account's key.
   *
   * @param params - The parameters for the transaction.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.newAccountId - Address of the snap-held account to activate.
   * @param params.assetId - The classic asset to open a trustline for.
   * @param params.limit - [optional] limit of the trustline.
   * @returns The validated, unsigned transaction.
   */
  async createValidatedActivatingChangeTrustTransaction(params: {
    scope: KnownCaip2ChainId;
    newAccountId: string;
    assetId: KnownCaip19ClassicAssetId;
    limit?: string;
  }): Promise<Transaction> {
    const { scope, newAccountId, assetId, limit } = params;

    const [baseFee, sponsorAccount] = await Promise.all([
      this.getBaseFee(scope),
      this.#networkService.getAccount(
        AppConfig.sponsorship.sponsorAccountId,
        scope,
      ),
    ]);

    const transaction = this.#transactionBuilder.createActivatingChangeTrust({
      baseFee: baseFee.toString(),
      scope,
      sponsorAccount,
      newAccountId,
      assetId,
      limit,
    });

    this.validateTransaction(transaction, sponsorAccount, {
      expectedOPTypes: [
        SupportedOperations.CreateAccount,
        SupportedOperations.ChangeTrust,
      ],
      sponsorFunded: true,
    });

    return transaction;
  }

  /**
   * Creates a validated send transaction.
   *
   * When `skipExceptions` includes {@link RequiresMemoException}, SEP-29 is skipped
   * during simulation so a draft envelope is available (e.g. RequiresMemo
   * confirmation). Prefer {@link createDraftSendTransactionForConfirm} when the caller
   * also needs to know whether memo recovery UI is required.
   *
   * @param params - The parameters for the transaction.
   * @param params.onChainAccount - The on-chain account.
   * @param params.amount - The amount to send.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.assetId - The CAIP-19 asset ID.
   * @param params.destination - The destination address.
   * @param params.memo - Optional Stellar memo value to attach to the envelope.
   * @param params.skipExceptions - Validation exception constructors to suppress during simulation.
   * @param params.useCache - Whether to use the cache.
   * @returns The validated transaction.
   */
  async createValidatedSendTransaction(params: {
    onChainAccount: OnChainAccount;
    amount: BigNumber;
    scope: KnownCaip2ChainId;
    assetId: KnownCaip19AssetIdOrSlip44Id;
    destination: string;
    memo?: string;
    skipExceptions?: readonly AnyErrorConstructor[];
    useCache?: boolean;
  }): Promise<Transaction> {
    const {
      onChainAccount,
      scope,
      assetId,
      amount,
      destination,
      memo,
      skipExceptions,
      useCache = false,
    } = params;

    let destinationAccount: OnChainAccount | null = null;
    if (onChainAccount.accountId === destination) {
      destinationAccount = onChainAccount;
    } else {
      destinationAccount = await this.#loadActivatedAccountOrNull(
        destination,
        scope,
        useCache,
      );
    }

    const isSep41 = isSep41Id(assetId);

    // If it is SEP-41, run SEP-41 transfer flow to build and validate the transaction
    if (isSep41) {
      // fail early: SEP-41 cannot fund a new account
      if (destinationAccount === null) {
        throw new InvalidAssetForCreateAccountException(assetId);
      }

      return this.#createValidatedSep41Transfer({
        onChainAccount,
        scope,
        assetId,
        amount,
        destination,
        destinationAccount,
        memo,
        skipExceptions,
        useCache,
      });
    }

    // If it is classic asset, run classic asset transfer flow to build and validate the transaction
    return this.#createValidatedClassicAssetTransfer({
      onChainAccount,
      scope,
      assetId,
      amount,
      destination,
      destinationAccount,
      memo,
      skipExceptions,
    });
  }

  /**
   * Builds a confirm-send draft envelope with SEP-29 skipped, then reports whether
   * memo recovery UI is still needed (via {@link assertMemoWhenDestinationRequires}).
   *
   * Thin wrapper over {@link createValidatedSendTransaction}: one skip build, then a
   * cached dest load (warmed by that build) to derive `requiresMemoRecovery`.
   *
   * @param params - The parameters for the draft confirm-send transaction.
   * @param params.onChainAccount - The on-chain account.
   * @param params.amount - The amount to send.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.assetId - The CAIP-19 asset ID.
   * @param params.destination - The destination address.
   * @param params.memo - Optional Stellar memo value to attach to the envelope.
   * @param params.useCache - Whether to use the cache.
   * @returns The draft transaction and whether the confirmation should show RequiresMemo recovery.
   */
  async createDraftSendTransactionForConfirm(params: {
    onChainAccount: OnChainAccount;
    amount: BigNumber;
    scope: KnownCaip2ChainId;
    assetId: KnownCaip19AssetIdOrSlip44Id;
    destination: string;
    memo?: string;
    useCache?: boolean;
  }): Promise<{ transaction: Transaction; requiresMemoRecovery: boolean }> {
    const { onChainAccount, scope, destination } = params;

    const transaction = await this.createValidatedSendTransaction({
      ...params,
      skipExceptions: [RequiresMemoException],
    });

    let requiresMemoRecovery = false;
    // SEP-29 / SEP-37 apply to inbound payments from other accounts; skip self-payments.
    // Dest was loaded during the draft build; useCache avoids a second Horizon round-trip.
    if (onChainAccount.accountId !== destination) {
      const destinationAccount = await this.#loadActivatedAccountOrNull(
        destination,
        scope,
        true,
      );
      if (destinationAccount !== null) {
        try {
          assertMemoWhenDestinationRequires(
            transaction,
            destinationAccount.accountId,
            destinationAccount.requiresMemo,
          );
        } catch (error: unknown) {
          if (error instanceof RequiresMemoException) {
            requiresMemoRecovery = true;
          } else {
            throw error;
          }
        }
      }
    }

    return { transaction, requiresMemoRecovery };
  }

  /**
   * Creates a validated SEP-41 transfer transaction (Soroban contract transfer).
   *
   * @param params - The parameters for the transaction.
   * @param params.onChainAccount - The on-chain account.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.assetId - The CAIP-19 SEP-41 asset ID.
   * @param params.amount - The amount to send.
   * @param params.destination - The destination address.
   * @param params.destinationAccount - The destination account.
   * @param params.memo - Optional Stellar memo value to attach to the envelope.
   * @param params.skipExceptions - Validation exception constructors to suppress during simulation.
   * @param params.useCache - When `true`, reuses a cached SEP-41 simulation keyed by
   * asset, sender, recipient, and scope (not amount). Use only for preflight checks
   * such as amount-input validation, where the caller needs fee/balance feedback on
   * every keystroke without an RPC call per amount. Balance is checked locally before
   * simulation, so insufficient funds still fail fast. When `false` (default), always
   * simulates fresh so the returned transaction is safe to sign and submit.
   * @returns A promise that resolves to the validated transaction.
   */
  async #createValidatedSep41Transfer(params: {
    onChainAccount: OnChainAccount;
    scope: KnownCaip2ChainId;
    assetId: KnownCaip19Sep41AssetId;
    amount: BigNumber;
    destination: string;
    destinationAccount: OnChainAccount;
    memo?: string;
    skipExceptions?: readonly AnyErrorConstructor[];
    useCache: boolean;
  }): Promise<Transaction> {
    const {
      onChainAccount,
      scope,
      assetId,
      amount,
      destination,
      destinationAccount,
      memo,
      skipExceptions,
      useCache,
    } = params;

    const baseFee = await this.getBaseFee(scope);

    let transaction = this.#transactionBuilder.sep41Transfer({
      onChainAccount,
      scope,
      assetId,
      amount,
      destination,
      baseFee,
      memo,
    });

    // Use getRawAsset so we only fetch when the asset is absent from the State.
    // Use getAsset hides zero-balance SEP-41 entries and would trigger a redundant on-chain fetch.
    if (!onChainAccount.getRawAsset(assetId)) {
      const onChainBalance = await this.#networkService.getSep41AssetBalances({
        accounts: [onChainAccount.accountId],
        assetIds: [assetId],
        scope,
      });
      onChainAccount.setAsset(assetId, {
        balance:
          onChainBalance?.[onChainAccount.accountId]?.[assetId] ??
          new BigNumber(0),
        // We don't need symbol/decimals for a SEP-41 asset here; simulation
        // does not use them.
        symbol: '',
        decimals: 0,
      });
    }

    // Simulation will throw an error if the balance is less than the sending amount,
    // so we can fail early here.
    if (onChainAccount.getRawAsset(assetId)?.balance.lt(amount)) {
      throw new InsufficientBalanceException(
        onChainAccount.getRawAsset(assetId)?.balance.toString() ?? '0',
        amount.toString(),
        assetId,
      );
    }

    // Simulate to attach the Soroban resource fee and footprint..
    transaction = await this.#networkService.simulateSep41TransferWithCache({
      transaction,
      scope,
      assetId,
      fromAccountId: onChainAccount.accountId,
      toAccountId: destination,
      // With useCache=true the cached XDR may carry a stale amount or sequence;
      // Callers must only use that path for preflight (e.g. onAmountInput), not signing.
      refreshCache: !useCache,
    });

    this.validateTransaction(transaction, onChainAccount, {
      expectedOPTypes: [SupportedOperations.InvokeHostFunction],
      preloadedAccounts: destinationAccount ? [destinationAccount] : undefined,
      skipExceptions,
    });

    return transaction;
  }

  /**
   * Creates a validated classic asset transfer transaction.
   * Classic assets use the chain's native transfer mechanism.
   * If the destination is not activated, a `createAccount` operation can only
   * be added for slip44/native asset transfers. For non-slip44 classic assets,
   * the destination account must already be activated or an
   * `InvalidAssetForCreateAccountException` will be thrown.
   * If the destination is activated, a payment operation will be added to the
   * transaction.
   *
   * @param params - The parameters for the transaction.
   * @param params.onChainAccount - The on-chain account.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.assetId - The CAIP-19 classic asset ID.
   * @param params.amount - The amount to send.
   * @param params.destination - The destination address.
   * @param params.destinationAccount - The destination account.
   * @param params.memo - Optional Stellar memo value to attach to the envelope.
   * @param params.skipExceptions - Validation exception constructors to suppress during simulation.
   * @returns A promise that resolves to the validated transaction.
   */
  async #createValidatedClassicAssetTransfer(params: {
    onChainAccount: OnChainAccount;
    scope: KnownCaip2ChainId;
    assetId: KnownCaip19ClassicAssetId | KnownCaip19Slip44Id;
    amount: BigNumber;
    destination: string;
    destinationAccount: OnChainAccount | null;
    memo?: string;
    skipExceptions?: readonly AnyErrorConstructor[];
  }): Promise<Transaction> {
    const {
      onChainAccount,
      scope,
      assetId,
      amount,
      destinationAccount,
      destination,
      memo,
      skipExceptions,
    } = params;

    const isDestinationActivated = destinationAccount !== null;

    // fail early: classic issued assets cannot fund a new account
    if (!isDestinationActivated && !isSlip44Id(assetId)) {
      throw new InvalidAssetForCreateAccountException(assetId);
    }

    const baseFee = await this.getBaseFee(scope);

    const transaction = this.#transactionBuilder.transfer({
      onChainAccount,
      scope,
      assetId,
      amount,
      destination: {
        address: destination,
        isActivated: isDestinationActivated,
      },
      baseFee,
      memo,
    });

    this.validateTransaction(transaction, onChainAccount, {
      expectedOPTypes: isDestinationActivated
        ? [SupportedOperations.Payment]
        : [SupportedOperations.CreateAccount],
      preloadedAccounts: destinationAccount ? [destinationAccount] : undefined,
      skipExceptions,
    });

    return transaction;
  }

  /**
   * Creates a validated swap transaction from a Base64 encoded XDR.
   *
   * @param params - The parameters for the transaction.
   * @param params.onChainAccount - The on-chain account.
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.xdr - The Base64 encoded XDR of the transaction.
   * @returns A promise that resolves to the validated transaction.
   */
  async createValidatedSwapTransaction(params: {
    onChainAccount: OnChainAccount;
    scope: KnownCaip2ChainId;
    xdr: string;
  }): Promise<Transaction> {
    const { onChainAccount, scope, xdr } = params;

    const transaction = Transaction.fromXdr({
      xdr,
      scope,
    });

    // Bridge API swap transaction already includes the fee — we trust it and do not recalculate.
    // For Soroban invokes, computingFee simulates the transaction to validate it.
    await this.computingFee(transaction);

    const preloadedAccounts = await this.#getPreloadedAccounts(
      transaction,
      onChainAccount,
    );

    this.validateTransaction(transaction, onChainAccount, {
      expectedOPTypes: [
        SupportedOperations.Payment,
        SupportedOperations.PathPayment,
        SupportedOperations.InvokeHostFunction,
        SupportedOperations.ChangeTrust,
      ],
      preloadedAccounts,
    });

    return transaction;
  }

  async #getPreloadedAccounts(
    transaction: Transaction,
    onChainAccount: OnChainAccount,
  ): Promise<OnChainAccount[]> {
    // get the participating accounts Id that are not the source account,
    // as we already preloaded the source account
    const participatingAccounts: string[] = transaction.hasInvokeHostFunction
      ? []
      : transaction.participatingAccounts.filter(
          (accountId) => accountId !== onChainAccount.accountId,
        );

    const preloadedAccounts =
      await this.#networkService.loadOnChainAccountsSafe(
        participatingAccounts,
        transaction.scope,
      );

    return preloadedAccounts.filter(
      (account): account is OnChainAccount => account !== null,
    );
  }

  async #loadActivatedAccountOrNull(
    accountAddress: string,
    scope: KnownCaip2ChainId,
    useCache: boolean = false,
  ): Promise<OnChainAccount | null> {
    try {
      return await this.#networkService.loadOnChainAccountWithCache(
        accountAddress,
        scope,
        !useCache,
      );
    } catch (error: unknown) {
      if (error instanceof AccountNotActivatedException) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Create and save a pending keyring transaction.
   *
   * @param request - The request {@link KeyringTransactionRequest} to create the pending transaction for.
   * @returns A promise that resolves to the pending transaction.
   */
  async savePendingKeyringTransaction(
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
  async savePendingKeyringTransactionSafe(
    request: KeyringTransactionRequest,
  ): Promise<KeyringTransaction | null> {
    try {
      return await this.savePendingKeyringTransaction(request);
    } catch (error: unknown) {
      await trackError(error);

      this.#logger.error('Failed to save pending transaction', { error });
      return null;
    }
  }

  /**
   * Computes the fee for a transaction.
   *
   * @param transaction - The transaction to compute the fee for.
   * @returns A promise that resolves to the transaction with the computed fee.
   */
  async computingFee(transaction: Transaction): Promise<Transaction> {
    if (transaction.hasInvokeHostFunction) {
      const simulatedTransaction =
        await this.#networkService.simulateTransaction(
          transaction,
          transaction.scope,
        );
      return simulatedTransaction;
    }
    return transaction;
  }

  /**
   * Runs local fee/balance/operation simulation for a transaction against the given ledger snapshot.
   * Delegates to {@link TransactionSimulator.simulate}; throws the same validation exceptions.
   *
   * @param transaction - The transaction to validate.
   * @param onChainAccount - The on-chain account to validate against.
   * @param options - Optional options for the transaction validation {@link TransactionSimulatorOptions}.
   * @throws {TransactionScopeNotMatchException} When {@link OnChainAccount.scope} does not match {@link Transaction.scope}.
   * @throws {TransactionExpireException} When the transaction time bound has passed.
   * @throws {TransactionValidationException} When the transaction cannot be validated.
   */
  validateTransaction(
    transaction: Transaction,
    onChainAccount: OnChainAccount,
    options?: TransactionSimulatorOptions,
  ): void {
    const simulator = new TransactionSimulator();
    simulator.simulate(transaction, onChainAccount, options);
  }

  /**
   * Submits a signed transaction.
   * When the transaction fails with `txBadSeq`, reloads the account sequence, rebuilds (including Soroban
   * `sorobanData` when present), re-signs once, and retries **only when** the transaction source matches
   * the resolved {@link OnChainAccount}'s `accountId` (this account consumes sequence).
   * If the source is another account, `txBadSeq` is rethrown: sequence must be fixed on their side and the envelope re-signed.
   *
   * @param params - Options object.
   * @param params.wallet - Wallet used to sign; for automatic retry, must be the transaction source account.
   * @param params.onChainAccount - On-chain account for the signing account (sequence bump on `txBadSeq` retry).
   * @param params.scope - The CAIP-2 chain ID.
   * @param params.transaction - The signed transaction (same envelope used as the rebuild template on retry).
   * @param params.pollTransaction - If true, wait for RPC terminal status after submit.
   * @returns A promise that resolves to the transaction hash.
   * @throws {TransactionScopeNotMatchException} When `scope` does not match {@link Transaction.scope} (from {@link assertTransactionScope} before submit).
   * @throws {TransactionRetryableException} When RPC returns `txBadSeq` (one rebuild+retry when the tx source matches `onChainAccount`).
   * @throws {TransactionSendException} When submission fails for other RPC reasons.
   * @throws {TransactionPollException} When `pollTransaction` is true and polling does not end in SUCCESS.
   */
  async sendTransaction(params: {
    wallet: Wallet;
    onChainAccount?: OnChainAccount;
    scope: KnownCaip2ChainId;
    transaction: Transaction;
    pollTransaction?: boolean;
  }): Promise<string> {
    const {
      wallet,
      onChainAccount,
      scope,
      transaction: templateTransaction,
    } = params;

    assertTransactionScope(templateTransaction, scope);

    const pollTransaction = params.pollTransaction ?? false;

    // DEV-ONLY sponsored mode: the user-signed envelope is handed to the relay, which co-signs
    // sponsorship sandwiches as the sponsor, fee-bumps the envelope and submits it. The relay does not rebuild the envelope, so no txBadSeq retry happens here.
    if (
      AppConfig.sponsorship.gasEnabled ||
      isSponsoredTransaction(templateTransaction)
    ) {
      const hash = await this.#relayClient.submitTransaction({
        transactionXdr: templateTransaction.getRaw().toXDR(),
        scope,
        payFee: AppConfig.sponsorship.gasEnabled ? 'sponsor' : 'user',
      });
      return pollTransaction
        ? this.#networkService.pollTransaction(hash, scope)
        : hash;
    }

    const sendOnce = async (transaction: Transaction): Promise<string> =>
      this.#networkService.send({
        transaction,
        scope,
        pollTransaction,
      });

    try {
      return await sendOnce(templateTransaction);
    } catch (error: unknown) {
      if (error instanceof TransactionRetryableException) {
        const txSource = templateTransaction.sourceAccount;
        if (
          onChainAccount === undefined ||
          txSource !== onChainAccount.accountId
        ) {
          this.#logger.warn(
            'transaction failed with txBadSeq but transaction source does not match wallet; cannot bump sequence.',
          );
          throw error;
        }

        const freshAccount = await this.#networkService.getAccount(
          onChainAccount.accountId,
          scope,
        );

        const newTransaction = this.#transactionBuilder.rebuildTxnWithNewSeq({
          transaction: templateTransaction,
          sequenceNumber: freshAccount.sequenceNumber,
        });

        wallet.signTransaction(newTransaction);

        return await sendOnce(newTransaction);
      }
      throw error;
    }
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
   * Pulls transaction history from the network and reconciles local snap state.
   * Delegates to {@link TransactionSynchronizeService}; intended for use from
   * {@link SynchronizeService.synchronize}.
   *
   * @param activatedAccountPairs - Activated keyring/on-chain account pairs whose history will be synced.
   * @param scope - Network scope for Horizon fetches.
   * @param sep41Assets - Preloaded SEP-41 assets from {@link SynchronizeService}.
   */
  async synchronize(
    activatedAccountPairs: ActivatedAccountPair[],
    scope: KnownCaip2ChainId,
    sep41Assets: Sep41StellarAssetMetadata[],
  ): Promise<void> {
    await this.#transactionSynchronizeService.synchronize(
      activatedAccountPairs,
      scope,
      sep41Assets,
    );
  }
}
