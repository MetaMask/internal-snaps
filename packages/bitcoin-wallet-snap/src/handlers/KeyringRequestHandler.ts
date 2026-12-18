import type { KeyringRequest } from '@metamask/keyring-api';
import { FailurePhase, withFailurePhase } from '@metamask/snap-networks-utils';
import type { Json } from '@metamask/snaps-sdk';
import {
  getErrorMessage,
  SnapError,
  UserRejectedRequestError,
} from '@metamask/snaps-sdk';
import { assert, StructError } from '@metamask/superstruct';

import type { ConfirmationRepository } from '../entities';
import {
  AccountCapability,
  AssertionError,
  BroadcastError,
  FormatError,
  InexistentMethodError,
  NotFoundError,
  UserActionError,
  ValidationError,
} from '../entities';
import type { AccountUseCases } from '../use-cases/AccountUseCases';
import { mapToUtxo } from './mappings';
import type { Utxo } from './mappings';
import { parsePsbt } from './parsers';
import {
  BroadcastPsbtRequest,
  ComputeFeeRequest,
  FillPsbtRequest,
  GetUtxoRequest,
  SendTransferRequest,
  SignMessageRequest,
  SignPsbtRequest,
} from './validation';

export type SignPsbtResponse = {
  psbt: string;
  txid: string | null;
  // Present only when broadcast happened. True if the source account's
  // address type allows third-party txid malleation before confirmation
  // (currently only legacy P2PKH).
  canBeMalleable?: boolean;
};

type ComputeFeeResponse = {
  // Fee in satoshis
  fee: string;
};

type BroadcastPsbtResponse = {
  txid: string;
  // True if the source account's address type allows third-party txid
  // malleation before confirmation (currently only legacy P2PKH).
  canBeMalleable: boolean;
};

type FillPsbtResponse = {
  psbt: string;
};

type SignMessageResponse = {
  signature: string;
};

/**
 * Resolves the failure phase of an error thrown while processing a dApp
 * transaction (`signPsbt`, `sendTransfer`, or `broadcastPsbt`).
 *
 * @param error - The error to classify.
 * @returns The phase in which the failure occurred.
 */
function getFailurePhase(error: unknown): FailurePhase {
  if (
    error instanceof StructError ||
    error instanceof FormatError ||
    error instanceof ValidationError
  ) {
    return FailurePhase.Validation;
  }

  // A broadcast failure is the only external service failure that happens in
  // the broadcast phase: fee estimates, synchronization, and other indexer
  // calls fail before the transaction is sent.
  if (error instanceof BroadcastError) {
    return FailurePhase.Broadcast;
  }

  // Anything else failed inside the snap: signing, account lookup, external
  // service calls, or another internal RPC error.
  return FailurePhase.SnapRpc;
}

/**
 * Converts an error thrown by a dApp transaction into a `SnapError` tagged
 * with the phase of the transaction in which it occurred.
 *
 * The extension reads the tag from the error's `data` to classify `Dapp
 * Transaction Failed` events. The error must be a `SnapError` before it
 * leaves the handler: `handleKeyringRequest` converts every other error shape
 * to a plain `Error`, which drops `data`.
 *
 * The JSON-RPC code and message the caller sees are kept as they were before
 * the tagging: the keyring boundary has always reported these failures with
 * the internal error code, and the snap-internal codes of the source errors
 * are not meaningful to the caller.
 *
 * User rejections are rethrown as `UserRejectedRequestError` so the dApp
 * receives the standard `4001` code for a rejected request, with the
 * confirmation phase preserved in the error data.
 *
 * @param error - The error thrown while processing the transaction.
 * @returns The tagged error.
 */
function toTaggedDappTransactionError(error: unknown): SnapError {
  if (error instanceof UserActionError) {
    return withFailurePhase(
      new UserRejectedRequestError(error.message, error.data),
      FailurePhase.Confirmation,
    );
  }

  return withFailurePhase(
    new SnapError(getErrorMessage(error)),
    getFailurePhase(error),
  );
}

export class KeyringRequestHandler {
  readonly #accountsUseCases: AccountUseCases;

  readonly #confirmationRepository: ConfirmationRepository;

  constructor(
    accounts: AccountUseCases,
    confirmationRepository: ConfirmationRepository,
  ) {
    this.#accountsUseCases = accounts;
    this.#confirmationRepository = confirmationRepository;
  }

