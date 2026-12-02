import { TransactionType } from '@metamask/keyring-api';
import { DEFAULT_METAMASK_ORIGIN } from '@metamask/snap-networks-utils';
import type { AnalyticsService, Logger } from '@metamask/snap-networks-utils';

import type { XrplKeyringAccount } from '../../services/account';
import type { AssetMetadataService } from '../../services/asset-metadata';
import type { AccountNotActivatedException } from '../../services/network';
import type {
  OnChainAccount,
  OnChainAccountService,
} from '../../services/on-chain-account';
import { KeyringTransactionType } from '../../services/transaction';
import type {
  KeyringTransactionRequest,
  Transaction,
  TransactionService,
} from '../../services/transaction';
import {
  ConfirmationInterfaceKey,
  FetchStatus,
} from '../../ui/confirmation/api';
import type { ConfirmationUXController } from '../../ui/confirmation/controller';
import { render as renderAccountActivationPrompt } from '../../ui/confirmation/views/AccountActivationPrompt/render';
import type { AccountResolver } from '../accountResolver';
import type { TrackTransactionParams } from '../cronjob/api';
import type {
  ChangeMptOptJsonRpcRequest,
  ChangeMptOptJsonRpcResponse,
} from './api';
import {
  ChangeMptOptJsonRpcRequestStruct,
  ChangeMptOptJsonRpcResponseStruct,
} from './api';
import type {
  BaseExecutionContext,
  BuildPendingTransactionContext,
  ConfirmDialogContext,
  ConfirmDialogResult,
  CreateTxContext,
  DraftResult,
  ShowErrorDialogContext,
} from './base/baseConfirm';
import { BaseConfirmHandler } from './base/baseConfirm';
import { getTxnErrorMessageKey } from './utils';

/**
 * Confirms and submits XRPL MPTokenAuthorize opt-in / opt-out.
 *
 * MPTokenAuthorize does not move token balances, so the confirm dialog does
 * not seed an estimate / `initialScan` block. `localSimulation` still
 * re-validates.
 */
export class ChangeMptOptHandler extends BaseConfirmHandler<
  ChangeMptOptJsonRpcRequest,
  ChangeMptOptJsonRpcResponse
