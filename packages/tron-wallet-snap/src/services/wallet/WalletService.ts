import { sha256 } from '@metamask/cryptography/sha';
import type { ResolvedAccountAddress } from '@metamask/keyring-api';
import { FailurePhase, withFailurePhase } from '@metamask/snap-networks-utils';
import type { Logger } from '@metamask/snap-networks-utils';
import { SnapError } from '@metamask/snaps-sdk';
import type { Json, JsonRpcRequest } from '@metamask/snaps-sdk';
import { bytesToHex, hexToBytes, isObject } from '@metamask/utils';

import type { TronWebFactory } from '../../clients/tronweb/TronWebFactory';
import type { Network } from '../../constants';
import type { TronKeyringAccount } from '../../entities/tronKeyringAccount';
import {
  TronMultichainErrors,
  TronMultichainMethod,
} from '../../handlers/keyring/keyring-types';
import {
  ResolveAccountAddressRequestStruct,
  ResolveAccountAddressResponseStruct,
  SignMessageRequestStruct,
  SignMessageResponseStruct,
  SignTransactionRequestStruct,
} from '../../validation/structs';
import {
  assertTransactionSignerConsistency,
  assertTransactionStructure,
} from '../../validation/transaction';
import { validateRequest, validateResponse } from '../../validation/validators';
import type { AccountsService } from '../accounts/AccountsService';
/**
 * Reads the JSON-RPC style `code` and `message` of a thrown value.
 *
 * @param error - The thrown value.
 * @returns The error code and message, when present.
 */
function getErrorCodeAndMessage(error: unknown): {
  code?: unknown;
  message?: string;
} {
  if (!isObject(error)) {
    return {};
  }
  return {
    code: error.code,
    message: typeof error.message === 'string' ? error.message : undefined,
  };
}

/**
 * Service responsible for handling wallet operations like signing messages and transactions.
 */
export class WalletService {
  readonly #logger: Logger;

  readonly #accountsService: AccountsService;

  readonly #tronWebFactory: TronWebFactory;

  constructor({
    logger,
    accountsService,
    tronWebFactory,
  }: {
    logger: Logger;
    accountsService: AccountsService;
    tronWebFactory: TronWebFactory;
  }) {
    this.#logger = logger.withPrefix('[💼 WalletService]');
    this.#accountsService = accountsService;
    this.#tronWebFactory = tronWebFactory;
  }