  async route(request: KeyringRequest): Promise<Json> {
    const { account, request: requestData, origin } = request;
    const { method, params } = requestData;

    switch (method as AccountCapability) {
      case AccountCapability.SignPsbt: {
        return this.#withDappTransactionPhase(async () => {
          assert(params, SignPsbtRequest);
          const { psbt, feeRate, options } = params;
          return this.#signPsbt(account, psbt, origin, options, feeRate);
        });
      }
      case AccountCapability.FillPsbt: {
        assert(params, FillPsbtRequest);
        return this.#fillPsbt(account, params.psbt, params.feeRate);
      }
      case AccountCapability.ComputeFee: {
        assert(params, ComputeFeeRequest);
        return this.#computeFee(account, params.psbt, params.feeRate);
      }
      case AccountCapability.BroadcastPsbt: {
        return this.#withDappTransactionPhase(async () => {
          assert(params, BroadcastPsbtRequest);
          return this.#broadcastPsbt(account, params.psbt, origin);
        });
      }
      case AccountCapability.SendTransfer: {
        return this.#withDappTransactionPhase(async () => {
          assert(params, SendTransferRequest);
          return this.#sendTransfer(
            account,
            params.recipients,
            origin,
            params.feeRate,
          );
        });
      }
      case AccountCapability.GetUtxo: {
        assert(params, GetUtxoRequest);
        return this.#getUtxo(account, params.outpoint);
      }
      case AccountCapability.ListUtxos: {
        return this.#listUtxos(account);
      }
      case AccountCapability.PublicDescriptor: {
        return this.#publicDescriptor(account);
      }
      case AccountCapability.SignMessage: {
        assert(params, SignMessageRequest);
        return this.#signMessage(account, params.message, origin);
      }
      default: {
        throw new InexistentMethodError(
          'Unrecognized Bitcoin account capability',
          {
            account,
            method,
          },
        );
      }
    }
  }

  /**
   * Runs a dApp transaction request and tags any error it throws with the
   * phase of the transaction in which the failure occurred.
   *
   * @param fn - The request handler to run.
   * @returns The response of the request handler.
   */
  async #withDappTransactionPhase<Response>(
    fn: () => Promise<Response>,
  ): Promise<Response> {
    try {
      return await fn();
    } catch (error) {
      throw toTaggedDappTransactionError(error);
    }
  }

  async #signPsbt(
    id: string,
    psbtBase64: string,
    origin: string,
    options: { fill: boolean; broadcast: boolean },
    feeRate?: number,
  ): Promise<SignPsbtResponse> {
    const account = await this.#accountsUseCases.get(id);

    const psbtBase64ToSign = options.fill
      ? (
          await this.#accountsUseCases.fillPsbt(
            id,
            parsePsbt(psbtBase64),
            feeRate,
          )
        ).toString()
      : psbtBase64;

    await this.#confirmationRepository.insertSignPsbt(
      account,
      parsePsbt(psbtBase64ToSign),
      origin,
      options,
    );

    const {
      psbt: signedPsbt,
      txid,
      canBeMalleable,
    } = await this.#accountsUseCases.signPsbt(
      id,
      parsePsbt(psbtBase64ToSign),
      origin,
      { ...options, fill: false },
      feeRate,
    );
    // Invariant: signPsbt sets txid and canBeMalleable together (when broadcast
    // happened) or neither (when it didn't). A txid without the flag would
    // leak a possibly-malleable txid to the consumer.
    if (txid !== undefined && canBeMalleable === undefined) {
      throw new AssertionError(
        'signPsbt returned txid without canBeMalleable flag',
      );
    }
    const response: SignPsbtResponse = {
      psbt: signedPsbt.toString(),
      txid: txid?.toString() ?? null,
    };
    if (canBeMalleable !== undefined) {
      response.canBeMalleable = canBeMalleable;
    }
    return response;
  }

  async #fillPsbt(
    id: string,
    psbtBase64: string,
    feeRate?: number,
  ): Promise<FillPsbtResponse> {
    const psbt = await this.#accountsUseCases.fillPsbt(
      id,
      parsePsbt(psbtBase64),
      feeRate,
    );
    return { psbt: psbt.toString() };
  }

  async #computeFee(
    id: string,
    psbtBase64: string,
    feeRate?: number,
  ): Promise<ComputeFeeResponse> {
    const fee = await this.#accountsUseCases.computeFee(
      id,
      parsePsbt(psbtBase64),
      feeRate,
    );
    return { fee: fee.to_sat().toString() };
  }

  async #broadcastPsbt(
    id: string,
    psbtBase64: string,
    origin: string,
  ): Promise<BroadcastPsbtResponse> {
    const { txid, canBeMalleable } = await this.#accountsUseCases.broadcastPsbt(
      id,
      parsePsbt(psbtBase64),
      origin,
    );
    return { txid: txid.toString(), canBeMalleable };
  }

  async #sendTransfer(
    id: string,
    recipients: { address: string; amount: string }[],
    origin: string,
    feeRate?: number,
  ): Promise<BroadcastPsbtResponse> {
    const { txid, canBeMalleable } = await this.#accountsUseCases.sendTransfer(
      id,
      recipients,
      origin,
      feeRate,
    );
    return { txid: txid.toString(), canBeMalleable };
  }

  async #getUtxo(id: string, outpoint: string): Promise<Utxo> {
    const account = await this.#accountsUseCases.get(id);
    const utxo = account.getUtxo(outpoint);
    if (!utxo) {
      throw new NotFoundError('UTXO not found', { id });
    }
    return mapToUtxo(utxo, account.network);
  }

  async #listUtxos(id: string): Promise<Utxo[]> {
    const account = await this.#accountsUseCases.get(id);
    return account
      .listUnspent()
      .map((utxo) => mapToUtxo(utxo, account.network));
  }

  async #publicDescriptor(id: string): Promise<string> {
    const account = await this.#accountsUseCases.get(id);
    return account.publicDescriptor;
  }

  async #signMessage(
    id: string,
    message: string,
    origin: string,
  ): Promise<SignMessageResponse> {
    const signature = await this.#accountsUseCases.signMessage(
      id,
      message,
      origin,
    );
    return { signature };
  }
}
