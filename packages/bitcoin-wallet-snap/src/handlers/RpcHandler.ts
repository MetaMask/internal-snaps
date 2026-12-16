import { BtcScope } from '@metamask/keyring-api';
import {
  DEFAULT_METAMASK_ORIGIN,
  normalizeError,
  resolveFlowTransactionType,
} from '@metamask/snap-networks-utils';
import type {
  ProofOfOwnershipBatchRequestItem,
  ProofOfOwnershipBatchResponse,
} from '@metamask/snap-networks-utils';
import type { Json, JsonRpcRequest } from '@metamask/snaps-sdk';
import {
  assert,
  array,
  enums,
  object,
  optional,
  record,
  string,
  unknown,
} from '@metamask/superstruct';
import type { CaipAssetType } from '@metamask/utils';
import { Verifier } from 'bip322-js';

import {
  AssertionError,
  FormatError,
  InexistentMethodError,
  ValidationError,
} from '../entities';
import type { BitcoinAccount, CodifiedError, Logger } from '../entities';
import type {
  AccountUseCases,
  SendFlowUseCases,
  SignProofOfOwnershipMessageBatchRequest,
  SignProofOfOwnershipMessageBatchResult,
} from '../use-cases';
import { formatBtcAmount } from '../utils/format-btc';
import { scopeToNetwork } from './caip';
import type { TransactionFee } from './mappings';
import { mapPsbtToTransaction, mapToTransactionFees } from './mappings';
import { parsePsbt } from './parsers';
import type {
  ConfirmSendRequest,
  GetMaxSendableAmountRequest,
  GetMaxSendableAmountResponse,
  OnAddressInputRequest,
  OnAmountInputRequest,
} from './types';
import type { ValidationResponse } from './validation';
import {
  NO_ERRORS_RESPONSE,
  INVALID_RESPONSE,
  ConfirmSendRequestStruct,
  GetMaxSendableAmountRequestStruct,
  OnAddressInputRequestStruct,
  OnAmountInputRequestStruct,
  RpcMethod,
  SendErrorCodes,
  validateAmount,
  validateAddress,
  validateAccountBalance,
  validateDustLimit,
  parseRewardsMessage,
  parseProofOfOwnershipMessage,
  canonicalizeBitcoinAddress,
} from './validation';

const CreateSendFormRequest = object({
  account: string(),
  scope: optional(enums(Object.values(BtcScope))), // We don't use the scope but need to define it for validation
  assetId: optional(string()), // We don't use the Caip19 but need to define it for validation
});

const SendPsbtRequest = object({
  accountId: string(),
  transaction: string(),
  scope: optional(enums(Object.values(BtcScope))), // We don't use the scope but need to define it for validation
  options: optional(record(string(), unknown())), // We don't use the options but need to define it for validation
});

export const ComputeFeeRequest = object({
  accountId: string(),
  transaction: string(),
  scope: enums(Object.values(BtcScope)),
});

type SendTransactionResponse = {
  transactionId: string;
  // True if the source account's address type allows third-party txid
  // malleation before confirmation (currently only legacy P2PKH).
  canBeMalleable: boolean;
};

const VerifyMessageRequest = object({
  address: string(),
  message: string(),
  signature: string(),
});

const SignRewardsMessageRequest = object({
  accountId: string(),
  message: string(),
});

const SignProofOfOwnershipRequest = object({
  accountId: string(),
  message: string(),
});

/**
 * Validates one proof-of-ownership batch request item.
 *
 * Batch items intentionally validate messages as plain strings so invalid
 * proof messages can be reported per item instead of failing the whole batch.
 */
const SignProofOfOwnershipBatchRequestItem = object({
  accountId: string(),
  message: string(),
});

/**
 * Validates `signProofOfOwnershipBatch` request params.
 */
const SignProofOfOwnershipBatchRequest = object({
  items: array(SignProofOfOwnershipBatchRequestItem),
});

type SignProofOfOwnershipBatchResponse = ProofOfOwnershipBatchResponse;

/**
 * Checks whether a batch proof-signing result is an item-level error.
 *
 * @param signedMessage - The result returned by batch proof signing.
 * @returns Whether the result is an error response.
 */
function isSignProofOfOwnershipMessageBatchError(
  signedMessage: SignProofOfOwnershipMessageBatchResult,
): signedMessage is Extract<
  SignProofOfOwnershipMessageBatchResult,
  { error: string }
> {
  return Object.hasOwn(signedMessage, 'error');
}

export class RpcHandler {
  readonly #logger: Logger;

  readonly #sendFlowUseCases: SendFlowUseCases;