> {
  constructor({
    logger,
    accountResolver,
    transactionService,
    assetMetadataService,
    confirmationUIController,
    analyticsService,
    onChainAccountService,
  }: {
    logger: Logger;
    accountResolver: AccountResolver;
    assetMetadataService: AssetMetadataService;
    transactionService: TransactionService;
    confirmationUIController: ConfirmationUXController;
    analyticsService: AnalyticsService;
    onChainAccountService: OnChainAccountService;
  }) {
    super({
      accountResolver,
      logger: logger.withPrefix('[💼 ChangeMptOptHandler]'),
      transactionService,
      assetMetadataService,
      confirmationUIController,
      analyticsService,
      onChainAccountService,
      requestStruct: ChangeMptOptJsonRpcRequestStruct,
      responseStruct: ChangeMptOptJsonRpcResponseStruct,
    });
  }

  /**
   * Shows the account activation prompt when the account is unfunded, then returns
   * `{ status: false }` so the client can treat it as an expected outcome (not an RPC error).
   *
   * @param error - The account not activated error.
   * @param _request - The JSON-RPC request that triggered resolution.
   * @returns `{ status: false }` after the user dismisses the funding prompt.
   */
  protected override async handleAccountNotActivatedError(
    error: AccountNotActivatedException,
    _request: ChangeMptOptJsonRpcRequest,
  ): Promise<ChangeMptOptJsonRpcResponse> {
    await renderAccountActivationPrompt(error.address);
    return { status: false };
  }

  // ---------------------------------------------------------------------------
  // BaseConfirmHandler hooks
  // ---------------------------------------------------------------------------

  protected override isOperationNeeded(
    onChainAccount: OnChainAccount,
    request: ChangeMptOptJsonRpcRequest,
  ): boolean {
    const { assetId, status } = request.params;

    // Authorize: skip when holding already visible. Unauthorize: skip when
    // already gone (idempotent).
    if (status && onChainAccount.hasAsset(assetId)) {
      return false;
    }
    if (!status && !onChainAccount.hasAsset(assetId)) {
      return false;
    }

    return true;
  }

  protected getTransactionType(
    request: ChangeMptOptJsonRpcRequest,
  ): TransactionType {
    return request.params.status
      ? TransactionType.TokenApprove
      : TransactionType.TokenDisapprove;
  }

  protected async createDraftTransaction(
    params: BaseExecutionContext<ChangeMptOptJsonRpcRequest>,
  ): Promise<DraftResult> {
    return {
      transaction: await this.createTransaction(params),
      issues: [],
    };
  }

  protected async createTransaction(
    params: CreateTxContext<ChangeMptOptJsonRpcRequest, undefined>,
  ): Promise<Transaction> {
    const { request, onChainAccount } = params;
    const { scope, assetId, status } = request.params;

    return this.transactionService.createValidatedMptAuthorizeTransaction({
      onChainAccount,
      assetId,
      scope,
      authorize: status,
    });
  }

  protected async confirmTransaction(
    params: ConfirmDialogContext<ChangeMptOptJsonRpcRequest>,
  ): Promise<ConfirmDialogResult<undefined>> {
    const { request, account, assetMetadata, transaction } = params;
    const { scope, status } = request.params;
    const transactionString = transaction.toString();
    const interfaceKey = status
      ? ConfirmationInterfaceKey.ChangeMptOptIn
      : ConfirmationInterfaceKey.ChangeMptOptOut;

    const confirmed =
      (await this.confirmationUIController.renderConfirmationDialog({
        origin: DEFAULT_METAMASK_ORIGIN,
        scope,
        renderContext: {
          account,
          assetMetadata,
        },
        fee: transaction.fee.toString(),
        interfaceKey,
        // localSimulation drives re-validation only; MPTokenAuthorize moves no
        // balance, so there are no estimated changes to seed (no initialScan).
        renderOptions: {
          loadPrice: true,
          securityScanning: true,
          localSimulation: true,
        },
        securityScanRequest: {
          accountAddress: account.address,
          transaction: transactionString,
        },
        transactionValidationRequest: {
          accountId: account.id,
          transaction: transactionString,
          request,
        },
      })) === true;

    return { confirmed, context: undefined };
  }

  protected async displayErrorDialog(
    params: ShowErrorDialogContext<ChangeMptOptJsonRpcRequest>,
  ): Promise<void> {
    const { request, account, assetMetadata, error } = params;
    const { scope, status } = request.params;

    await this.confirmationUIController.renderConfirmationDialog({
      origin: DEFAULT_METAMASK_ORIGIN,
      scope,
      renderContext: {
        account,
        assetMetadata,
        transactionsFetchStatus: FetchStatus.Error,
        errorMessage: getTxnErrorMessageKey(error, account.address),
      },
      fee: '',
      interfaceKey: status
        ? ConfirmationInterfaceKey.ChangeMptOptIn
        : ConfirmationInterfaceKey.ChangeMptOptOut,
      renderOptions: {
        loadPrice: false,
        securityScanning: false,
        localSimulation: false,
      },
    });
  }

  protected buildPendingTransaction(
    params: BuildPendingTransactionContext<ChangeMptOptJsonRpcRequest>,
  ): KeyringTransactionRequest {
    const { request, account, assetMetadata, transactionId } = params;
    const { scope, assetId, status } = request.params;

    return {
      type: status
        ? KeyringTransactionType.ChangeMptOptIn
        : KeyringTransactionType.ChangeMptOptOut,
      request: {
        txId: transactionId,
        account,
        scope,
        asset: {
          type: assetId,
          unit: assetMetadata.symbol,
          // MPT authorize does not transfer the token; amount stays zero.
          amount: '0',
          fungible: true as const,
        },
      },
    };
  }

  protected getTrackTransactionAccounts(params: {
    request: ChangeMptOptJsonRpcRequest;
    account: XrplKeyringAccount;
  }): TrackTransactionParams['accountIdsOrAddresses'] {
    // MPT authorize affects only the sender account.
    return [params.account.id];
  }

  protected toResponse(params: {
    request: ChangeMptOptJsonRpcRequest;
    transactionId?: string;
  }): ChangeMptOptJsonRpcResponse {
    return {
      status: true,
      ...(params.transactionId === undefined
        ? {}
        : { transactionId: params.transactionId }),
    };
  }
}
