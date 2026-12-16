import { FeeType, TransactionType } from '@metamask/keyring-api';
import {
  DEFAULT_METAMASK_ORIGIN,
  normalizeError,
} from '@metamask/snap-networks-utils';
import type { Logger } from '@metamask/snap-networks-utils';
import { InvalidParamsError, MethodNotFoundError } from '@metamask/snaps-sdk';
import type { Json, JsonRpcRequest } from '@metamask/snaps-sdk';
import { assert, create } from '@metamask/superstruct';
import { bytesToHex } from '@metamask/utils';
import {
  address as asAddress,
  compileTransaction,
  getBase58Codec,
  getBase64Codec,
  getUtf8Codec,
  pipe,
} from '@solana/kit';

import { Networks } from '../../constants/solana';
import { FeeCalculator } from '../../fees';
import { fromTransactionToBase64String } from '../../sdk-extensions/codecs';
import type { AccountsService, ApproveTokenService } from '../../services';
import type { SendService } from '../../services/send/SendService';
import type { OnAddressInputRequest } from '../../services/send/types';
import type {
  SolanaSignMessageBatchRequest,
  SolanaSignMessageBatchResult,
  WalletService,
} from '../../services/wallet/WalletService';
import { lamportsToSol } from '../../utils/conversion';
import { ClientRequestMethod } from './types';
import {
  ApproveCardAmountRequestStruct,
  ApproveCardAmountResponseStruct,
  PackPartnerRequestStruct,
  ComputeFeeRequestStruct,
  ComputeFeeResponseStruct,
  GetMaxSendableAmountRequestStruct,
  GetMaxSendableAmountResponseStruct,
  OnAddressInputRequestStruct,
  OnAmountInputRequestStruct,
  OnConfirmSendRequestStruct,
  parseCardMessage,
  parseProofOfOwnershipMessage,
  parseRewardsMessage,
  SignAndSendTransactionRequestStruct,
  SignAndSendTransactionResponseStruct,
  SignAndSendTransactionWithoutConfirmationRequestStruct,
  SignCardMessageRequestStruct,
  SignProofOfOwnershipBatchRequestStruct,
  SignProofOfOwnershipBatchResponseStruct,
  SignProofOfOwnershipRequestStruct,
  SignProofOfOwnershipResponseStruct,
  SignRewardsMessageRequestStruct,
  ValidationResponseStruct,
} from './validation';
import type {
  ComputeFeeResponse,
  SignAndSendTransactionResponse,
  SignProofOfOwnershipBatchResponse,
  SignProofOfOwnershipResponse,
} from './validation';

/**
 * Checks whether a batch message-signing result is an item-level error.
 *
 * @param signedMessage - The result returned by wallet batch signing.
 * @returns Whether the result is an error response.
 */
function isSignMessageBatchError(
  signedMessage: SolanaSignMessageBatchResult,
): signedMessage is Extract<SolanaSignMessageBatchResult, { error: string }> {
  return Object.hasOwn(signedMessage, 'error');
}

export class ClientRequestHandler {
  readonly #accountsService: AccountsService;

  readonly #walletService: WalletService;

  readonly #logger: Logger;

  readonly #sendService: SendService;

  readonly #approveTokenService: ApproveTokenService;

  constructor(
    accountsService: AccountsService,
    walletService: WalletService,
    logger: Logger,
    sendService: SendService,
    approveTokenService: ApproveTokenService,
  ) {
    this.#accountsService = accountsService;
    this.#walletService = walletService;
    this.#logger = logger.withPrefix('[👋 ClientRequestHandler]');
    this.#sendService = sendService;
    this.#approveTokenService = approveTokenService;
  }

