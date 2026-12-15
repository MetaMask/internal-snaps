import { TransactionType } from '@metamask/keyring-api';
import { DEFAULT_METAMASK_ORIGIN } from '@metamask/snap-networks-utils';
import type {
  AnalyticsService,
  Logger,
  TransactionEventProperties,
} from '@metamask/snap-networks-utils';
import { UserRejectedRequestError } from '@metamask/snaps-sdk';
import { ensureError } from '@metamask/utils';

import { AppConfig } from '../../config';
import type { StellarKeyringAccount } from '../../services/account';
import type {
  AssetMetadataService,
  StellarAssetMetadata,
} from '../../services/asset-metadata';
import { AccountNotActivatedException } from '../../services/network';
import type { OnChainAccount } from '../../services/on-chain-account';
import {
  KeyringTransactionType,
  TrustlineNotFoundException,
} from '../../services/transaction';
import type {
  Transaction,
  TransactionService,
} from '../../services/transaction';
import type { Wallet } from '../../services/wallet';
import {
  ConfirmationInterfaceKey,
  FetchStatus,
} from '../../ui/confirmation/api';
import type { TransactionConfirmationResult } from '../../ui/confirmation/api';
import type { ConfirmationUXController } from '../../ui/confirmation/controller';
import { parseTransactionConfirmationResult } from '../../ui/confirmation/utils';
import { render as renderAccountActivationPrompt } from '../../ui/confirmation/views/AccountActivationPrompt/render';
import type { AccountResolver } from '../accountResolver';
import { RESOLVE_ACCOUNT_KEYRING_AND_WALLET } from '../accountResolver';
import { TrackTransactionHandler } from '../cronjob/trackTransaction';
import type {
  ChangeTrustOptJsonRpcRequest,
  ChangeTrustOptJsonRpcResponse,
} from './api';
import {
  ChangeTrustOptAction,
  ChangeTrustOptJsonRpcRequestStruct,
  ChangeTrustOptJsonRpcResponseStruct,
} from './api';
import { BaseClientRequestHandler } from './base';
import {
  assertRefreshedTransactionFeeWithinBuffer,
  getTxnErrorMessageKey,
} from './utils';

/**
 * Account context for a change-trust request. `onChainAccount` is `undefined` when the account
 * is not activated yet and the trustline activates it.
 */
type ChangeTrustAccount = {
  account: StellarKeyringAccount;
  wallet: Wallet;
  onChainAccount: OnChainAccount | undefined;
};

export class ChangeTrustOptHandler extends BaseClientRequestHandler<
  ChangeTrustOptJsonRpcRequest,
  ChangeTrustOptJsonRpcResponse
