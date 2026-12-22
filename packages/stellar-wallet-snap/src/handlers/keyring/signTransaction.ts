import type {
  AnalyticsService,
  Logger,
  TransactionEventProperties,
} from '@metamask/snap-networks-utils';
import { FailurePhase } from '@metamask/snap-networks-utils';
import { UserRejectedRequestError } from '@metamask/snaps-sdk';

import type { StellarKeyringAccount } from '../../services/account';
import { OperationMapper, Transaction } from '../../services/transaction';
import { resolveTransactionType } from '../../services/transaction/transactionType';
import {
  assertTransactionScope,
  collectTransactionAssetCaipIds,
} from '../../services/transaction/utils';
import type { Wallet } from '../../services/wallet';
import type {
  ContextWithPrices,
  TransactionConfirmationResult,
} from '../../ui/confirmation/api';
import { ConfirmationInterfaceKey } from '../../ui/confirmation/api';
import type { ConfirmationUXController } from '../../ui/confirmation/controller';
import { parseTransactionConfirmationResult } from '../../ui/confirmation/utils';
import type { AccountResolver } from '../accountResolver';
import type { SignTransactionRequest, SignTransactionResponse } from './api';
import {
  SignTransactionRequestStruct,
  SignTransactionResponseStruct,
} from './api';
import { BaseSep43KeyringHandler } from './base';
import { tagFailurePhase } from './exceptions';
import type { Sep43Error } from './exceptions';

/**
 * SEP-43 `signTransaction` keyring handler.
 *
 * Reuses the existing sign-transaction confirmation view via
 * {@link ConfirmationUXController}. Returns the SEP-43 response shape
 * (`signedTxXdr`, `signerAddress`, optional `error`) and never throws to the
 * dapp — failures are wrapped in the `error` envelope by the base.
 *
 * @see https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0043.md
 */
export class SignTransactionHandler extends BaseSep43KeyringHandler<
  SignTransactionRequest,
  SignTransactionResponse
> {
  readonly #confirmationUIController: ConfirmationUXController;

  readonly #analyticsService: AnalyticsService;

  constructor({
    logger,
    accountResolver,
    confirmationUIController,
    analyticsService,
  }: {
    logger: Logger;
    accountResolver: AccountResolver;
    confirmationUIController: ConfirmationUXController;
    analyticsService: AnalyticsService;
  }) {
    super({
      logger,
      accountResolver,
      loggerPrefix: '[📝 SignTransactionHandler]',
      requestStruct: SignTransactionRequestStruct,
      responseStruct: SignTransactionResponseStruct,
    });
    this.#confirmationUIController = confirmationUIController;
    this.#analyticsService = analyticsService;
  }

  protected async execute(
    request: SignTransactionRequest,
    resolved: { account: StellarKeyringAccount; wallet: Wallet },
  ): Promise<SignTransactionResponse> {
    const { account, wallet } = resolved;
    const { scope } = request;
    const { xdr } = request.request.params;

    // Deserializing validates that the transaction is well-formed and scope-compatible.
    // We intentionally skip balance and operation-level checks here;
    // callers must validate those before requesting a signature.
    const transaction = Transaction.fromXdr({ xdr, scope });

    // verify the transaction scope matches the requested scope
    assertTransactionScope(transaction, scope);

    // We do not process RPC simulation here, we trust the fee that provided by the dapp.
    // If the transaction is invalid, the security scan will output the error.
    // Tracking properties are shared with the decision events so Added / Approved /
    // Rejected stay consistent with the unified send flow.
    const trackingProperties: TransactionEventProperties = {
      origin: request.origin,
      accountType: account.type,
      chainIdCaip: scope,
      transactionType: resolveTransactionType(transaction, account.address),
    };

    await this.#analyticsService.trackTransactionAdded(trackingProperties);

    let confirmation: TransactionConfirmationResult;
    try {
      confirmation = await this.#confirmation(request, transaction, account);
    } catch (error) {
      // Failures rendering the confirmation dialog belong to the confirmation
      // phase, whatever SEP-43 code they carry. A user rejection after the
      // dialog resolves is classified from its SEP-43 code without a tag.
      throw tagFailurePhase(error, FailurePhase.Confirmation);
    }

    const { confirmed, securityProperties } = confirmation;

    const decisionProperties: TransactionEventProperties = {
      ...trackingProperties,
      ...securityProperties,
    };

    if (!confirmed) {
      await this.#analyticsService.trackTransactionRejected(decisionProperties);
      throw new UserRejectedRequestError() as unknown as Error;
    }

    await this.#analyticsService.trackTransactionApproved(decisionProperties);

    wallet.signTransaction(transaction);
    const signedTxXdr = transaction.getRaw().toXdr();

    return {
      signedTxXdr,
      signerAddress: account.address,
    };
  }

  protected toErrorResponse(
    signerAddress: string,
    error: Sep43Error,
  ): SignTransactionResponse {
    return {
      // SEP-43 schema requires the field even on error; keep it empty when unknown.
      signedTxXdr: '',
      signerAddress,
      error: error.toJSON(),
    };
  }

  async #confirmation(
    request: SignTransactionRequest,
    transaction: Transaction,
    account: StellarKeyringAccount,
  ): Promise<TransactionConfirmationResult> {
    const readableTransaction = new OperationMapper().mapTransaction(
      transaction,
    );

    // Seed every asset id we render so the cron refresh updates prices for all of them.
    // The `as` cast bypasses superstruct typing that requires every union key.
    const tokenPrices = Object.fromEntries(
      collectTransactionAssetCaipIds(request.scope, readableTransaction).map(
        (assetId) => [assetId, null] as const,
      ),
    ) as ContextWithPrices['tokenPrices'];

    // Sign-transaction estimated changes come entirely from remote Blockaid
    // simulation; the scan refresher fills them in once the scan returns.
    const result =
      await this.#confirmationUIController.renderConfirmationDialog({
        scope: request.scope,
        origin: request.origin,
        interfaceKey: ConfirmationInterfaceKey.SignTransaction,
        fee: readableTransaction.feeStroops,
        renderContext: {
          readableTransaction,
          account,
        },
        renderOptions: {
          loadPrice: true,
          securityScanning: true,
          remoteSimulation: true,
        },
        securityScanRequest: {
          accountAddress: account.address,
          transaction: transaction.getRaw().toXdr(),
        },
        tokenPrices,
      });

    return parseTransactionConfirmationResult(result);
  }
}
