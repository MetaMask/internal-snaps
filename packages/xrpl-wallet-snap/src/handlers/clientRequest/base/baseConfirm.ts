import type { TransactionType } from '@metamask/keyring-api';
import { DEFAULT_METAMASK_ORIGIN } from '@metamask/snap-networks-utils';
import type {
  AnalyticsService,
  Logger,
  TransactionEventProperties,
} from '@metamask/snap-networks-utils';
import { UserRejectedRequestError } from '@metamask/snaps-sdk';
import type { Struct } from '@metamask/superstruct';
import { ensureError } from '@metamask/utils';
import type { Json } from '@metamask/utils';

import type {
  KnownCaip2ChainId,
  KnownCaip19AssetIdOrSlip44Id,
} from '../../../api';
import type { XrplKeyringAccount } from '../../../services/account';
import type {
  AssetMetadataService,
  XrplAssetMetadata,
} from '../../../services/asset-metadata';
import type {
  OnChainAccount,
  OnChainAccountService,
} from '../../../services/on-chain-account';
import type {
  KeyringTransactionRequest,
  Transaction,
  TransactionService,
} from '../../../services/transaction';
import type { ConfirmationUXController } from '../../../ui/confirmation/controller';
import { trackError } from '../../../utils';
import type {
  AccountResolver,
  ResolvedActivatedAccount,
} from '../../accountResolver';
import type { TrackTransactionParams } from '../../cronjob/api';
import { TrackTransactionHandler } from '../../cronjob/trackTransaction';
import type { JsonRpcRequestWithAccount } from '../api';
import { assertRefreshedTransactionFeeWithinBuffer } from '../utils';
import { BaseClientRequestHandler } from './base';

/**
 * JSON-RPC requests that share `scope` + `assetId` on params.
 * Matches {@link ConfirmSendJsonRpcRequest}, {@link ChangeTrustOptJsonRpcRequest},
 * and {@link ChangeMptOptJsonRpcRequest}.
 */
export type BaseConfirmRequest = JsonRpcRequestWithAccount & {
  params: {
    accountId: string;
    scope: KnownCaip2ChainId;
    assetId: KnownCaip19AssetIdOrSlip44Id;
  };
};

/** Result of the confirmation dialog before refresh / sign / submit. */
export type ConfirmDialogResult<ConfirmContext> = {
  confirmed: boolean;
  /**
   * Subclass-owned bag carried into refresh.
   * - ConfirmSend: `{ destinationTag?: number }`
   * - ChangeTrust / ChangeMpt: omit / `undefined`
   */
  context: ConfirmContext;
};

export const RecoverableIssue = {
  RequireDestTag: 'requireDestTag',
} as const;

export type RecoverableIssue =
  (typeof RecoverableIssue)[keyof typeof RecoverableIssue];

/**
 * Open-time draft: unsigned tx plus any recoverable issues for the confirm UI.
 */
export type DraftResult = {
  transaction: Transaction;
  issues: readonly RecoverableIssue[];
};

/**
 * Basic confirm-transaction context shared across draft / confirm / rebuild /
 * pending hooks. `onChainAccount` is replaced after dialog refresh; `account`
 * and `assetMetadata` stay stable for the flow.
 */
export type BaseExecutionContext<RequestType extends BaseConfirmRequest> = {
  request: RequestType;
  account: XrplKeyringAccount;
  onChainAccount: OnChainAccount;
  assetMetadata: XrplAssetMetadata;
};

export type CreateTxContext<
  RequestType extends BaseConfirmRequest,
  ConfirmContext,
> = BaseExecutionContext<RequestType> & {
  confirmContext?: ConfirmContext;
};

export type ConfirmDialogContext<RequestType extends BaseConfirmRequest> =
  BaseExecutionContext<RequestType> & {
    transaction: Transaction;
    issues: readonly RecoverableIssue[];
  };

export type ShowErrorDialogContext<RequestType extends BaseConfirmRequest> =
  BaseExecutionContext<RequestType> & {
    error: unknown;
  };

export type BuildPendingTransactionContext<
  RequestType extends BaseConfirmRequest,
> = BaseExecutionContext<RequestType> & {
  transactionId: string;
};

export type TrackTransactionContext<RequestType extends BaseConfirmRequest> =
  BaseExecutionContext<RequestType> & {
    transactionId: string;
    transactionType: TransactionType;
    /** Submit-time XRPL `LastLedgerSequence` for track-cron expiry. */
    lastLedgerSequence?: number;
  };

