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
  ChangeTrustOptJsonRpcRequest,
  ChangeTrustOptJsonRpcResponse,
} from './api';
import {
  ChangeTrustOptAction,
  ChangeTrustOptJsonRpcRequestStruct,
  ChangeTrustOptJsonRpcResponseStruct,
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
import { getTxnErrorMessageKey, resolveChangeTrustLimit } from './utils';

/**
 * Confirms and submits XRPL TrustSet opt-in / opt-out.
 *
 * TrustSet does not move token balances, so the confirm dialog does not seed
 * an estimate / `initialScan` block. `localSimulation` still re-validates.
 */
export class ChangeTrustOptHandler extends BaseConfirmHandler<
  ChangeTrustOptJsonRpcRequest,
  ChangeTrustOptJsonRpcResponse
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
      logger: logger.withPrefix('[💼 ChangeTrustOptHandler]'),
      transactionService,
      assetMetadataService,
      confirmationUIController,
      analyticsService,
      onChainAccountService,
      requestStruct: ChangeTrustOptJsonRpcRequestStruct,
      responseStruct: ChangeTrustOptJsonRpcResponseStruct,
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
    _request: ChangeTrustOptJsonRpcRequest,
  ): Promise<ChangeTrustOptJsonRpcResponse> {
    await renderAccountActivationPrompt(error.address);
    return { status: false };
  }

  // ---------------------------------------------------------------------------
  // BaseConfirmHandler hooks
  // ---------------------------------------------------------------------------

  protected override isOperationNeeded(
    onChainAccount: OnChainAccount,
    request: ChangeTrustOptJsonRpcRequest,
  ): boolean {
    const { assetId, action } = request.params;

    if (
      action === ChangeTrustOptAction.Add &&
      // Add means 'only create when the line is not exists'
      // hasAsset is the right choice.
      onChainAccount.hasAsset(assetId)
    ) {
      return false;
    } else if (
      action === ChangeTrustOptAction.Delete &&
      !onChainAccount.hasAsset(assetId)
    ) {
      return false;
    }

    return true;
  }

  protected getTransactionType(
    request: ChangeTrustOptJsonRpcRequest,
  ): TransactionType {
    return request.params.action === ChangeTrustOptAction.Add
      ? TransactionType.TokenApprove
      : TransactionType.TokenDisapprove;
  }

  protected async createDraftTransaction(
    params: BaseExecutionContext<ChangeTrustOptJsonRpcRequest>,
  ): Promise<DraftResult> {
    return {
      transaction: await this.createTransaction(params),
      issues: [],
    };
  }

  protected async createTransaction(
    params: CreateTxContext<ChangeTrustOptJsonRpcRequest, undefined>,
  ): Promise<Transaction> {
    const { request, onChainAccount } = params;
    const { scope, assetId, action } = request.params;

    return this.transactionService.createValidatedChangeTrustTransaction({
      onChainAccount,
      assetId,
      scope,
      limit: resolveChangeTrustLimit(
        action,
        action === ChangeTrustOptAction.Add ? request.params.limit : undefined,
      ),
    });
  }

  protected async confirmTransaction(
    params: ConfirmDialogContext<ChangeTrustOptJsonRpcRequest>,
  ): Promise<ConfirmDialogResult<undefined>> {
    const { request, account, assetMetadata, transaction } = params;
    const { scope, action } = request.params;
    const transactionString = transaction.toString();
    const interfaceKey =
      action === ChangeTrustOptAction.Delete
        ? ConfirmationInterfaceKey.ChangeTrustlineOptOut
        : ConfirmationInterfaceKey.ChangeTrustlineOptIn;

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
        // localSimulation drives re-validation only; TrustSet moves no balance,
        // so there are no estimated changes to seed (no initialScan).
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
    params: ShowErrorDialogContext<ChangeTrustOptJsonRpcRequest>,
  ): Promise<void> {
    const { request, account, assetMetadata, error } = params;
    const { scope, action } = request.params;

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

  protected buildPendingTransaction(
    params: BuildPendingTransactionContext<ChangeTrustOptJsonRpcRequest>,
  ): KeyringTransactionRequest {
    const { request, account, assetMetadata, transactionId } = params;
    const { scope, assetId, action } = request.params;

    return {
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
          // Change trust does not transfer the IOU; amount stays zero.
          amount: '0',
          fungible: true as const,
        },
      },
    };
  }

  protected getTrackTransactionAccounts(params: {
    request: ChangeTrustOptJsonRpcRequest;
    account: XrplKeyringAccount;
  }): TrackTransactionParams['accountIdsOrAddresses'] {
    // Change trust affects only the sender account.
    return [params.account.id];
  }

  protected toResponse(params: {
    request: ChangeTrustOptJsonRpcRequest;
    transactionId?: string;
  }): ChangeTrustOptJsonRpcResponse {
    return {
      status: true,
      ...(params.transactionId === undefined
        ? {}
        : { transactionId: params.transactionId }),
    };
  }
}