  /**
   * Handles JSON-RPC requests originating exclusively from the client - as defined in [SIP-31](https://github.com/MetaMask/SIPs/blob/main/SIPS/sip-31.md) -
   * by routing them to the appropriate use case, based on the method.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request.
   * @throws {MethodNotFoundError} If the method is not found.
   * @throws {InvalidParamsError} If the params are invalid.
   */
  async handle(request: JsonRpcRequest): Promise<Json> {
    this.#logger.log('Handling client request', request);

    const { method } = request;

    switch (method) {
      // TODO: Deprecate this method in the next major version
      case ClientRequestMethod.SignAndSendTransactionWithoutConfirmation:
        return this.#handleSignAndSendWithoutConfirmation(request);

      case ClientRequestMethod.ConfirmSend:
        return this.#handleConfirmSend(request);
      case ClientRequestMethod.SignAndSendTransaction:
        return this.#handleSignAndSendTransaction(request);
      case ClientRequestMethod.SignPackPartnerBuy:
      case ClientRequestMethod.SignPackPartnerBuyback:
        return this.#handleSignPackPartner(request);
      case ClientRequestMethod.ComputeFee:
        return this.#handleComputeFee(request);
      case ClientRequestMethod.GetMaxSendableAmount:
        return this.#handleGetMaxSendableAmount(request);
      case ClientRequestMethod.OnAddressInput:
        return this.#handleOnAddressInput(request);
      case ClientRequestMethod.OnAmountInput:
        return this.#handleOnAmountInput(request);
      case ClientRequestMethod.SignRewardsMessage:
        return this.#handleSignRewardsMessage(request);
      case ClientRequestMethod.SignCardMessage:
        return this.#handleSignCardMessage(request);
      case ClientRequestMethod.ApproveCardAmount:
        return this.#handleApproveCardAmount(request);
      case ClientRequestMethod.SignProofOfOwnership:
        return this.#handleSignProofOfOwnership(request);
      case ClientRequestMethod.SignProofOfOwnershipBatch:
        return this.#handleSignProofOfOwnershipBatch(request);
      default:
        throw new MethodNotFoundError() as Error;
    }
  }

