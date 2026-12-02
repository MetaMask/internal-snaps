import { TransactionType } from '@metamask/keyring-api';
import type {
  AnalyticsService,
  Logger,
  TransactionEventProperties,
} from '@metamask/snap-networks-utils';
import { UserRejectedRequestError } from '@metamask/snaps-sdk';

import type { XrplKeyringAccount } from '../../services/account';
import {
  ReadableTransactionMapper,
  Transaction,
} from '../../services/transaction';
import {
  assertMainnetTransaction,
  assertTransactionScope,
} from '../../services/transaction/utils';
import type { Wallet } from '../../services/wallet';
import type { ConfirmationTokenPrices } from '../../ui/confirmation/api';
import { ConfirmationInterfaceKey } from '../../ui/confirmation/api';
import type { ConfirmationUXController } from '../../ui/confirmation/controller';
import type { AccountResolver } from '../accountResolver';
import type { SignTransactionRequest, SignTransactionResponse } from './api';
import {
  SignTransactionRequestStruct,
  SignTransactionResponseStruct,
} from './api';
import { BaseKeyringHandler } from './base';

/**
 * Signs an XRPL transaction after the user confirms it.
 * Returns the signed blob and its hash.
 */
export class SignTransactionHandler extends BaseKeyringHandler<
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
    resolved: { account: XrplKeyringAccount; wallet: Wallet },
  ): Promise<SignTransactionResponse> {
    const { account, wallet } = resolved;
    const { scope } = request;
    const { transaction: txnBlob } = request.request.params;

    // Deserializing validates that the transaction is well-formed and scope-compatible.
    // We intentionally skip balance and operation-level checks here;
    // callers must validate those before requesting a signature.
    const transaction = Transaction.fromHex({ txnString: txnBlob, scope });

    // A raw blob can name a sidechain with NetworkID. Mainnet omits that field.
    assertMainnetTransaction(transaction);
    assertTransactionScope(transaction, scope);

    // We do not process RPC simulation here, we trust the fee that provided by the dapp.
    // If the transaction is invalid, the security scan will output the error.
    // Tracking properties are shared with the decision events so Added / Approved /
    // Rejected stay consistent with the unified send flow.
    const trackingProperties: TransactionEventProperties = {
      origin: request.origin,
      accountType: account.type,
      chainIdCaip: scope,
      // TODO: fix this hardcoded transaction type
      transactionType: TransactionType.Send,
    };

    await this.#analyticsService.trackTransactionAdded(trackingProperties);

    if (!(await this.#confirmation(request, txnBlob, transaction, account))) {
      await this.#analyticsService.trackTransactionRejected(trackingProperties);
      throw new UserRejectedRequestError() as unknown as Error;
    }

    await this.#analyticsService.trackTransactionApproved(trackingProperties);

    const { signedTransaction, hash } = wallet.signTransaction(
      transaction.getRaw(),
    );

    return {
      tx_blob: signedTransaction,
      hash,
    };
  }

  async #confirmation(
    request: SignTransactionRequest,
    txnBlob: string,
    transaction: Transaction,
    account: XrplKeyringAccount,
  ): Promise<boolean> {
    // Seed every asset id we render so the cron refresh updates prices for all of them.
    // The `as` cast bypasses superstruct typing that requires every union key.
    const tokenPrices = Object.fromEntries(
      [...transaction.iouAssetIds, ...transaction.mptAssetIds].map(
        (assetId) => [assetId, null] as const,
      ),
    ) as ConfirmationTokenPrices;

    // Sign-transaction estimated changes come entirely from remote Blockaid
    // simulation; the scan refresher fills them in once the scan returns.
    // Pass the dapp blob as-is so Blockaid sees the exact envelope.
    return (
      (await this.#confirmationUIController.renderConfirmationDialog({
        scope: request.scope,
        origin: request.origin,
        interfaceKey: ConfirmationInterfaceKey.SignTransaction,
        fee: transaction.fee.toString(),
        renderContext: {
          account,
          readableTransaction: new ReadableTransactionMapper().map(
            transaction,
          ),
        },
        renderOptions: {
          loadPrice: true,
          securityScanning: true,
          remoteSimulation: true,
        },
        securityScanRequest: {
          accountAddress: account.address,
          transaction: txnBlob,
        },
        tokenPrices,
      })) === true
    );
  }
}