> {
  readonly #transactionService: TransactionService;

  readonly #assetMetadataService: AssetMetadataService;

  readonly #confirmationUIController: ConfirmationUXController;

  readonly #analyticsService: AnalyticsService;

  readonly #accountResolver: AccountResolver;

  constructor({
    logger,
    accountResolver,
    transactionService,
    assetMetadataService,
    confirmationUIController,
    analyticsService,
  }: {
    logger: Logger;
    accountResolver: AccountResolver;
    assetMetadataService: AssetMetadataService;
    transactionService: TransactionService;
    confirmationUIController: ConfirmationUXController;
    analyticsService: AnalyticsService;
  }) {
    const prefixedLogger = logger.withPrefix('[💼 ChangeTrustOptHandler]');
    super({
      accountResolver,
      logger: prefixedLogger,
      requestStruct: ChangeTrustOptJsonRpcRequestStruct,
      responseStruct: ChangeTrustOptJsonRpcResponseStruct,
    });
    this.#transactionService = transactionService;
    this.#assetMetadataService = assetMetadataService;
    this.#confirmationUIController = confirmationUIController;
    this.#analyticsService = analyticsService;
    this.#accountResolver = accountResolver;
  }

  /**
   * Activates the account through its first trustline when sponsored trustlines are on, otherwise shows
   * the account activation prompt and returns `{ status: false }` so the client can treat it as an expected outcome.
   *
   * @param error - The account not activated error.
   * @param request - The JSON-RPC request that triggered resolution.
   * @returns The activation result when the trustline activates the account, otherwise `{ status: false }` after the user dismisses the funding prompt.
   */
  protected override async handleAccountNotActivatedError(
    error: AccountNotActivatedException,
    request: ChangeTrustOptJsonRpcRequest,
  ): Promise<ChangeTrustOptJsonRpcResponse> {
    if (this.#canActivateWithTrustline(request)) {
      // The sponsored activation opens the trustline in the same transaction that creates the account.
      return this.execute(await this.#resolveKeyringAccount(request), request);
    }
    await renderAccountActivationPrompt(error.address);
    return { status: false };
  }

  /**
   * Handles trustline opt-in/opt-out requests.
   *
   * @param resolvedAccount - The resolved and activated account.
   * @param request - JSON-RPC request containing `scope`, `assetId`, `action`, and optional `limit`.
   * @returns A `ChangeTrustOptJsonRpcResponse`:
   * - `{ status: true, transactionId }` when the transaction is built, signed, and submitted.
   * - `{ status: true }` when preflight finds an existing classic trustline with limit greater than zero for an add request.
   * @throws {TrustlineNotFoundException} If an opt-out trustline disappears after confirmation.
   * @throws {TransactionValidationException} If validation fails after the user confirms (for example a refreshed fee beyond the allowed buffer).
   * @throws {UserRejectedRequestError} If the user rejects a valid confirmation, or after the pre-submit error confirmation is dismissed (that dialog only supports reject).
   */
  protected async execute(
    resolvedAccount: ChangeTrustAccount,
    request: ChangeTrustOptJsonRpcRequest,
  ): Promise<ChangeTrustOptJsonRpcResponse> {
    const { scope, assetId, action } = request.params;
    const { account, wallet, onChainAccount } = resolvedAccount;

    // Safeguard to ensure we use the correct limit for delete
    const limitForTx =
      action === ChangeTrustOptAction.Delete ? '0' : request.params.limit;

    const assetMetadata = await this.#assetMetadataService.resolve(assetId);

    let transaction: Transaction;
    try {
      // Quit early if the opt-in is already redundant (throws for a missing opt-out trustline).
      if (!this.#isChangeTrustOpNeeded(onChainAccount, request)) {
        return {
          status: true,
        };
      }

      transaction = await this.#createTransaction({
        request,
        wallet,
        onChainAccount,
        limit: limitForTx,
      });
    } catch (error: unknown) {
      await this.#displayDialogWithErrorMessage({
        request,
        account,
        assetMetadata,
        error,
      });
      // The error confirmation only supports dismiss, so abort as a user rejection.
      throw ensureError(new UserRejectedRequestError());
    }

    const transactionType =
      action === ChangeTrustOptAction.Add
        ? TransactionType.TokenApprove
        : TransactionType.TokenDisapprove;

    const trackingProperties: TransactionEventProperties = {
      origin: DEFAULT_METAMASK_ORIGIN,
      accountType: account.type,
      chainIdCaip: scope,
      transactionType,
    };

    await this.#analyticsService.trackTransactionAdded(trackingProperties);

    const { confirmed, securityProperties } = await this.#confirmChangeTrustOpt(
      {
        request,
        account,
        assetMetadata,
        fee: transaction.totalFee.toString(),
        action,
        transaction,
      },
    );

    const decisionProperties: TransactionEventProperties = {
      ...trackingProperties,
      ...securityProperties,
    };

    if (!confirmed) {
      await this.#analyticsService.trackTransactionRejected(decisionProperties);
      throw ensureError(new UserRejectedRequestError());
    }

    await this.#analyticsService.trackTransactionApproved(decisionProperties);

    const refreshed = await this.#refreshTransactionAfterConfirmation({
      request,
      confirmedTransaction: transaction,
      limit: limitForTx,
    });

    if (refreshed === null) {
      // The requested opt-in became redundant while the dialog was open; finish without submitting.
      return {
        status: true,
      };
    }

    const {
      wallet: refreshedWallet,
      onChainAccount: refreshedOnChainAccount,
      transaction: refreshedTransaction,
    } = refreshed;

    refreshedWallet.signTransaction(refreshedTransaction);

    const transactionId = await this.#transactionService.sendTransaction({
      wallet: refreshedWallet,
      onChainAccount: refreshedOnChainAccount,
      scope,
      transaction: refreshedTransaction,
    });

    await this.#analyticsService.trackTransactionSubmitted(decisionProperties);

    await this.#transactionService.savePendingKeyringTransactionSafe({
      type:
        action === ChangeTrustOptAction.Add
          ? KeyringTransactionType.ChangeTrustOptIn
          : KeyringTransactionType.ChangeTrustOptOut,
      request: {
        txId: transactionId,
        account,
        scope,
        asset: {
          type: assetId,
          unit: assetMetadata.symbol,
          // Change trust does not affect the amount.
          amount: '0',
          fungible: true as const,
        },
      },
    });

    await TrackTransactionHandler.scheduleBackgroundEvent({
      txId: transactionId,
      // Change trust affects only the sender account.
      accountIdsOrAddresses: [account.id],
      scope,
      transactionType,
      ...(securityProperties ? { securityProperties } : {}),
    });

    return {
      status: true,
      transactionId,
    };
  }

  /**
   * Whether the change-trust operation still needs to run for the given on-chain state.
   *
   * Used both before showing the dialog and after confirmation (against freshly
   * resolved state), so a redundant opt-in is short-circuited and a missing opt-out
   * trustline is rejected consistently.
   *
   * @param onChainAccount - The on-chain account to evaluate.
   * @param request - The change-trust request.
   * @returns `false` when an opt-in is redundant (line already present with limit > 0), otherwise `true`.
   * @throws {TrustlineNotFoundException} If an opt-out targets a trustline that does not exist.
   */
  #isChangeTrustOpNeeded(
    onChainAccount: OnChainAccount | undefined,
    request: ChangeTrustOptJsonRpcRequest,
  ): boolean {
    const { assetId, action } = request.params;

    // An unactivated account has no trustlines yet, so an opt-in is always needed.
    if (onChainAccount === undefined) {
      return true;
    }

    if (action === ChangeTrustOptAction.Add) {
      const asset = onChainAccount.getAsset(assetId);
      if (asset?.limit?.gt(0)) {
        return false;
      }
    }

    if (
      action === ChangeTrustOptAction.Delete &&
      !onChainAccount.hasAsset(assetId)
    ) {
      throw new TrustlineNotFoundException(assetId, onChainAccount.accountId);
    }

    return true;
  }

  async #refreshTransactionAfterConfirmation(params: {
    request: ChangeTrustOptJsonRpcRequest;
    confirmedTransaction: Transaction;
    limit?: string;
  }): Promise<{
    wallet: Wallet;
    onChainAccount: OnChainAccount | undefined;
    transaction: Transaction;
  } | null> {
    const { request, confirmedTransaction, limit } = params;
    // Resolve again after the user confirms so sequence, balances, and fees are fresh before signing.
    // sendTransaction still handles txBadSeq races that happen after this refresh.
    const { wallet, onChainAccount } =
      await this.#resolveForChangeTrust(request);

    // The opt-in may have become redundant while the dialog was open (throws for a missing opt-out trustline).
    if (!this.#isChangeTrustOpNeeded(onChainAccount, request)) {
      return null;
    }

    const refreshedTransaction = await this.#createTransaction({
      request,
      wallet,
      onChainAccount,
      limit,
    });

    // Allow a small fee drift vs the open-time draft; larger increases fail closed.
    assertRefreshedTransactionFeeWithinBuffer({
      confirmedTransaction,
      refreshedTransaction,
    });

    return {
      wallet,
      onChainAccount,
      transaction: refreshedTransaction,
    };
  }

  async #confirmChangeTrustOpt(params: {
    request: ChangeTrustOptJsonRpcRequest;
    account: StellarKeyringAccount;
    assetMetadata: StellarAssetMetadata;
    fee: string;
    action: ChangeTrustOptAction;
    transaction: Transaction;
  }): Promise<TransactionConfirmationResult> {
    return params.action === ChangeTrustOptAction.Delete
      ? await this.#confirmSignChangeTrustOptOut(params)
      : await this.#confirmSignChangeTrustOptIn(params);
  }

  async #confirmSignChangeTrustOptIn(params: {
    request: ChangeTrustOptJsonRpcRequest;
    account: StellarKeyringAccount;
    assetMetadata: StellarAssetMetadata;
    fee: string;
    transaction: Transaction;
  }): Promise<TransactionConfirmationResult> {
    return this.#confirmSignChangeTrust({
      ...params,
      confirmationInterfaceKey: ConfirmationInterfaceKey.ChangeTrustlineOptIn,
    });
  }

  async #confirmSignChangeTrustOptOut(params: {
    request: ChangeTrustOptJsonRpcRequest;
    account: StellarKeyringAccount;
    assetMetadata: StellarAssetMetadata;
    fee: string;
    transaction: Transaction;
  }): Promise<TransactionConfirmationResult> {
    return this.#confirmSignChangeTrust({
      ...params,
      confirmationInterfaceKey: ConfirmationInterfaceKey.ChangeTrustlineOptOut,
    });
  }

  async #confirmSignChangeTrust(params: {
    request: ChangeTrustOptJsonRpcRequest;
    account: StellarKeyringAccount;
    assetMetadata: StellarAssetMetadata;
    fee: string;
    transaction: Transaction;
    confirmationInterfaceKey:
      | typeof ConfirmationInterfaceKey.ChangeTrustlineOptIn
      | typeof ConfirmationInterfaceKey.ChangeTrustlineOptOut;
  }): Promise<TransactionConfirmationResult> {
    const {
      request,
      account,
      assetMetadata,
      fee,
      transaction,
      confirmationInterfaceKey,
    } = params;
    const { scope } = request.params;
    const xdr = transaction.getRaw().toXdr();

    const confirmationResult =
      await this.#confirmationUIController.renderConfirmationDialog({
        origin: DEFAULT_METAMASK_ORIGIN,
        scope,
        renderContext: {
          account,
          assetMetadata,
          // An activation is sourced by the sponsor, so the sponsor pays the fee.
          paidBySponsor:
            transaction.sourceAccount ===
            AppConfig.sponsorship.sponsorAccountId,
        },
        fee,
        interfaceKey: confirmationInterfaceKey,
        // localSimulation drives re-validation only; a trustline op moves no
        // balance, so there are no estimated changes to seed or display (we
        // intentionally pass no initialScan).
        renderOptions: {
          loadPrice: true,
          securityScanning: true,
          localSimulation: true,
        },
        securityScanRequest: {
          accountAddress: account.address,
          transaction: xdr,
        },
        transactionValidationRequest: {
          accountId: account.id,
          transaction: xdr,
          request,
        },
      });

    return parseTransactionConfirmationResult(confirmationResult);
  }

  /**
   * Shows the change-trust confirmation with the validation error and no
   * fee/price estimates, so the user can see why the request cannot proceed.
   *
   * @param params - The change-trust request context and validation error.
   * @param params.request - The original changeTrustOpt JSON-RPC request.
   * @param params.account - The sender keyring account.
   * @param params.assetMetadata - Metadata for the asset being opted in or out.
   * @param params.error - The pre-submit validation error to display.
   */
  async #displayDialogWithErrorMessage(params: {
    request: ChangeTrustOptJsonRpcRequest;
    account: StellarKeyringAccount;
    assetMetadata: StellarAssetMetadata;
    error: unknown;
  }): Promise<void> {
    const { request, account, assetMetadata, error } = params;
    const { scope, action } = request.params;

    this.logger.error('Error validating change trustline transaction:', error);

    await this.#confirmationUIController.renderConfirmationDialog({
      origin: DEFAULT_METAMASK_ORIGIN,
      scope,
      renderContext: {
        account,
        assetMetadata,
        transactionsFetchStatus: FetchStatus.Error,
        errorMessage: getTxnErrorMessageKey(error, account.address),
      },
      fee: '',
      interfaceKey:
        action === ChangeTrustOptAction.Delete
          ? ConfirmationInterfaceKey.ChangeTrustlineOptOut
          : ConfirmationInterfaceKey.ChangeTrustlineOptIn,
      renderOptions: {
        loadPrice: false,
        securityScanning: false,
        localSimulation: false,
      },
    });
  }

  async #createTransaction(params: {
    request: ChangeTrustOptJsonRpcRequest;
    wallet: Wallet;
    onChainAccount: OnChainAccount | undefined;
    limit?: string;
  }): Promise<Transaction> {
    const {
      request: {
        params: { scope, assetId },
      },
      wallet,
      onChainAccount,
      limit,
    } = params;

    if (onChainAccount === undefined) {
      return this.#transactionService.createValidatedActivatingChangeTrustTransaction(
        { scope, newAccountId: wallet.address, assetId, limit },
      );
    }

    return this.#transactionService.createValidatedChangeTrustTransaction({
      onChainAccount,
      assetId,
      scope,
      limit,
    });
  }
  /**
   * Whether an opt-in on an unactivated account can activate it: adding a trustline on a snap-held
   * account, with sponsored trustlines enabled.
   *
   * @param request - The change-trust request.
   * @returns `true` when the sponsored activation applies.
   */
  #canActivateWithTrustline(request: ChangeTrustOptJsonRpcRequest): boolean {
    return (
      request.params.action === ChangeTrustOptAction.Add &&
      AppConfig.sponsorship.trustlinesEnabled
    );
  }

  /**
   * Resolves the keyring account and its wallet without loading its on-chain state.
   *
   * @param request - The change-trust request.
   * @returns The keyring account and wallet; `onChainAccount` is `undefined`.
   */
  async #resolveKeyringAccount(
    request: ChangeTrustOptJsonRpcRequest,
  ): Promise<ChangeTrustAccount> {
    const { account, wallet } = await this.#accountResolver.resolveAccount({
      accountId: this.getAccountId(request),
      scope: this.getScope(request),
      options: RESOLVE_ACCOUNT_KEYRING_AND_WALLET,
    });
    return { account, wallet, onChainAccount: undefined };
  }

  /**
   * Resolves the account for a change-trust request. An unactivated account resolves without its
   * on-chain state when it can be activated by the trustline, so the request can still proceed.
   *
   * @param request - The change-trust request.
   * @returns The account, wallet and, when activated, its on-chain state.
   */
  async #resolveForChangeTrust(
    request: ChangeTrustOptJsonRpcRequest,
  ): Promise<ChangeTrustAccount> {
    try {
      return await this.resolveAccount(request);
    } catch (error: unknown) {
      if (
        error instanceof AccountNotActivatedException &&
        this.#canActivateWithTrustline(request)
      ) {
        return this.#resolveKeyringAccount(request);
      }
      throw error;
    }
  }
}