  /**
   * Handles wallet requests by routing them to the appropriate method.
   *
   * @param request - The wallet request containing method and parameters.
   * @param request.account - The account to use for signing.
   * @param request.scope - The scope to use for signing.
   * @param request.method - The method to execute (signMessage or signTransaction).
   * @param request.params - The parameters for the method.
   * @returns The result of the wallet operation.
   * @throws {SnapError} If the method is not supported or if there's an error.
   */
  async handleKeyringRequest({
    account,
    scope,
    method,
    params,
  }: {
    account: TronKeyringAccount;
    scope: Network;
    method: TronMultichainMethod;
    params: Json;
  }): Promise<{ signature: string }> {
    this.#logger.log('Handling wallet request', {
      method,
      accountId: account.id,
      scope,
      params,
    });

    try {
      switch (method) {
        case TronMultichainMethod.SignMessage:
          return await this.signMessage({ account, scope, params });
        case TronMultichainMethod.SignTransaction:
          return await this.signTransaction({ account, scope, params });
        default:
          throw new SnapError(
            'Unsupported wallet method',
            TronMultichainErrors.InvalidParams,
          );
      }
    } catch (error: unknown) {
      this.#logger.error({ error }, 'Error handling wallet request');

      const { code, message } = getErrorCodeAndMessage(error);

      // Explicit codes are checked before message heuristics, so an error
      // that already says what it is (e.g. `-32602` with a message that
      // mentions "rejected") is never reclassified by its message.

      // User rejected the request. Only an explicit rejection code counts:
      // a message that merely mentions "rejected" can come from a network or
      // node error, and the client classifies code 4001 as a user rejection
      // before it reads `data.failurePhase`.
      if (code === 4001 || code === 4100) {
        throw withFailurePhase(
          new SnapError(
            {
              code: 4001,
              message: TronMultichainErrors.UserRejected.message,
            },
            TronMultichainErrors.UserRejected,
          ),
          FailurePhase.Confirmation,
        );
      }

      // Invalid parameters: an explicit code wins over the message
      // heuristic, so a coded error whose message merely contains "Invalid"
      // keeps its own classification.
      if (
        code === -32602 ||
        (code === undefined && message?.includes('Invalid'))
      ) {
        throw withFailurePhase(
          new SnapError(
            {
              code: TronMultichainErrors.InvalidParams.code,
              message: message ?? TronMultichainErrors.InvalidParams.message,
            },
            TronMultichainErrors.InvalidParams,
          ),
          FailurePhase.Validation,
        );
      }

      // Unknown error: surface the generic JSON-RPC internal-error code at
      // the top level. Some clients treat a top-level 5000 as a user
      // rejection, which would turn generic signing failures into rejection
      // toasts; the UnknownError descriptor's 5000 stays in `data`.
      throw withFailurePhase(
        new SnapError(
          {
            code: -32603,
            message: message ?? TronMultichainErrors.UnknownError.message,
          },
          TronMultichainErrors.UnknownError,
        ),
        FailurePhase.SnapRpc,
      );
    }
  }

  /**
   * Signs a plain text message with a Tron account.
   * The signature can be used to verify ownership of the account.
   *
   * @param request - The sign message request.
   * @param request.account - The account to sign with.
   * @param request.scope - The scope to use for signing.
   * @param request.params - The request parameters containing address and message.
   * @returns An object containing the signature.
   */
  async signMessage({
    account,
    scope,
    params,
  }: {
    account: TronKeyringAccount;
    scope: Network;
    params: Json;
  }): Promise<{ signature: string }> {
    try {
      // Validate the params structure
      validateRequest(params, SignMessageRequestStruct);

      const { address, message } = params;

      // Derive the private key for signing
      const { privateKeyHex } = await this.#accountsService.deriveTronKeypair({
        entropySource: account.entropySource,
        derivationPath: account.derivationPath,
      });

      // Create a TronWeb instance for message signing
      // We can use any network since we're just signing a message
      const tronWeb = this.#tronWebFactory.createClient(scope, privateKeyHex);

      // Decode the base64 message to get the raw message
      // eslint-disable-next-line no-restricted-globals
      const decodedMessage = Buffer.from(message, 'base64').toString('utf8');

      // Sign the message using TronWeb's signMessageV2
      const signature = tronWeb.trx.signMessageV2(
        decodedMessage,
        privateKeyHex,
      );

      const result = {
        signature,
      };

      validateResponse(result, SignMessageResponseStruct);

      this.#logger.log('Message signed successfully', { address });

      return result;
    } catch (error: unknown) {
      this.#logger.error({ error }, 'Error signing message');
      throw error;
    }
  }

  /**
   * Signs a Tron transaction.
   * The transaction rawDataHex must be provided as a hex-encoded string.
   *
   * @param request - The sign transaction request.
   * @param request.account - The account to sign with.
   * @param request.scope - The scope to use for signing.
   * @param request.params - The request parameters containing scope, address, and transaction.
   * @returns An object containing the signature.
   */
  async signTransaction({
    account,
    scope,
    params,
  }: {
    account: TronKeyringAccount;
    scope: Network;
    params: Json;
  }): Promise<{ signature: string }> {
    try {
      // Validate the params structure
      validateRequest(params, SignTransactionRequestStruct);

      const {
        address,
        transaction: { rawDataHex, type },
      } = params;

      // Derive the private key for signing
      const { privateKeyHex, address: signerAddress } =
        await this.#accountsService.deriveTronKeypair({
          entropySource: account.entropySource,
          derivationPath: account.derivationPath,
        });

      // Create a TronWeb instance for transaction signing
      const tronWeb = this.#tronWebFactory.createClient(scope, privateKeyHex);

      // Rebuild the transaction from hex (same logic as clientRequest handler)
      const rawData: unknown =
        tronWeb.utils.deserializeTx.deserializeTransaction(type, rawDataHex);
      assertTransactionStructure(rawData);
      assertTransactionSignerConsistency(rawData, signerAddress);

      const txID = bytesToHex(await sha256(hexToBytes(rawDataHex))).slice(2);
      const transaction = {
        visible: false,
        txID,

        raw_data: rawData,

        raw_data_hex: rawDataHex,
      };

      // Sign exactly the payload the dApp submitted. We never modify the
      // transaction (expiration/TAPOS) here: the dApp broadcasts using its
      // original TxID, so any change would invalidate the broadcast.
      const signedTx = await tronWeb.trx.sign(transaction, privateKeyHex);

      // Extract the signature from the signed transaction
      // signedTx.signature is an array of hex strings
      const signature = signedTx.signature[0] ?? '';

      const result = {
        signature: `0x${signature}`,
      };

      this.#logger.log('Transaction signed successfully', { address, scope });

      return result;
    } catch (error: unknown) {
      this.#logger.error({ error }, 'Error signing transaction');

      const { code, message } = getErrorCodeAndMessage(error);

      // Check if it's a transaction format error. Only uncoded errors go
      // through the message heuristic: an explicit code already says what
      // the error is, and the handler boundary classifies it.
      if (
        code === undefined &&
        (message?.includes('deserialize') ||
          message?.includes('parse') ||
          message?.includes('invalid'))
      ) {
        throw new SnapError(
          {
            code: TronMultichainErrors.InvalidParams.code,
            message: `Invalid transaction format: ${message}`,
          },
          TronMultichainErrors.InvalidTransaction,
        );
      }

      throw error;
    }
  }

  /**
   * Resolves the address of an account from a signing request.
   *
   * This is required by the routing system of MetaMask to dispatch
   * incoming non-EVM dapp signing requests.
   *
   * @param keyringAccounts - The accounts available in the keyring.
   * @param scope - Request's scope (CAIP-2 chain ID).
   * @param request - Signing request object.
   * @returns A Promise that resolves to the account address in CAIP-10 format
   * that must be used to process this signing request.
   * @throws If the request is invalid or no matching account is found.
   */
  async resolveAccountAddress(
    keyringAccounts: TronKeyringAccount[],
    scope: Network,
    request: JsonRpcRequest,
  ): Promise<ResolvedAccountAddress> {
    this.#logger.log('Resolving account address', {
      accountCount: keyringAccounts.length,
      scope,
      request,
    });

    // Filter accounts that support this scope
    const accountsWithThisScope = keyringAccounts.filter((account) =>
      account.scopes.includes(scope),
    );

    if (accountsWithThisScope.length === 0) {
      throw new Error(`No accounts with scope: ${scope}`);
    }

    // Validate the request structure (method and params)
    validateRequest(request, ResolveAccountAddressRequestStruct);

    // Extract the params from the validated request
    const { params } = request;

    // Validate that address exists in params
    const { address } = params;
    if (!address || typeof address !== 'string') {
      throw new Error('Address parameter is required and must be a string');
    }

    const addressToValidate = address;

    // Validate that the address is a valid Tron address
    const tronWeb = this.#tronWebFactory.createClient(scope);

    const isValid = tronWeb.isAddress(addressToValidate);
    if (!isValid) {
      throw new Error(`Invalid Tron address: ${addressToValidate}`);
    }

    // Find the account in the keyring that matches the address
    const foundAccount = accountsWithThisScope.find(
      (account) => account.address === addressToValidate,
    );

    if (!foundAccount) {
      throw new Error(
        `Account not found in keyring for address: ${addressToValidate}`,
      );
    }

    // Return the address in CAIP-10 format
    // CAIP-10 format: chainId:address (e.g., "tron:0x2b6653dc:TJRabPrwbZy45sbavfcjinPJC18kjpRTv8")
    const caip10Address =
      `${scope}:${addressToValidate}` as ResolvedAccountAddress['address'];

    // Validate the response format
    validateResponse(caip10Address, ResolveAccountAddressResponseStruct);

    this.#logger.log('Address resolved successfully', {
      address: addressToValidate,
      caip10Address,
      accountId: foundAccount.id,
    });

    return {
      address: caip10Address,
    };
  }
}