type AnalyticsTracker = {
  add: () => Promise<void>;
  approve: () => Promise<void>;
  reject: () => Promise<void>;
  submit: () => Promise<void>;
  /** Enum form for track-cron / pending; also embedded in analytics props. */
  transactionType: TransactionType;
};

/**
 * Template-method base for confirm → refresh → sign → submit flows.
 *
 * Pass request/response Superstructs through the constructor (same as
 * {@link BaseClientRequestHandler}); do not invent shared BaseConfirm RPC types.
 *
 * @template RequestType - Concrete JSON-RPC request (must include scope + assetId).
 * @template ResponseType - Concrete JSON-RPC response.
 * @template ConfirmContext - Data from the dialog needed at refresh time.
 */
export abstract class BaseConfirmHandler<
  RequestType extends BaseConfirmRequest,
  ResponseType extends Json,
  ConfirmContext = undefined,
> extends BaseClientRequestHandler<RequestType, ResponseType> {
  protected readonly transactionService: TransactionService;

  protected readonly assetMetadataService: AssetMetadataService;

  protected readonly confirmationUIController: ConfirmationUXController;

  protected readonly analyticsService: AnalyticsService;

  protected readonly onChainAccountService: OnChainAccountService;

  constructor({
    logger,
    accountResolver,
    transactionService,
    assetMetadataService,
    confirmationUIController,
    analyticsService,
    onChainAccountService,
    requestStruct,
    responseStruct,
  }: {
    logger: Logger;
    accountResolver: AccountResolver;
    assetMetadataService: AssetMetadataService;
    transactionService: TransactionService;
    confirmationUIController: ConfirmationUXController;
    analyticsService: AnalyticsService;
    onChainAccountService: OnChainAccountService;
    requestStruct: Struct<RequestType>;
    responseStruct: Struct<ResponseType>;
  }) {
    super({
      logger,
      accountResolver,
      requestStruct,
      responseStruct,
    });
    this.transactionService = transactionService;
    this.assetMetadataService = assetMetadataService;
    this.confirmationUIController = confirmationUIController;
    this.analyticsService = analyticsService;
    this.onChainAccountService = onChainAccountService;
  }

  /**
   * Shared pipeline. Subclasses only implement the hooks below.
   *
   * Flow:
   * 1. bind balances → short-circuit if op not needed
   * 2. draft tx → confirm dialog
   * 3. refresh account → short-circuit if op no longer needed
   * 4. rebuild tx + fee buffer → sign → submit → pending / track
   *
   * @param resolvedAccount - Activated keyring account, on-chain snapshot, and wallet.
   * @param request - Concrete confirm JSON-RPC request.
   * @returns Concrete JSON-RPC response from {@link toResponse}.
   */
  protected async execute(
    resolvedAccount: ResolvedActivatedAccount,
    request: RequestType,
  ): Promise<ResponseType> {
    const { assetId } = request.params;
    const { account, onChainAccount } = resolvedAccount;

    const analytics = this.#createAnalyticsTracker({ request, account });

    const [assetMetadata] = await Promise.all([
      this.assetMetadataService.resolve(assetId),
      this.#bindRequestAsset(onChainAccount, request),
    ]);

    const txContext: BaseExecutionContext<RequestType> = {
      request,
      account,
      onChainAccount,
      assetMetadata,
    };

    // Opt-in short-circuit (Trust/MPT). ConfirmSend keeps the default `true`.
    if (!this.isOperationNeeded(onChainAccount, request)) {
      return this.toResponse({ request });
    }

    const draft = await this.#createDraftOrReject(txContext);

    await analytics.add();

    const dialogResult = await this.confirmTransaction({
      ...txContext,
      transaction: draft.transaction,
      issues: draft.issues,
    });

    if (!dialogResult.confirmed) {
      await analytics.reject();
      throw ensureError(new UserRejectedRequestError());
    }

    // Fresh on-chain snapshot (sequence / balances / fees) before rebuild + sign.
    // Wallet key material is unchanged; resolve again for a consistent snapshot.
    const refreshedAccount = await this.#refreshAccount(request);

    // Opt-in / opt-out may have become redundant while the dialog was open.
    // Approve only on the commit path so analytics is not approve-without-submit.
    if (!this.isOperationNeeded(refreshedAccount.onChainAccount, request)) {
      return this.toResponse({ request });
    }

    await analytics.approve();

    const refreshedTxContext: BaseExecutionContext<RequestType> = {
      ...txContext,
      onChainAccount: refreshedAccount.onChainAccount,
    };

    const { transactionId, lastLedgerSequence } = await this.#signAndSubmit({
      ...refreshedTxContext,
      wallet: refreshedAccount.wallet,
      draftTransaction: draft.transaction,
      confirmContext: dialogResult.context,
    });

    await analytics.submit();

    await this.#saveAndTrackTransaction({
      ...txContext,
      transactionId,
      transactionType: analytics.transactionType,
      lastLedgerSequence,
    });

    return this.toResponse({ request, transactionId });
  }

  #createAnalyticsTracker(params: {
    request: RequestType;
    account: XrplKeyringAccount;
  }): AnalyticsTracker {
    const { request, account } = params;
    const transactionType = this.getTransactionType(request);
    const trackingProperties: TransactionEventProperties = {
      origin: DEFAULT_METAMASK_ORIGIN,
      accountType: account.type,
      chainIdCaip: request.params.scope,
      transactionType,
    };

    return {
      add: async () =>
        this.analyticsService.trackTransactionAdded(trackingProperties),
      approve: async () =>
        this.analyticsService.trackTransactionApproved(trackingProperties),
      reject: async () =>
        this.analyticsService.trackTransactionRejected(trackingProperties),
      submit: async () =>
        this.analyticsService.trackTransactionSubmitted(trackingProperties),
      transactionType,
    };
  }

  /**
   * Build the open-time draft. Fatal validation failures show a dismiss-only
   * error dialog, then abort as user rejection. Recoverable issues stay on
   * {@link DraftResult.issues} for the confirm UI.
   *
   * @param params - Draft context (request, account, on-chain snapshot, metadata).
   * @returns Open-time draft transaction and recoverable issues.
   */
  async #createDraftOrReject(
    params: BaseExecutionContext<RequestType>,
  ): Promise<DraftResult> {
    try {
      return await this.createDraftTransaction(params);
    } catch (error: unknown) {
      // Draft transaction failed, show the error dialog and reject the request
      // Instead of locking it to sentry, as it is a client facing error
      await this.displayErrorDialog({
        ...params,
        error,
      });
      throw ensureError(new UserRejectedRequestError());
    }
  }

  /**
   * Rebuild from fresh on-chain state, assert fee buffer, sign, and submit.
   *
   * @param params - Refreshed execution context plus wallet, open-time draft, and
   * dialog confirm context.
   * @returns Submitted transaction hash / id and optional `LastLedgerSequence`.
   */
  async #signAndSubmit(
    params: BaseExecutionContext<RequestType> & {
      wallet: ResolvedActivatedAccount['wallet'];
      draftTransaction: Transaction;
      confirmContext: ConfirmContext;
    },
  ): Promise<{ transactionId: string; lastLedgerSequence?: number }> {
    const { request, wallet, confirmContext, draftTransaction } = params;

    const refreshedTransaction = await this.createTransaction({
      ...params,
      confirmContext,
    });

    assertRefreshedTransactionFeeWithinBuffer({
      confirmedTransaction: draftTransaction,
      refreshedTransaction,
    });

    const lastLedgerSequence = refreshedTransaction.getRaw().LastLedgerSequence;

    const { signedTransaction } = wallet.signTransaction(
      refreshedTransaction.getRaw(),
    );

    const transactionId = await this.transactionService.sendTransaction({
      scope: request.params.scope,
      signedTransaction,
    });

    return {
      transactionId,
      ...(typeof lastLedgerSequence === 'number' ? { lastLedgerSequence } : {}),
    };
  }

  async #saveAndTrackTransaction(
    params: TrackTransactionContext<RequestType>,
  ): Promise<void> {
    const {
      request,
      account,
      transactionId,
      transactionType,
      lastLedgerSequence,
    } = params;

    await this.transactionService.savePendingKeyringTransaction(
      this.buildPendingTransaction({
        ...params,
        transactionId,
      }),
    );

    // Tx is already broadcast; scheduling must not fail the RPC.
    try {
      await TrackTransactionHandler.scheduleBackgroundEvent({
        txId: transactionId,
        accountIdsOrAddresses: this.getTrackTransactionAccounts({
          request,
          account,
        }),
        scope: request.params.scope,
        transactionType,
        ...(lastLedgerSequence === undefined ? {} : { lastLedgerSequence }),
      });
    } catch (error: unknown) {
      await trackError(error);
      this.logger.warn(
        'Failed to schedule track-transaction after successful submit',
        { error, transactionId },
      );
    }
  }

  /**
   * Re-resolve the account after confirmation and rebind the request asset.
   *
   * @param request - Concrete confirm JSON-RPC request.
   * @returns Fresh activated account snapshot for rebuild / sign.
   */
  async #refreshAccount(
    request: RequestType,
  ): Promise<ResolvedActivatedAccount> {
    const resolved = await this.resolveAccount(request);
    await this.#bindRequestAsset(resolved.onChainAccount, request);
    return resolved;
  }

  async #bindRequestAsset(
    onChainAccount: OnChainAccount,
    request: RequestType,
  ): Promise<void> {
    await this.onChainAccountService.bindAssetsBalancesFromOnChain(
      onChainAccount,
      request.params.scope,
      [request.params.assetId],
    );
  }

  /**
   * Whether the op still needs a ledger tx for the current on-chain state.
   *
   * Pure boolean short-circuit only:
   * - ConfirmSend: leave default (`true`)
   * - ChangeTrust / ChangeMpt: return `false` for redundant opt-in
   *   or already-absent opt-out (idempotent)
   *
   * @param _onChainAccount - Current on-chain account snapshot.
   * @param _request - Concrete confirm JSON-RPC request.
   * @returns `false` to finish without drafting / submitting; otherwise `true`.
   */
  protected isOperationNeeded(
    _onChainAccount: OnChainAccount,
    _request: RequestType,
  ): boolean {
    return true;
  }

  /**
   * Build the open-time draft (may soft-fail recoverable validation into
   * {@link DraftResult.issues}).
   *
   * @param params - Draft context (request, account, on-chain snapshot, metadata).
   * @returns Open-time draft transaction and recoverable issues.
   */
  protected abstract createDraftTransaction(
    params: BaseExecutionContext<RequestType>,
  ): Promise<DraftResult>;

  /**
   * Rebuild / validate the unsigned transaction after confirmation.
   *
   * ConfirmSend uses `confirmContext` for destinationTag; Trust/MPT ignore it.
   *
   * @param params - Execution context plus optional dialog confirm context.
   * @returns Unsigned transaction ready to sign.
   */
  protected abstract createTransaction(
    params: CreateTxContext<RequestType, ConfirmContext>,
  ): Promise<Transaction>;

  /**
   * Keyring / analytics transaction classification for this request.
   *
   * Needs `request` for Trust/MPT (action / status). Send is always
   * {@link TransactionType.Send}. Account type for analytics is supplied by the base.
   *
   * @param request - Concrete confirm JSON-RPC request.
   * @returns Keyring {@link TransactionType} for analytics and track-cron.
   */
  protected abstract getTransactionType(request: RequestType): TransactionType;

  /**
   * Show the confirmation UI and parse the dialog result.
   *
   * @param params - Confirm dialog context including draft issues.
   * @returns Whether the user confirmed and any dialog-owned confirm context.
   */
  protected abstract confirmTransaction(
    params: ConfirmDialogContext<RequestType>,
  ): Promise<ConfirmDialogResult<ConfirmContext>>;

  /**
   * Pre-submit validation failure dialog (dismiss-only).
   *
   * @param params - Error dialog context.
   * @returns Resolves when the dismiss-only dialog is closed.
   */
  protected abstract displayErrorDialog(
    params: ShowErrorDialogContext<RequestType>,
  ): Promise<void>;

  /**
   * Pending keyring row after successful submit.
   *
   * @param params - Context including the submitted transaction id.
   * @returns Pending keyring transaction request to persist.
   */
  protected abstract buildPendingTransaction(
    params: BuildPendingTransactionContext<RequestType>,
  ): KeyringTransactionRequest;

  /**
   * Accounts passed to {@link TrackTransactionHandler.scheduleBackgroundEvent}
   * so settlement can sync the right keyring accounts (not analytics).
   *
   * Must be a 1-tuple `[accountId]` or 2-tuple `[accountId, receiverAddress]`
   * ({@link TrackTransactionParams.accountIdsOrAddresses}).
   *
   * @param params - Request and signing account.
   * @returns Account ids / addresses for settlement tracking.
   */
  protected abstract getTrackTransactionAccounts(params: {
    request: RequestType;
    account: XrplKeyringAccount;
  }): TrackTransactionParams['accountIdsOrAddresses'];

  /**
   * Map pipeline outcome to the concrete RPC response.
   *
   * - No `transactionId`: early success (redundant opt-in / opt-out)
   * - With `transactionId`: submitted successfully
   *
   * @param params - Request and optional submitted transaction id.
   * @returns Concrete JSON-RPC response.
   */
  protected abstract toResponse(params: {
    request: RequestType;
    transactionId?: string;
  }): ResponseType;
}
