import type { Logger } from '@metamask/snap-networks-utils';
import {
  deriveSeed,
  generateMlDsa44KeyPair,
  signMlDsa44,
  verifyMlDsa44,
} from '@metamask/snap-networks-utils';
import { UserRejectedRequestError } from '@metamask/snaps-sdk';
import { bytesToBase64, bytesToHex } from '@metamask/utils';
import { StrKey } from '@stellar/stellar-sdk';

import type { StellarKeyringAccount } from '../../services/account';
import type { Wallet } from '../../services/wallet';
import { ConfirmationInterfaceKey } from '../../ui/confirmation/api';
import type { ConfirmationUXController } from '../../ui/confirmation/controller';
import type { AccountResolver } from '../accountResolver';
import type { PqSignMessageRequest, PqSignMessageResponse } from './api';
import {
  PqSignMessageRequestStruct,
  PqSignMessageResponseStruct,
} from './api';
import { BaseSep43KeyringHandler } from './base';
import type { Sep43Error } from './exceptions';

/**
 * Experimental WPN-2717 spike (POC branch only): the `signMessage` flow with
 * the signing primitive swapped. The confirmation dialog, account resolution,
 * request/response envelopes and error handling are identical to
 * {@link SignMessageHandler}; only the signature is produced with ML-DSA-44
 * (via `@noble/post-quantum`) instead of the account's ed25519 key.
 *
 * The ML-DSA-44 seed is derived per account: HKDF over the account's own
 * ed25519 secret seed. The message is signed as raw UTF-8 bytes (not the
 * SEP-0053 hashed form, which is specific to the ed25519 signature scheme).
 * The response carries the base64 ML-DSA-44 signature and its public key so
 * the dapp can verify it.
 */
export class PqSignMessageHandler extends BaseSep43KeyringHandler<
  PqSignMessageRequest,
  PqSignMessageResponse
> {
  readonly #confirmationUIController: ConfirmationUXController;

  constructor({
    logger,
    accountResolver,
    confirmationUIController,
  }: {
    logger: Logger;
    accountResolver: AccountResolver;
    confirmationUIController: ConfirmationUXController;
  }) {
    super({
      logger,
      accountResolver,
      loggerPrefix: '[✉️ PqSignMessageHandler]',
      requestStruct: PqSignMessageRequestStruct,
      responseStruct: PqSignMessageResponseStruct,
    });
    this.#confirmationUIController = confirmationUIController;
  }

  protected async execute(
    request: PqSignMessageRequest,
    resolved: { account: StellarKeyringAccount; wallet: Wallet },
  ): Promise<PqSignMessageResponse> {
    const { account, wallet } = resolved;
    const { message } = request.request.params;

    if (!(await this.#confirm(request, account, message))) {
      throw new UserRejectedRequestError() as unknown as Error;
    }

    // Same account key material as the ed25519 flow, fed to the PQ derivation.
    const accountSeed = StrKey.decodeEd25519SecretSeed(wallet.secret);
    const seed = await deriveSeed(accountSeed, 'ml-dsa-44');
    const { publicKey, secretKey } = generateMlDsa44KeyPair(seed);
    const messageBytes = new TextEncoder().encode(message);
    const signature = signMlDsa44(messageBytes, secretKey);
    verifyMlDsa44(signature, messageBytes, publicKey);

    return {
      signedMessage: bytesToBase64(signature),
      signerAddress: account.address,
      publicKeyHex: bytesToHex(publicKey),
    };
  }

  protected toErrorResponse(
    signerAddress: string,
    error: Sep43Error,
  ): PqSignMessageResponse {
    return {
      // SEP-43 schema requires the field even on error; keep it empty when unknown.
      signedMessage: '',
      signerAddress,
      error: error.toJSON(),
    };
  }

  async #confirm(
    request: PqSignMessageRequest,
    account: StellarKeyringAccount,
    message: string,
  ): Promise<boolean> {
    return (
      (await this.#confirmationUIController.renderConfirmationDialog({
        scope: request.scope,
        renderContext: {
          account,
          message,
        },
        origin: request.origin,
        interfaceKey: ConfirmationInterfaceKey.SignMessage,
      })) === true
    );
  }
}
