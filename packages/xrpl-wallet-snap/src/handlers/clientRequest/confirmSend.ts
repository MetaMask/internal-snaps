import { TransactionType } from '@metamask/keyring-api';
import { DEFAULT_METAMASK_ORIGIN } from '@metamask/snap-networks-utils';
import type { AnalyticsService, Logger } from '@metamask/snap-networks-utils';
import type { DialogResult } from '@metamask/snaps-sdk';
import { isObject } from '@metamask/utils';
import { BigNumber } from 'bignumber.js';

import type {
  KnownCaip19AssetIdOrSlip44Id,
  KnownCaip2ChainId,
} from '../../api';
import { ValidDestinationTagStruct } from '../../api';
import type { XrplKeyringAccount } from '../../services/account';
import type {
  AssetMetadataService,
  XrplAssetMetadata,
} from '../../services/asset-metadata';
import type {
  OnChainAccount,
  OnChainAccountService,
} from '../../services/on-chain-account';
import {
  KeyringTransactionType,
  RequiresDestinationTagException,
} from '../../services/transaction';
import type {
  KeyringTransactionRequest,
  Transaction,
  TransactionService,
} from '../../services/transaction';
import { AssetChangeDirection } from '../../services/transaction-scan';
import type { TransactionScanEstimatedChanges } from '../../services/transaction-scan';
import { isDestinationRequiresTag } from '../../services/transaction/utils';
import {
  ConfirmationInterfaceKey,
  FetchStatus,
} from '../../ui/confirmation/api';
import type { ConfirmationUXController } from '../../ui/confirmation/controller';
import type { LocalizedMessage } from '../../utils';
import { isSlip44Id, toLedgerSendAmount } from '../../utils';
import type { AccountResolver } from '../accountResolver';
import type { TrackTransactionParams } from '../cronjob/api';
import type {
  ConfirmSendJsonRpcRequest,
  ConfirmSendJsonRpcResponse,
} from './api';
import {
  ConfirmSendJsonRpcRequestStruct,
  ConfirmSendJsonRpcResponseStruct,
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
import { BaseConfirmHandler, RecoverableIssue } from './base/baseConfirm';
import { getTxnErrorMessageKey } from './utils';

type ConfirmSendContext = {
  destinationTag?: number;
};

/**
 * Confirms and submits an XRPL Payment send.
 *
 * Unlike {@link OnAmountInputHandler}, this handler resolves the on-chain account from
 * live network data (default {@link AccountResolver} options) so balance, sequence, and
 * fees are current at submission time.
 */
export class ConfirmSendHandler extends BaseConfirmHandler<
  ConfirmSendJsonRpcRequest,
  ConfirmSendJsonRpcResponse,
  ConfirmSendContext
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
    transactionService: TransactionService;
    assetMetadataService: AssetMetadataService;
    confirmationUIController: ConfirmationUXController;
    analyticsService: AnalyticsService;
    onChainAccountService: OnChainAccountService;
  }) {
    super({
      accountResolver,
      logger: logger.withPrefix('[👍 ConfirmSendHandler]'),
      transactionService,
      assetMetadataService,
      confirmationUIController,
      analyticsService,
      onChainAccountService,
      requestStruct: ConfirmSendJsonRpcRequestStruct,
      responseStruct: ConfirmSendJsonRpcResponseStruct,
    });
  }

  // ---------------------------------------------------------------------------
  // BaseConfirmHandler hooks
  // ---------------------------------------------------------------------------

  protected getTransactionType(
    _request: ConfirmSendJsonRpcRequest,
  ): TransactionType {
    return TransactionType.Send;
  }

  protected async createDraftTransaction(
    params: BaseExecutionContext<ConfirmSendJsonRpcRequest>,
  ): Promise<DraftResult> {
    const { request, onChainAccount, assetMetadata } = params;

    // Soft-fail dest-tag at open time so the confirm UI can recover.
    const { transaction, invokedAccounts } = await this.#createSendTransaction({
      request,
      onChainAccount,
      assetMetadata,
      skipDestTagException: true,
    });

    return {
      transaction,
      issues: this.#collectDraftIssues({
        onChainAccount,
        toAddress: request.params.toAddress,
        transaction,
        invokedAccounts,
      }),
    };
  }

  protected async createTransaction(
    params: CreateTxContext<ConfirmSendJsonRpcRequest, ConfirmSendContext>,
  ): Promise<Transaction> {
    // Post-confirm rebuild must enforce dest-tag when required.
    const { request, onChainAccount, assetMetadata, confirmContext } = params;
    const { transaction } = await this.#createSendTransaction({
      request,
      onChainAccount,
      assetMetadata,
      destinationTag: confirmContext?.destinationTag,
      skipDestTagException: false,
    });
    return transaction;
  }

  protected async confirmTransaction(
    params: ConfirmDialogContext<ConfirmSendJsonRpcRequest>,
  ): Promise<ConfirmDialogResult<ConfirmSendContext>> {
    const { request, account, assetMetadata, transaction, issues } = params;
    const { toAddress, amount, assetId, scope } = request.params;
    const transactionString = transaction.toString();
    const estimatedChanges = this.#buildEstimatedChanges({
      amount,
      assetMetadata,
    });
    const requireDestTag = issues.some(
      (issue) => issue === RecoverableIssue.RequireDestTag,
    );

    const result = await this.confirmationUIController.renderConfirmationDialog(
      {
        ...this.#sendDialogBase({ scope, assetId }),
        fee: transaction.fee.toString(),
        renderContext: {
          account,
          toAddress,
          ...(requireDestTag
            ? {
                // Recoverable requireDestTag: show the banner, but do not start a
                // security scan until the user saves a destinationTag.
                transactionsFetchStatus: FetchStatus.Error,
                scanFetchStatus: FetchStatus.Error,
                errorMessage:
                  'confirmation.txnError.requireDestTag' satisfies LocalizedMessage,
              }
            : {}),
        },
        renderOptions: {
          loadPrice: true,
          securityScanning: true,
          localSimulation: true,
        },
        securityScanRequest: {
          accountAddress: account.address,
          transaction: transactionString,
        },
        initialScan: {
          status: 'SUCCESS',
          estimatedChanges,
          validation: null,
          error: null,
          validationError: null,
        },
        transactionValidationRequest: {
          accountId: account.id,
          transaction: transactionString,
          request,
        },
      },
    );

    return this.#parseConfirmSendDialogResult(result);
  }

  protected async displayErrorDialog(
    params: ShowErrorDialogContext<ConfirmSendJsonRpcRequest>,
  ): Promise<void> {
    const { request, account, assetMetadata, error } = params;
    const { toAddress, amount, assetId, scope } = request.params;
    const estimatedChanges = this.#buildEstimatedChanges({
      amount,
      assetMetadata,
    });

    await this.confirmationUIController.renderConfirmationDialog({
      ...this.#sendDialogBase({ scope, assetId }),
      fee: '',
      renderContext: {
        account,
        toAddress,
        transactionsFetchStatus: FetchStatus.Error,
        errorMessage: getTxnErrorMessageKey(error, account.address),
      },
      renderOptions: {
        loadPrice: false,
        securityScanning: false,
        localSimulation: false,
      },
      initialScan: {
        status: 'ERROR',
        estimatedChanges,
        validation: null,
        error: null,
        validationError: null,
      },
    });
  }

  protected buildPendingTransaction(
    params: BuildPendingTransactionContext<ConfirmSendJsonRpcRequest>,
  ): KeyringTransactionRequest {
    const { request, account, assetMetadata, transactionId } = params;
    const { toAddress, amount, assetId, scope } = request.params;

    return {
      type: KeyringTransactionType.Send,
      request: {
        txId: transactionId,
        account,
        scope,
        toAddress,
        asset: {
          type: assetId,
          unit: assetMetadata.units[0].symbol,
          amount,
          fungible: true as const,
        },
      },
    };
  }

  protected getTrackTransactionAccounts(params: {
    request: ConfirmSendJsonRpcRequest;
    account: XrplKeyringAccount;
  }): TrackTransactionParams['accountIdsOrAddresses'] {
    return [params.account.id, params.request.params.toAddress];
  }

  protected toResponse(params: {
    request: ConfirmSendJsonRpcRequest;
    transactionId?: string;
  }): ConfirmSendJsonRpcResponse {
    return {
      valid: true,
      errors: [],
      ...(params.transactionId === undefined
        ? {}
        : { transactionId: params.transactionId }),
    };
  }

  async #createSendTransaction(params: {
    request: ConfirmSendJsonRpcRequest;
    onChainAccount: OnChainAccount;
    assetMetadata: XrplAssetMetadata;
    destinationTag?: number;
    skipDestTagException: boolean;
  }): Promise<{
    transaction: Transaction;
    invokedAccounts: OnChainAccount[];
  }> {
    const {
      request,
      onChainAccount,
      assetMetadata,
      destinationTag,
      skipDestTagException,
    } = params;
    const { amount, toAddress, assetId, scope } = request.params;

    return this.transactionService.createValidatedSendTransaction({
      onChainAccount,
      scope,
      assetId,
      amount: toLedgerSendAmount(
        assetId,
        new BigNumber(amount),
        assetMetadata.units[0].decimals,
      ),
      destination: toAddress,
      destinationTag,
      ...(skipDestTagException
        ? { skipExceptions: [RequiresDestinationTagException] }
        : {}),
    });
  }

  #collectDraftIssues(params: {
    onChainAccount: OnChainAccount;
    toAddress: string;
    transaction: Transaction;
    invokedAccounts: OnChainAccount[];
  }): RecoverableIssue[] {
    const { onChainAccount, toAddress, transaction, invokedAccounts } = params;
    if (
      onChainAccount.accountId !== toAddress &&
      transaction.destinationTag === undefined &&
      isDestinationRequiresTag(toAddress, invokedAccounts)
    ) {
      return [RecoverableIssue.RequireDestTag];
    }
    return [];
  }

  #sendDialogBase(params: {
    scope: KnownCaip2ChainId;
    assetId: KnownCaip19AssetIdOrSlip44Id;
  }): {
    scope: KnownCaip2ChainId;
    origin: typeof DEFAULT_METAMASK_ORIGIN;
    interfaceKey: typeof ConfirmationInterfaceKey.ConfirmSendTransaction;
    tokenPrices: Record<string, null>;
  } {
    const { scope, assetId } = params;
    return {
      scope,
      origin: DEFAULT_METAMASK_ORIGIN,
      interfaceKey: ConfirmationInterfaceKey.ConfirmSendTransaction,
      tokenPrices: {
        [assetId]: null,
      },
    };
  }

  #parseConfirmSendDialogResult(
    result: DialogResult,
  ): ConfirmDialogResult<ConfirmSendContext> {
    // Bare `true` from the Snap dialog: confirmed, and no destinationTag was returned.
    if (result === true) {
      return { confirmed: true, context: {} };
    }
    // Cancel, dismiss, or a non-object payload: the user did not confirm.
    if (result === false || result === null || !isObject(result)) {
      return { confirmed: false, context: {} };
    }

    const confirmed = Boolean(result.confirmed);
    const rawTag = result.destinationTag;

    // Confirm buttons return `destinationTag: null` when none was entered.
    // Treat missing / blank tags as absent; only validate a supplied tag.
    if (
      rawTag === undefined ||
      rawTag === null ||
      (typeof rawTag === 'string' && rawTag.trim() === '')
    ) {
      return { confirmed, context: {} };
    }

    let destinationTag: number;
    try {
      destinationTag = ValidDestinationTagStruct.create(rawTag);
    } catch {
      // Malformed tag from the dialog: treat as not confirmed so analytics
      // reject cleanly instead of throwing past the confirm pipeline.
      return { confirmed: false, context: {} };
    }

    return {
      confirmed,
      context: {
        destinationTag,
      },
    };
  }

  #buildEstimatedChanges({
    amount,
    assetMetadata,
  }: {
    amount: string;
    assetMetadata: XrplAssetMetadata;
  }): TransactionScanEstimatedChanges {
    const { assetId, symbol, iconUrl, name } = assetMetadata;
    const logo = isSlip44Id(assetId) ? null : (iconUrl ?? null);

    return {
      assets: [
        {
          type: AssetChangeDirection.Out,
          value: amount,
          price: null,
          symbol,
          name: name ?? symbol,
          logo,
        },
      ],
    };
  }
}