  readonly #accountUseCases: AccountUseCases;

  constructor(
    sendFlow: SendFlowUseCases,
    accounts: AccountUseCases,
    logger: Logger,
  ) {
    this.#logger = logger;
    this.#sendFlowUseCases = sendFlow;
    this.#accountUseCases = accounts;
  }

  async route(origin: string, request: JsonRpcRequest): Promise<Json> {
    const { method, params } = request;
    if (!params) {
      throw new FormatError('Missing params');
    }

    switch (method as RpcMethod) {
      case RpcMethod.StartSendTransactionFlow: {
        assert(params, CreateSendFormRequest);
        return this.#executeSendFlow(params.account, origin);
      }
      case RpcMethod.SignAndSendTransaction: {
        assert(params, SendPsbtRequest);
        return this.#signAndSend(
          params.accountId,
          params.transaction,
          origin,
          params.options,
        );
      }
      case RpcMethod.ComputeFee: {
        assert(params, ComputeFeeRequest);
        return this.#computeFee(
          params.accountId,
          params.transaction,
          params.scope,
        );
      }
      case RpcMethod.OnAddressInput: {
        assert(params, OnAddressInputRequestStruct);
        return this.#onAddressInput(params);
      }
      case RpcMethod.OnAmountInput: {
        assert(params, OnAmountInputRequestStruct);
        return this.#onAmountInput(params);
      }
      case RpcMethod.GetMaxSendableAmount: {
        assert(params, GetMaxSendableAmountRequestStruct);
        return this.#getMaxSendableAmount(params);
      }
      case RpcMethod.ConfirmSend: {
        assert(params, ConfirmSendRequestStruct);
        return await this.#confirmSend(params);
      }
      case RpcMethod.VerifyMessage: {
        assert(params, VerifyMessageRequest);
        return this.#verifyMessage(
          params.address,
          params.message,
          params.signature,
        );
      }
      case RpcMethod.SignRewardsMessage: {
        assert(params, SignRewardsMessageRequest);
        return this.#signRewardsMessage(params.accountId, params.message);
      }
      case RpcMethod.SignProofOfOwnership: {
        assert(params, SignProofOfOwnershipRequest);
        return this.#signProofOfOwnership(params.accountId, params.message);
      }
      case RpcMethod.SignProofOfOwnershipBatch: {
        assert(params, SignProofOfOwnershipBatchRequest);
        return this.#signProofOfOwnershipBatch(params.items);
      }

      default:
        throw new InexistentMethodError(`Method not found: ${method}`);
    }
  }

  async #executeSendFlow(
    account: string,
    origin: string,
  ): Promise<SendTransactionResponse | null> {
    const psbt = await this.#sendFlowUseCases.display(account);
    if (!psbt) {
      return null;
    }
    const { txid, canBeMalleable } = await this.#accountUseCases.signPsbt(
      account,
      psbt,
      origin,
      { fill: false, broadcast: true },
    );
    if (!txid) {
      throw new AssertionError('Missing transaction ID');
    }
    if (canBeMalleable === undefined) {
      throw new AssertionError(
        'signPsbt returned txid without canBeMalleable flag',
      );
    }

    return { transactionId: txid.toString(), canBeMalleable };
  }

  async #signAndSend(
    accountId: string,
    transaction: string,
    origin: string,
    options?: Record<string, unknown>,
  ): Promise<SendTransactionResponse | null> {
    const psbt = parsePsbt(transaction);

    /**
     * The unified swap/bridge flow passes the source and destination asset ids
     * in the request options, which classify the transaction as a same-chain
     * swap or a cross-chain bridge. Bitcoin transactions carry no destination
     * chain, so this is the only signal available. Other callers omit the
     * options and fall back to the balance-derived classification.
     */
    const sourceAssetId = options?.sourceAssetId;
    const destAssetId = options?.destAssetId;
    const transactionType = resolveFlowTransactionType({
      sourceAssetId:
        typeof sourceAssetId === 'string'
          ? (sourceAssetId as CaipAssetType)
          : undefined,
      destAssetId:
        typeof destAssetId === 'string'
          ? (destAssetId as CaipAssetType)
          : undefined,
    });

    const { txid, canBeMalleable } = await this.#accountUseCases.signPsbt(
      accountId,
      psbt,
      origin,
      {
        fill: true,
        broadcast: true,
      },
      undefined,
      transactionType,
    );
    if (!txid) {
      throw new AssertionError('Missing transaction ID');
    }
    if (canBeMalleable === undefined) {
      throw new AssertionError(
        'signPsbt returned txid without canBeMalleable flag',
      );
    }

    return { transactionId: txid.toString(), canBeMalleable };
  }

  async #computeFee(
    accountId: string,
    transaction: string,
    scope: BtcScope,
  ): Promise<TransactionFee[]> {
    const psbt = parsePsbt(transaction);
    const amount = await this.#accountUseCases.computeFee(accountId, psbt);

    return [mapToTransactionFees(amount, scopeToNetwork[scope])];
  }

  async #onAddressInput(
    request: OnAddressInputRequest,
  ): Promise<ValidationResponse> {
    const { value, accountId } = request;

    try {
      // get the scope of the account so we can validate the address against the
      // appropriate network (e.g. mainnet, testnet etc)
      const bitcoinAccount = await this.#accountUseCases.get(accountId);

      return validateAddress(value, bitcoinAccount.network, this.#logger);
    } catch (error) {
      // We do not track this error as it is a user input.

      this.#logger.error(
        `Invalid account. Error: %s`,
        (error as CodifiedError).message,
      );

      return INVALID_RESPONSE;
    }
  }

  async #onAmountInput(
    request: OnAmountInputRequest,
  ): Promise<ValidationResponse> {
    const { value, accountId, toAddress } = request;

    const amountValidation = validateAmount(value);
    if (!amountValidation.valid) {
      return amountValidation;
    }

    try {
      const bitcoinAccount = await this.#accountUseCases.get(accountId);
      const dustValidation = validateDustLimit(value, bitcoinAccount);
      if (!dustValidation.valid) {
        return dustValidation;
      }
      const balanceValidation = validateAccountBalance(value, bitcoinAccount);
      if (!balanceValidation.valid) {
        return balanceValidation;
      }

      if (
        toAddress !== undefined &&
        !validateAddress(toAddress, bitcoinAccount.network).valid
      ) {
        return INVALID_RESPONSE;
      }

      const probe = await this.#probeAmount(bitcoinAccount, value, toAddress);

      // The balance alone is sufficient, so a funding failure is a fee shortfall.
      if (probe === 'insufficient') {
        return {
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalanceToCoverFee }],
        };
      }

      return probe === 'dust' ? INVALID_RESPONSE : NO_ERRORS_RESPONSE;
    } catch (error) {
      // We do not track this error as it is a user input.

      this.#logger.error(
        'An error occurred: %s',
        (error as CodifiedError).message,
      );
      return INVALID_RESPONSE;
    }
  }

  /**
   * Probes whether an exact amount can be funded and classifies the failure.
   *
   * @param account - The account sending the funds.
   * @param amount - The amount to send, in BTC units.
   * @param toAddress - The destination, when it is already known.
   * @returns `fundable`, `insufficient` when the amount and fee exceed the
   * balance, or `dust` when the amount is below the dust limit.
   */
  async #probeAmount(
    account: BitcoinAccount,
    amount: string,
    toAddress?: string,
  ): Promise<'fundable' | 'insufficient' | 'dust'> {
    try {
      await this.#sendFlowUseCases.buildProbePsbt(account, amount, toAddress);
      return 'fundable';
    } catch (error) {
      const { message } = error as CodifiedError;
      if (message.includes('Insufficient funds')) {
        return 'insufficient';
      }
      if (/dust/iu.test(message)) {
        return 'dust';
      }
      throw error;
    }
  }

  /**
   * Returns the maximum amount that would pass `onAmountInput`.
   *
   * Binary searches the largest amount whose probe PSBT can be funded, pricing
   * the fee with the same config as `onAmountInput`. The probe PSBT is never
   * signed.
   *
   * When the fee is the only reason nothing can pass, the whole spendable
   * balance is returned instead of `0`, so the client can still offer it as
   * the max and let `onAmountInput` explain the shortfall. This is the shared
   * contract of the non-EVM `getMaxSendableAmount` handlers, see the Tron
   * `ClientRequestHandler#handleGetMaxSendableAmount`.
   *
   * @param request - The request params.
   * @returns The maximum sendable amount, or `0` when there is no spendable
   * balance or the whole balance is below the dust limit.
   * @throws {ValidationError} When `toAddress` is not a valid destination.
   */
  async #getMaxSendableAmount(
    request: GetMaxSendableAmountRequest,
  ): Promise<GetMaxSendableAmountResponse> {
    const { accountId, toAddress } = request;
    const account = await this.#accountUseCases.get(accountId);

    if (
      toAddress !== undefined &&
      !validateAddress(toAddress, account.network, this.#logger).valid
    ) {
      throw new ValidationError('Invalid Bitcoin address', {
        toAddress,
        network: account.network,
      });
    }

    const spendableSats = account.balance.trusted_spendable.to_sat();
    if (spendableSats <= 0n) {
      return { amount: '0' };
    }

    let low = 0n;
    let high = spendableSats;
    let maxSats = 0n;

    while (low <= high) {
      const mid = (low + high) / 2n;
      const probe = await this.#probeAmount(
        account,
        formatBtcAmount(mid),
        toAddress,
      );

      if (probe === 'fundable') {
        maxSats = mid;
        low = mid + 1n;
      } else if (probe === 'insufficient') {
        high = mid - 1n;
      } else {
        low = mid + 1n;
      }
    }

    if (maxSats <= 0n) {
      /**
       * Nothing can be funded. When the whole spendable balance is still
       * short of the fee, the fee is the only reason, so surface the balance
       * for the max button and let `onAmountInput` explain the shortfall. A
       * balance that is itself below the dust limit has nothing to offer.
       */
      const fullBalance = formatBtcAmount(spendableSats);
      const fullBalanceProbe = await this.#probeAmount(
        account,
        fullBalance,
        toAddress,
      );

      return fullBalanceProbe === 'insufficient'
        ? { amount: fullBalance }
        : { amount: '0' };
    }

    const amount = formatBtcAmount(maxSats);
    if (!validateDustLimit(amount, account).valid) {
      return { amount: '0' };
    }

    return { amount };
  }

  #verifyMessage(
    address: string,
    message: string,
    signature: string,
  ): { valid: boolean } {
    try {
      const valid = Verifier.verifySignature(address, message, signature);
      return { valid };
    } catch (error) {
      throw new ValidationError(
        'Failed to verify signature',
        { address, message, signature },
        error,
      );
    }
  }

  async #confirmSend(request: ConfirmSendRequest): Promise<Json> {
    try {
      const account = await this.#accountUseCases.get(request.fromAccountId);

      const inputValidation =
        validateAmount(request.amount).valid &&
        validateAddress(request.toAddress, account.network, this.#logger)
          .valid &&
        validateDustLimit(request.amount, account).valid;

      if (!inputValidation) {
        return INVALID_RESPONSE;
      }

      const balanceValidation = validateAccountBalance(request.amount, account);

      if (!balanceValidation.valid) {
        return balanceValidation;
      }

      const transaction = await this.#sendFlowUseCases.confirmSendFlow(
        account,
        request.amount,
        request.toAddress,
      );
      return mapPsbtToTransaction(account, transaction);
    } catch (error) {
      const { message } = error as CodifiedError;

      // we have tested for account balance earlier so if we get
      // and insufficient funds message when trying to sign the PBST
      // it will be because of insufficient fees
      if (message.includes('Insufficient funds')) {
        return {
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalanceToCoverFee }],
        };
      }

      const errorMessage = (error as CodifiedError).message;
      this.#logger.error('An error occurred: %s', errorMessage);

      throw error;
    }
  }

  /**
   * Handles the signing of a rewards message, of format 'rewards,{address},{timestamp}' base64 encoded.
   *
   * @param accountId - The ID of the account to sign with
   * @param message - The base64-encoded rewards message
   * @returns The signature
   * @throws {ValidationError} If the account is not found or if the address in the message doesn't match the signing account
   */
  async #signRewardsMessage(
    accountId: string,
    message: string,
  ): Promise<{ signature: string }> {
    const { address: messageAddress } = parseRewardsMessage(message);

    const account = await this.#accountUseCases.get(accountId);
    if (!account) {
      throw new ValidationError('Account not found', { accountId });
    }

    const addressValidation = validateAddress(
      messageAddress,
      account.network,
      this.#logger,
    );
    if (!addressValidation.valid) {
      throw new ValidationError(
        `Invalid Bitcoin address in rewards message for network ${account.network}`,
        { messageAddress, network: account.network },
      );
    }

    const accountAddress = account.publicAddress.toString();
    if (messageAddress !== accountAddress) {
      throw new ValidationError(
        `Address in rewards message (${messageAddress}) does not match signing account address (${accountAddress})`,
        { messageAddress, accountAddress },
      );
    }

    const decodedMessage = atob(message);

    const signature = await this.#accountUseCases.signMessage(
      accountId,
      decodedMessage,
      DEFAULT_METAMASK_ORIGIN,
      { skipConfirmation: true },
    );

    return { signature };
  }

  /**
   * Handles the signing of a proof-of-ownership message, of format 'metamask:proof-of-ownership:{nonce}:{address}'.
   *
   * @param accountId - The ID of the account to sign with
   * @param message - The plaintext proof-of-ownership message
   * @returns The signature
   * @throws {ValidationError} If the account is not found or if the address in the message doesn't match the signing account
   */
  async #signProofOfOwnership(
    accountId: string,
    message: string,
  ): Promise<{ signature: string }> {
    const { address: messageAddress } = parseProofOfOwnershipMessage(message);

    const account = await this.#accountUseCases.get(accountId);
    if (!account) {
      throw new ValidationError('Account not found', { accountId });
    }

    // Canonicalize before validating: BDK's `Address.from_string` rejects
    // mixed-case bech32 per BIP-173, but bech32 addresses are
    // case-insensitive on the wire and the canonical form is lowercase.
    // Validating the raw message address would reject perfectly valid
    // mixed-case input before we ever got a chance to normalize it.
    const canonicalMessageAddress = canonicalizeBitcoinAddress(messageAddress);
    const canonicalAccountAddress = canonicalizeBitcoinAddress(
      account.publicAddress.toString(),
    );

    if (canonicalMessageAddress !== canonicalAccountAddress) {
      throw new ValidationError(
        `Address in proof-of-ownership message (${messageAddress}) does not match signing account address (${canonicalAccountAddress})`,
        {
          messageAddress,
          accountAddress: canonicalAccountAddress,
        },
      );
    }

    const addressValidation = validateAddress(
      canonicalMessageAddress,
      account.network,
      this.#logger,
    );
    if (!addressValidation.valid) {
      throw new ValidationError(
        `Invalid Bitcoin address in proof-of-ownership message for network ${account.network}`,
        { messageAddress, network: account.network },
      );
    }

    const signature = await this.#accountUseCases.signMessage(
      accountId,
      message,
      DEFAULT_METAMASK_ORIGIN,
      { skipConfirmation: true },
    );

    return { signature };
  }

  /**
   * Handles batch signing of proof-of-ownership messages.
   *
   * Valid items are signed together so key derivation can be grouped by parent
   * path. Invalid items return per-item errors instead of failing the whole
   * batch.
   *
   * @param items - Batch request items.
   * @returns One result per item, in input order.
   */
  async #signProofOfOwnershipBatch(
    items: ProofOfOwnershipBatchRequestItem[],
  ): Promise<SignProofOfOwnershipBatchResponse> {
    const uniqueAccountIds = [
      ...new Set(items.map(({ accountId }) => accountId)),
    ];
    const allAccounts = await this.#accountUseCases.getByIds(uniqueAccountIds);
    const accountsById = new Map(
      allAccounts.map((account) => [account.id.toLowerCase(), account]),
    );
    const results: SignProofOfOwnershipBatchResponse['results'] = new Array(
      items.length,
    );
    const signingRequestMetadata: {
      index: number;
      accountId: string;
    }[] = [];
    const signingRequests: SignProofOfOwnershipMessageBatchRequest[] = [];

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

        const canonicalMessageAddress =
          canonicalizeBitcoinAddress(messageAddress);
        const canonicalAccountAddress = canonicalizeBitcoinAddress(
          account.publicAddress.toString(),
        );

        if (canonicalMessageAddress !== canonicalAccountAddress) {
          results[index] = {
            accountId,
            error: `Address in proof-of-ownership message (${messageAddress}) does not match signing account address (${canonicalAccountAddress})`,
          };
          return;
        }

        const addressValidation = validateAddress(
          canonicalMessageAddress,
          account.network,
          this.#logger,
        );
        if (!addressValidation.valid) {
          results[index] = {
            accountId,
            error: `Invalid Bitcoin address in proof-of-ownership message for network ${account.network}`,
          };
          return;
        }

        signingRequestMetadata.push({
          index,
          accountId,
        });
        signingRequests.push({
          account,
          message,
        });
      } catch (error) {
        results[index] = {
          accountId,
          error: normalizeError(error).message,
        };
      }
    });

    if (signingRequests.length === 0) {
      return { results };
    }

    const signedMessages =
      await this.#accountUseCases.signProofOfOwnershipMessages(signingRequests);

    signedMessages.forEach((signedMessage, signingRequestIndex) => {
      const { index, accountId } = signingRequestMetadata[
        signingRequestIndex
      ] as (typeof signingRequestMetadata)[number];

      if (isSignProofOfOwnershipMessageBatchError(signedMessage)) {
        results[index] = { accountId, error: signedMessage.error };
        return;
      }

      results[index] = { accountId, signature: signedMessage.signature };
    });

    return { results };
  }
}