  /**
   * Handles signing and sending a transaction without confirmation.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request.
   * @throws {InvalidParamsError} If the params are invalid.
   * @deprecated
   */
  async #handleSignAndSendWithoutConfirmation(
    request: JsonRpcRequest,
  ): Promise<Json> {
    try {
      assert(request, SignAndSendTransactionWithoutConfirmationRequestStruct);
    } catch (error) {
      const errorToThrow = new InvalidParamsError() as Error;
      errorToThrow.cause = error;
      throw errorToThrow;
    }

    const {
      params: {
        transaction: base64EncodedTransaction,
        options,
        account: { address },
        scope,
      },
    } = request;

    const account = await this.#accountsService.findByAddress(address);
    if (!account) {
      throw new InvalidParamsError(`Account not found: ${address}`) as Error;
    }

    return this.#walletService.signAndSendTransaction(
      account,
      base64EncodedTransaction,
      scope,
      DEFAULT_METAMASK_ORIGIN,
      options,
    );
  }

  async #handleSignAndSendTransaction(request: JsonRpcRequest): Promise<Json> {
    try {
      assert(request, SignAndSendTransactionRequestStruct);
    } catch (error) {
      const errorToThrow = new InvalidParamsError() as Error;
      errorToThrow.cause = error;
      throw errorToThrow;
    }

    const {
      params: {
        transaction: base64EncodedTransaction,
        options,
        accountId,
        scope,
      },
    } = request;

    const account = await this.#accountsService.findById(accountId);
    if (!account) {
      throw new InvalidParamsError(`Account not found: ${accountId}`) as Error;
    }

    const { signature } = await this.#walletService.signAndSendTransaction(
      account,
      base64EncodedTransaction,
      scope,
      DEFAULT_METAMASK_ORIGIN,
      options,
    );

    const result: SignAndSendTransactionResponse = {
      transactionId: signature,
    };

    assert(result, SignAndSendTransactionResponseStruct);

    return result;
  }

  /**
   * Routes a client-only Pack Partner request to its atomic validator/signer.
   * Identity is resolved from the keyring; caller-supplied policy overrides are rejected.
   *
   * @param request - The internal JSON-RPC signing request.
   * @returns The signed transaction without submitting it or opening confirmation UI.
   */
  async #handleSignPackPartner(request: JsonRpcRequest): Promise<Json> {
    try {
      assert(request, PackPartnerRequestStruct);
    } catch (error) {
      const errorToThrow = new InvalidParamsError() as Error;
      errorToThrow.cause = error;
      throw errorToThrow;
    }

    const account = await this.#accountsService.findById(
      request.params.accountId,
    );
    if (!account) {
      throw new InvalidParamsError(
        `Account not found: ${request.params.accountId}`,
      ) as Error;
    }
    if (!account.scopes.includes(request.params.scope)) {
      throw new InvalidParamsError(
        'Account does not support the requested Solana network',
      ) as Error;
    }

    if (request.method === ClientRequestMethod.SignPackPartnerBuyback) {
      return this.#walletService.signPackPartnerBuyback(
        account,
        request.params.transaction,
        request.params.context,
        request.params.scope,
      );
    }
    return this.#walletService.signPackPartnerBuy(
      account,
      request.params.transaction,
      request.params.context,
      request.params.scope,
    );
  }

  /**
   * Handles the confirmation of a send transaction.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request.
   * @throws {InvalidParamsError} If the params are invalid.
   */
  async #handleConfirmSend(request: JsonRpcRequest): Promise<Json> {
    try {
      assert(request, OnConfirmSendRequestStruct);
    } catch (error) {
      const errorToThrow = new InvalidParamsError() as Error;
      errorToThrow.cause = error;
      throw errorToThrow;
    }
    const result = await this.#sendService.confirmSend(request);

    return result;
  }

  /**
   * Handles the computation of a fee for a transaction.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request.
   * @throws {InvalidParamsError} If the params are invalid.
   */
  async #handleComputeFee(request: JsonRpcRequest): Promise<Json> {
    try {
      assert(request, ComputeFeeRequestStruct);
    } catch (error) {
      const errorToThrow = new InvalidParamsError() as Error;
      errorToThrow.cause = error;
      throw errorToThrow;
    }

    const {
      params: { transaction, scope },
    } = request;

    const { baseFee, priorityFee } = FeeCalculator.calculateFee(transaction);

    const units = Networks[scope].nativeToken.symbol;
    const type = Networks[scope].nativeToken.caip19Id;

    const result: ComputeFeeResponse = [
      {
        type: FeeType.Base,
        asset: {
          unit: units,
          type,
          amount: lamportsToSol(baseFee).toString(),
          fungible: true,
        },
      },
      {
        type: FeeType.Priority,
        asset: {
          unit: units,
          type,
          amount: lamportsToSol(priorityFee).toString(),
          fungible: true,
        },
      },
    ];

    assert(result, ComputeFeeResponseStruct);

    return result;
  }

  /**
   * Handles the computation of the maximum amount that can be sent.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The maximum sendable amount. When the fee, the rent-exempt
   * minimum, or the recipient ATA rent is the only reason nothing can pass, the
   * whole balance of the asset being sent is returned, so the client can still
   * offer it as the max and let `onAmountInput` explain the shortfall.
   * @throws {InvalidParamsError} If the params are invalid.
   */
  async #handleGetMaxSendableAmount(request: JsonRpcRequest): Promise<Json> {
    try {
      assert(request, GetMaxSendableAmountRequestStruct);
    } catch (error) {
      const errorToThrow = new InvalidParamsError() as Error;
      errorToThrow.cause = error;
      throw errorToThrow;
    }

    const result = await this.#sendService.getMaxSendableAmount(request);

    assert(result, GetMaxSendableAmountResponseStruct);

    return result;
  }

  /**
   * Handles the input of an address.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request.
   * @throws {InvalidParamsError} If the params are invalid.
   */
  async #handleOnAddressInput(request: JsonRpcRequest): Promise<Json> {
    let parsed: OnAddressInputRequest;
    try {
      parsed = create(request, OnAddressInputRequestStruct);
    } catch (error) {
      const errorToThrow = new InvalidParamsError() as Error;
      errorToThrow.cause = error;
      throw errorToThrow;
    }

    const {
      params: { value, scope },
    } = parsed;
    const result = await this.#sendService.onAddressInput(value, scope);

    assert(result, ValidationResponseStruct);

    return result;
  }

  /**
   * Handles the input of an amount.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request.
   * @throws {InvalidParamsError} If the params are invalid.
   */
  async #handleOnAmountInput(request: JsonRpcRequest): Promise<Json> {
    try {
      assert(request, OnAmountInputRequestStruct);
    } catch (error) {
      const errorToThrow = new InvalidParamsError() as Error;
      errorToThrow.cause = error;
      throw errorToThrow;
    }

    const result = await this.#sendService.onAmountInput(request);

    assert(result, ValidationResponseStruct);

    return result;
  }

  /**
   * Handles the signing of a rewards message, of format `'rewards,{address},{timestamp}'` base64 encoded.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request.
   * @throws {InvalidParamsError} If the account is not found or if the address in the message doesn't match the signing account.
   */
  async #handleSignRewardsMessage(request: JsonRpcRequest): Promise<Json> {
    assert(request, SignRewardsMessageRequestStruct);

    const {
      params: { accountId, message },
    } = request;

    const account = await this.#accountsService.findById(accountId);
    if (!account) {
      throw new InvalidParamsError(`Account not found: ${accountId}`) as Error;
    }

    // Parse the rewards message to extract the address
    const { address: messageAddress } = parseRewardsMessage(message);

    // Validate that the address in the message matches the signing account
    if (messageAddress !== account.address) {
      throw new InvalidParamsError(
        `Address in rewards message (${messageAddress}) does not match signing account address (${account.address})`,
      ) as Error;
    }

    const result = await this.#walletService.signMessage(account, message);

    return result;
  }

  /**
   * Handles the signing of a card message in SIWS (Sign-In with Solana) format.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request.
   * @throws {InvalidParamsError} If the account is not found or if the address in the message doesn't match the signing account.
   */
  async #handleSignCardMessage(request: JsonRpcRequest): Promise<Json> {
    try {
      assert(request, SignCardMessageRequestStruct);
    } catch (error) {
      const errorToThrow = new InvalidParamsError() as Error;
      errorToThrow.cause = error;
      throw errorToThrow;
    }

    const {
      params: { accountId, message },
    } = request;

    const account = await this.#accountsService.findById(accountId);
    if (!account) {
      throw new InvalidParamsError(`Account not found: ${accountId}`) as Error;
    }

    // Parse the card message to extract the address
    const { address: messageAddress } = parseCardMessage(message);

    // Validate that the address in the message matches the signing account
    if (messageAddress !== account.address) {
      throw new InvalidParamsError(
        `Address in card message (${messageAddress}) does not match signing account address (${account.address})`,
      ) as Error;
    }

    const result = await this.#walletService.signMessage(account, message);

    return result;
  }

  /**
   * Handles the approval of a card amount by creating and signing a token approval transaction.
   * This creates an SPL token `approve` instruction that allows the delegate to spend tokens
   * from the user's associated token account.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response containing the transaction ID.
   * @throws {InvalidParamsError} If the account is not found or params are invalid.
   */
  async #handleApproveCardAmount(request: JsonRpcRequest): Promise<Json> {
    try {
      assert(request, ApproveCardAmountRequestStruct);
    } catch (error) {
      const errorToThrow = new InvalidParamsError() as Error;
      errorToThrow.cause = error;
      throw errorToThrow;
    }

    const {
      params: { accountId, amount, mint, delegate, scope },
    } = request;

    const account = await this.#accountsService.findById(accountId);
    if (!account) {
      throw new InvalidParamsError(`Account not found: ${accountId}`) as Error;
    }

    const network = scope;

    // Build the approval transaction message using the service
    const transactionMessage =
      await this.#approveTokenService.buildApprovalTransactionMessage({
        account,
        mint: asAddress(mint),
        delegate: asAddress(delegate),
        amount,
        network,
      });

    // Compile and encode the transaction
    const transaction = compileTransaction(transactionMessage);
    const base64EncodedTransaction = fromTransactionToBase64String(transaction);

    // Sign and send the transaction
    const { signature } = await this.#walletService.signAndSendTransaction(
      account,
      base64EncodedTransaction,
      network,
      DEFAULT_METAMASK_ORIGIN,
      undefined,
      TransactionType.TokenApprove,
    );

    const result = { signature };

    assert(result, ApproveCardAmountResponseStruct);

    return result;
  }

  /**
   * Handles the silent signing of a proof-of-ownership message, of format `'metamask:proof-of-ownership:{nonce}:{address}'`.
   * Used by `@metamask/profile-metrics-controller` to prove wallet control of an address; no user prompt, gated to the `metamask` origin (see `metamaskPermissions`) and bound to the message prefix.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request.
   * @throws {InvalidParamsError} If the account is not found or if the address in the message doesn't match the signing account.
   */
  async #handleSignProofOfOwnership(request: JsonRpcRequest): Promise<Json> {
    assert(request, SignProofOfOwnershipRequestStruct);

    const {
      params: { accountId, message },
    } = request;

    const account = await this.#accountsService.findById(accountId);
    if (!account) {
      throw new InvalidParamsError(`Account not found: ${accountId}`) as Error;
    }

    // Parse the proof-of-ownership message to extract the address
    const { address: messageAddress } = parseProofOfOwnershipMessage(message);

    // Validate that the address in the message matches the signing account
    if (messageAddress !== account.address) {
      throw new InvalidParamsError(
        `Address in proof-of-ownership message (${messageAddress}) does not match signing account address (${account.address})`,
      ) as Error;
    }

    // `WalletService.signMessage` expects a base64-encoded message
    const base64Message = pipe(
      message,
      getUtf8Codec().encode,
      getBase64Codec().decode,
    );

    const { signature: base58Signature } =
      await this.#walletService.signMessage(account, base64Message);

    const signature = this.#toProofOfOwnershipSignature(base58Signature);

    const result: SignProofOfOwnershipResponse = { signature };

    assert(result, SignProofOfOwnershipResponseStruct);

    return result;
  }

  /**
   * Handles silent batch signing of proof-of-ownership messages.
   *
   * Valid items are signed together so the wallet service can group key
   * derivation by entropy source. Invalid items return per-item errors instead
   * of failing the whole batch.
   *
   * @param request - The JSON-RPC request containing the batch items.
   * @returns The response to the JSON-RPC request.
   */
  async #handleSignProofOfOwnershipBatch(
    request: JsonRpcRequest,
  ): Promise<Json> {
    assert(request, SignProofOfOwnershipBatchRequestStruct);

    const {
      params: { items },
    } = request;
    const uniqueAccountIds = [
      ...new Set(items.map(({ accountId }) => accountId)),
    ];
    const accounts = await this.#accountsService.findByIds(uniqueAccountIds);
    const accountsById = new Map(
      accounts.map((account) => [account.id.toLowerCase(), account]),
    );
    const results: SignProofOfOwnershipBatchResponse['results'] = new Array(
      items.length,
    );
    const signingRequestsMetadata: {
      index: number;
      accountId: string;
    }[] = [];

    const signingRequests: SolanaSignMessageBatchRequest[] = [];

    items.forEach(({ accountId, message }, index) => {
      const account = accountsById.get(accountId.toLowerCase());
      if (!account) {
        results[index] = {
          accountId,
          error: `Account not found: ${accountId}`,
        };
        return;
      }

      try {
        const { address: messageAddress } =
          parseProofOfOwnershipMessage(message);

        if (messageAddress !== account.address) {
          results[index] = {
            accountId,
            error: `Address in proof-of-ownership message (${messageAddress}) does not match signing account address (${account.address})`,
          };
          return;
        }

        const base64Message = pipe(
          message,
          getUtf8Codec().encode,
          getBase64Codec().decode,
        );

        signingRequestsMetadata.push({
          index,
          accountId,
        });

        signingRequests.push({
          account,
          message: base64Message,
        });
      } catch (error) {
        results[index] = {
          accountId,
          error: normalizeError(error).message,
        };
      }
    });

    const signedMessages =
      await this.#walletService.signMessages(signingRequests);

    signedMessages.forEach((signedMessage, signingRequestIndex) => {
      // Strip `| undefined` away, both `signingRequests` and `signedMessages` have
      // the same size, thus, this is safe to not consider `undefined` here.
      const { index, accountId } = signingRequestsMetadata[
        signingRequestIndex
      ] as (typeof signingRequestsMetadata)[number];

      if (isSignMessageBatchError(signedMessage)) {
        results[index] = {
          accountId,
          error: signedMessage.error,
        };
        return;
      }

      results[index] = {
        accountId,
        signature: this.#toProofOfOwnershipSignature(signedMessage.signature),
      };
    });

    const result: SignProofOfOwnershipBatchResponse = { results };

    assert(result, SignProofOfOwnershipBatchResponseStruct);

    return result;
  }

  /**
   * Converts a wallet-standard base58 ed25519 signature into the strict hex
   * format expected by the identity auth proof-of-ownership API.
   *
   * @param base58Signature - The base58-encoded signature returned by Solana
   * wallet signing.
   * @returns The same signature encoded as 0x-prefixed hex.
   */
  #toProofOfOwnershipSignature(base58Signature: string): `0x${string}` {
    return bytesToHex(
      Uint8Array.from(getBase58Codec().encode(base58Signature)),
    );
  }
}
