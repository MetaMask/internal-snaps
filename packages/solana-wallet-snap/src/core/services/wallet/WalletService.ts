import type { SLIP10Node } from '@metamask/key-tree';
import { SolMethod } from '@metamask/keyring-api';
import type { TransactionType } from '@metamask/keyring-api';
import {
  DEFAULT_METAMASK_ORIGIN,
  FailurePhase,
  normalizeError,
  resolveFlowTransactionType,
} from '@metamask/snap-networks-utils';
import type {
  AnalyticsService,
  ExtendedKeyringAccount,
  Logger,
  TransactionSecurityProperties,
} from '@metamask/snap-networks-utils';
import type { Infer } from '@metamask/superstruct';
import { assert, instance, object } from '@metamask/superstruct';
import type {
  Commitment,
  Signature,
  SignatureBytes,
  Transaction,
} from '@solana/kit';
import {
  address as asAddress,
  assertIsFullySignedTransaction,
  assertIsSendableTransaction,
  createKeyPairSignerFromPrivateKeyBytes,
  createSignableMessage,
  getBase58Codec,
  getBase58Decoder,
  getBase64Codec,
  getSignatureFromTransaction,
  getUtf8Codec,
  pipe,
  sendTransactionWithoutConfirmingFactory,
  verifySignature,
} from '@solana/kit';

import type { Caip10Address, Network } from '../../constants/solana';
import type { DecompileTransactionMessageFetchingLookupTablesConfig } from '../../sdk-extensions/codecs';
import { fromTransactionToBase64String } from '../../sdk-extensions/codecs';
import { addressToCaip10 } from '../../utils/addressToCaip10';
import {
  deriveSolanaKeypair,
  deriveSolanaKeypairFromCoinTypeNode,
} from '../../utils/deriveSolanaKeypair';
import { trackError } from '../../utils/errors';
import { tagFailurePhase } from '../../utils/failurePhase';
import { getSolanaCoinTypeNode } from '../../utils/getBip32Entropy';
import { getSolanaExplorerUrl } from '../../utils/getSolanaExplorerUrl';
import logger from '../../utils/logger';
import { resolveTransactionType } from '../../utils/transactionType';
import { Base58Struct, Base64Struct } from '../../validation/structs';
import type { SolanaConnection } from '../connection';
import { PackPartnerSigner } from '../pack-partner/PackPartnerSigner';
import type {
  PackPartnerBuyContext,
  PackPartnerBuybackContext,
  PackPartnerSignedTransaction,
} from '../pack-partner/PackPartnerSigner';
import type { Signer } from '../signer/Signer';
import type { SignatureMonitor } from '../subscriptions';
import { TransactionMapper } from '../transactions';
import type { TransactionsService } from '../transactions';
import {
  SolanaSignAndSendTransactionResponseStruct,
  SolanaSignInResponseStruct,
  SolanaSignMessageResponseStruct,
  SolanaSignTransactionResponseStruct,
} from './structs';
import type {
  SolanaSignAndSendTransactionOptions,
  SolanaSignAndSendTransactionResponse,
  SolanaSignInRequest,
  SolanaSignTransactionOptions,
  SolanaWalletRequest,
} from './structs';
import type {
  SolanaSignInResponse,
  SolanaSignMessageResponse,
  SolanaSignTransactionResponse,
} from './structs';

/**
 * One message-signing request for the internal Solana batch signing path.
 */
export type SolanaSignMessageBatchRequest = {
  /**
   * Account whose key should sign the message.
   */
  account: ExtendedKeyringAccount;
  /**
   * Base64-encoded message to sign.
   */
  message: string;
};

/**
 * Result for one message in the internal Solana batch signing path.
 */
export type SolanaSignMessageBatchResult =
  | SolanaSignMessageResponse
  | { error: string };

export class WalletService {
  readonly #connection: SolanaConnection;

  readonly #packPartnerSigner: PackPartnerSigner;

  readonly #signer: Signer;

  readonly #signatureMonitor: SignatureMonitor;

  readonly #analyticsService: AnalyticsService;

  readonly #transactionsService: TransactionsService;

  readonly #logger: Logger;

  constructor(
    connection: SolanaConnection,
    signer: Signer,
    signatureMonitor: SignatureMonitor,
    analyticsService: AnalyticsService,
    transactionsService: TransactionsService,
    _logger = logger,
  ) {
    this.#connection = connection;
    this.#packPartnerSigner = new PackPartnerSigner(connection);
    this.#signer = signer;
    this.#signatureMonitor = signatureMonitor;
    this.#analyticsService = analyticsService;
    this.#transactionsService = transactionsService;
    this.#logger = _logger.withPrefix('[👛 WalletService]');
  }

  /**
   * Sign a Pack Partner purchase after atomic validation. Never broadcasts.
   *
   * @param account - The selected Solana keyring account.
   * @param transaction - The presigned base64 wire transaction.
   * @param context - Confirmed purchase amount in USDC base units.
   * @param scope - Requested Solana cluster.
   * @returns The signed wire transaction and first signature.
   */
  async signPackPartnerBuy(
    account: ExtendedKeyringAccount,
    transaction: string,
    context: PackPartnerBuyContext,
    scope: Network,
  ): Promise<PackPartnerSignedTransaction> {
    return this.#packPartnerSigner.signBuy(
      account,
      transaction,
      context,
      scope,
    );
  }

  /**
   * Sign a Pack Partner buyback after atomic validation. Never broadcasts.
   *
   * @param account - The selected Solana keyring account.
   * @param transaction - The presigned base64 wire transaction.
   * @param context - Confirmed asset, NFT standard and refund in USDC base units.
   * @param scope - Requested Solana cluster.
   * @returns The signed wire transaction and first signature.
   */
  async signPackPartnerBuyback(
    account: ExtendedKeyringAccount,
    transaction: string,
    context: PackPartnerBuybackContext,
    scope: Network,
  ): Promise<PackPartnerSignedTransaction> {
    return this.#packPartnerSigner.signBuyback(
      account,
      transaction,
      context,
      scope,
    );
  }

  /**
   * Resolves the address of an account from a signing request.
   *
   * This is required by the routing system of MetaMask to dispatch
   * incoming non-EVM dapp signing requests.
   *
   * @param keyringAccounts - The accounts available in the keyring.
   * @param scope - Request's scope (CAIP-2).
   * @param request - Signing request object.
   * @returns A Promise that resolves to the account address that must
   * be used to process this signing request, or null if none candidates
   * could be found.
   * @throws If the request is invalid.
   */
  async resolveAccountAddress(
    keyringAccounts: ExtendedKeyringAccount[],
    scope: Network,
    request: SolanaWalletRequest,
  ): Promise<Caip10Address> {
    this.#logger.log('Resolving account address', {
      keyringAccounts,
      scope,
      request,
    });

    const { method, params } = request;

    const accountsWithThisScope = keyringAccounts.filter((account) =>
      account.scopes.includes(scope),
    );

    if (accountsWithThisScope.length === 0) {
      throw new Error('No accounts with this scope');
    }

    let addressToValidate: string;

    switch (method) {
      case SolMethod.SignIn: {
        const { address } = params;
        if (!address) {
          throw new Error('No address');
        }
        addressToValidate = address;
        break;
      }
      case SolMethod.SignAndSendTransaction:
      case SolMethod.SignMessage:
      case SolMethod.SignTransaction: {
        const { account } = params;
        addressToValidate = account.address;
        break;
      }
      default: {
        // This code is unreachable because the "validateRequest" function
        // already protects against invalid methods.
        this.#logger.warn({ method }, 'Unsupported method');
        throw new Error('Unsupported method');
      }
    }

    const foundAccount = accountsWithThisScope.find(
      (a) => a.address === addressToValidate,
    );

    if (!foundAccount) {
      throw new Error('Account not found');
    }

    return addressToCaip10(scope, addressToValidate);
  }

  /**
   * Signs a transaction.
   *
   * For a detailed visual representation of the transaction signing flow, see the
   * [transaction signing flow diagram](./img/transaction-signing-flow.png).
   *
   * @param account - The account to sign the transaction.
   * @param transaction - The transaction to sign.
   * @param scope - The scope of the transaction.
   * @param origin - The origin of the transaction.
   * @param options - The options for the transaction.
   * @returns A Promise that resolves to the signed transaction.
   */
  async signTransaction(
    account: ExtendedKeyringAccount,
    transaction: string,
    scope: Network,
    origin: string,
    options?: SolanaSignTransactionOptions,
  ): Promise<SolanaSignTransactionResponse> {
    this.#logger.log('Signing transaction', {
      account,
      transaction,
      scope,
      options,
    });

    const config: DecompileTransactionMessageFetchingLookupTablesConfig =
      options?.minContextSlot
        ? {
            minContextSlot: BigInt(options.minContextSlot),
          }
        : undefined;

    const transactionSource =
      origin === DEFAULT_METAMASK_ORIGIN ? 'metamask' : 'dapp';

    const partiallySignedTransaction = await this.#partiallySignBase64String(
      transaction,
      account,
      scope,
      config,
      transactionSource,
    );

    const signedTransactionBase64 = fromTransactionToBase64String(
      partiallySignedTransaction,
    );

    const result = {
      signedTransaction: signedTransactionBase64,
    };

    assert(result, SolanaSignTransactionResponseStruct);

    // If the transaction is fully signed, we can monitor it.
    try {
      assertIsFullySignedTransaction(partiallySignedTransaction);
      const signature = getSignatureFromTransaction(partiallySignedTransaction);
      await this.#signatureMonitor.monitor(
        signature,
        account.id,
        'confirmed',
        scope,
        origin,
      );
    } catch (error) {
      this.#logger.warn(
        'Transaction is not fully signed, skipping monitoring',
        {
          error,
        },
      );
    }

    return result;
  }

  /**
   * Signs and sends a transaction.
   *
   * @param account - The account to sign and send the transaction.
   * @param transactionMessageBase64Encoded - The transaction message base64 encoded.
   * @param scope - The scope of the transaction.
   * @param origin - The origin of the transaction.
   * @param options - The options for the transaction.
   * @param options.minContextSlot - The minimum context slot.
   * @param options.preflightCommitment - The preflight commitment.
   * @param options.maxRetries - The maximum number of retries.
   * @param options.commitment - The commitment.
   * @param transactionType - A classification already known by the caller. When omitted, it is derived from the origin.
   * @param securityProperties - The security verdict the user saw when confirming the transaction, if any. It is reported on Transaction Submitted and carried to Transaction Finalized.
   * @returns A Promise that resolves to the signed transaction.
   */
  async signAndSendTransaction(
    account: ExtendedKeyringAccount,
    transactionMessageBase64Encoded: string,
    scope: Network,
    origin: string,
    options?: SolanaSignAndSendTransactionOptions,
    transactionType?: TransactionType,
    securityProperties?: TransactionSecurityProperties,
  ): Promise<SolanaSignAndSendTransactionResponse> {
    this.#logger.log('Signing and sending transaction', account);

    const signConfig: DecompileTransactionMessageFetchingLookupTablesConfig =
      options?.minContextSlot
        ? {
            minContextSlot: BigInt(options.minContextSlot),
          }
        : undefined;

    const transactionSource =
      origin === DEFAULT_METAMASK_ORIGIN ? 'metamask' : 'dapp';

    const partiallySignedTransaction = await this.#partiallySignBase64String(
      transactionMessageBase64Encoded,
      account,
      scope,
      signConfig,
      transactionSource,
    );

    const rpc = this.#connection.getRpc(scope);

    const sendTransactionWithoutConfirming =
      sendTransactionWithoutConfirmingFactory({
        rpc,
      });

    const sendConfig = {
      ...(options?.preflightCommitment
        ? { preflightCommitment: options.preflightCommitment }
        : {}),
      ...(options?.minContextSlot
        ? { minContextSlot: BigInt(options.minContextSlot) }
        : {}),
      ...(options?.maxRetries
        ? { maxRetries: BigInt(options.maxRetries) }
        : {}),
      skipPreflight: options?.skipPreflight ?? true,
      // Set to 'confirmed' as required to be defined, but ignored by sendTransactionWithoutConfirming.
      // This is because RPC Subscriptions rely on websockets, which are unavailable in the Snap environment.
      // We compensate for this with `waitForTransactionCommitment`.
      commitment: 'confirmed' as Commitment,
    };

    // A transaction is only broadcast if its fee payer has signed and it is
    // sendable, so the signature extraction, the sendability check and the RPC
    // call all belong to the broadcast stage.
    let signature: Signature;
    try {
      signature = getSignatureFromTransaction(partiallySignedTransaction);

      assertIsSendableTransaction(partiallySignedTransaction);

      const explorerUrl = getSolanaExplorerUrl(scope, 'tx', signature);
      this.#logger.info(`Sending transaction: ${explorerUrl}`);

      await sendTransactionWithoutConfirming(
        partiallySignedTransaction,
        sendConfig,
      );
    } catch (error) {
      throw tagFailurePhase(error, FailurePhase.Broadcast);
    }

    /**
     * Only MetaMask-originated transactions can belong to the unified
     * swap/bridge flow. DApp-provided asset ids must not influence analytics
     * classification.
     */
    const flowTransactionType =
      origin === DEFAULT_METAMASK_ORIGIN
        ? resolveFlowTransactionType({
            sourceAssetId: options?.sourceAssetId,
            destAssetId: options?.destAssetId,
          })
        : undefined;
    const explicitTransactionType = transactionType ?? flowTransactionType;

    const resolvedTransactionType = resolveTransactionType({
      origin,
      transactionType: explicitTransactionType,
    });

    await this.#analyticsService.trackTransactionSubmitted({
      origin,
      accountType: account.type,
      chainIdCaip: scope,
      transactionType: resolvedTransactionType,
      ...securityProperties,
    });

    // Immediately save and emit a pending transaction, so the client can show
    // the transaction (and a "submitted" toast) before it is confirmed. The
    // signature monitor replaces it with the fully mapped transaction once the
    // signature reaches the desired commitment.
    try {
      await this.#transactionsService.save(
        TransactionMapper.createPendingTransaction({
          signature,
          account,
          scope,
          transactionType: resolvedTransactionType,
        }),
      );
    } catch (error) {
      // The transaction is already broadcast, so we don't fail the request.
      // The signature monitor will still save the confirmed transaction.
      await trackError(error);
      this.#logger.error('Failed to save pending transaction', error);
    }

    await this.#signatureMonitor.monitor(
      signature,
      account.id,
      options?.commitment ?? 'confirmed',
      scope,
      origin,
      // Only the explicit caller classification or the swap/bridge flow
      // classification may override the on-chain type on `Transaction
      // Finalized`; origin-derived defaults must not.
      explicitTransactionType,
      securityProperties,
    );

    const result = {
      signature,
    };
    assert(result, SolanaSignAndSendTransactionResponseStruct);
    return result;
  }

  /**
   * Partially signs a base64-encoded transaction with the account's key.
   *
   * Signing failures are tagged with the snap RPC phase, so clients can tell
   * signing apart from broadcast failures in `signAndSendTransaction`.
   *
   * @param base64String - The base64 encoded transaction or transaction message to sign.
   * @param account - The account to sign with.
   * @param scope - The scope of the transaction.
   * @param config - The configuration for the request.
   * @param transactionSource - The source of the transaction.
   * @returns The partially signed transaction.
   */
  async #partiallySignBase64String(
    base64String: string,
    account: ExtendedKeyringAccount,
    scope: Network,
    config?: DecompileTransactionMessageFetchingLookupTablesConfig,
    transactionSource?: 'dapp' | 'metamask',
  ): Promise<Transaction> {
    try {
      return await this.#signer.partiallySignBase64String(
        base64String,
        account,
        scope,
        config,
        transactionSource,
      );
    } catch (error) {
      throw tagFailurePhase(error, FailurePhase.SnapRpc);
    }
  }

  /**
   * Signs the provided base64 encoded message using the provided account's
   * private key.
   *
   * It DOES NOT decode the message to UTF-8 before signing, meaning that the
   * signature must be verified using the base64 encoded message as well.
   *
   * You can then verify the signature with {@link WalletService.verifySignature}.
   *
   * @param account - The account to sign the message.
   * @param message - The message to sign.
   * @returns A Promise that resolves to the signed message.
   */
  async signMessage(
    account: ExtendedKeyringAccount,
    message: string,
  ): Promise<SolanaSignMessageResponse> {
    this.#logger.log('Signing message', account, message);

    const { entropySource, derivationPath } = account;
    const { privateKeyBytes } = await deriveSolanaKeypair({
      entropySource,
      derivationPath,
    });

    return this.#signMessageWithPrivateKey(account, message, privateKeyBytes);
  }

  /**
   * Signs multiple base64-encoded messages using Solana accounts.
   *
   * Requests are grouped by entropy source so the coin-type node is fetched
   * once per source and account keys are derived locally. Results are returned
   * in input order, with per-item errors for invalid derivation paths or
   * signing failures.
   *
   * @param requests - Message signing requests.
   * @returns One signing result per request, in input order.
   */
  async signMessages(
    requests: SolanaSignMessageBatchRequest[],
  ): Promise<SolanaSignMessageBatchResult[]> {
    this.#logger.info(`Signing message batch for ${requests.length} requests`);

    const results: SolanaSignMessageBatchResult[] = new Array(requests.length);
    const requestsByEntropySource = new Map<
      string,
      { index: number; request: SolanaSignMessageBatchRequest }[]
    >();

    requests.forEach((request, index) => {
      const sourceRequests =
        requestsByEntropySource.get(request.account.entropySource) ?? [];
      sourceRequests.push({ index, request });
      requestsByEntropySource.set(
        request.account.entropySource,
        sourceRequests,
      );
    });

    await Promise.all(
      [...requestsByEntropySource.entries()].map(
        async ([entropySource, sourceRequests]) => {
          try {
            const coinTypeNode = await getSolanaCoinTypeNode(entropySource);

            for (const { index, request } of sourceRequests) {
              try {
                const privateKeyBytes = await this.#deriveSigningPrivateKey({
                  coinTypeNode,
                  account: request.account,
                });

                results[index] = await this.#signMessageWithPrivateKey(
                  request.account,
                  request.message,
                  privateKeyBytes,
                );
              } catch (error) {
                results[index] = { error: normalizeError(error).message };
              }
            }
          } catch (error) {
            for (const { index } of sourceRequests) {
              results[index] = { error: normalizeError(error).message };
            }
          }
        },
      ),
    );

    return results;
  }

  /**
   * Signs a base64-encoded message with an already-derived private key.
   *
   * This keeps the single-message and batch-message code paths using the same
   * message encoding and signature response validation.
   *
   * @param account - Account whose address should own the signature.
   * @param message - Base64-encoded message to sign.
   * @param privateKeyBytes - Private key bytes for the account.
   * @returns The wallet-standard signed message response.
   */
  async #signMessageWithPrivateKey(
    account: ExtendedKeyringAccount,
    message: string,
    privateKeyBytes: Uint8Array,
  ): Promise<SolanaSignMessageResponse> {
    const addressAsAddress = asAddress(account.address);
    const messageUtf8 = pipe(
      message,
      getBase64Codec().encode,
      getUtf8Codec().decode,
    );
    const signableMessage = createSignableMessage(messageUtf8);

    const signer =
      await createKeyPairSignerFromPrivateKeyBytes(privateKeyBytes);

    const [messageSignatureBytesMap] = await signer.signMessages([
      signableMessage,
    ]);

    // Equivalent to - but more compact than - an undefined check + throw error
    assert(messageSignatureBytesMap, object());

    const messageSignatureBytes = messageSignatureBytesMap[addressAsAddress];

    // Equivalent to - but more compact than - an undefined check + throw error
    assert(messageSignatureBytes, instance(Uint8Array));

    const signature = getBase58Decoder().decode(messageSignatureBytes);

    const result = {
      signature,
      signedMessage: message,
      signatureType: 'ed25519',
    };

    assert(result, SolanaSignMessageResponseStruct);

    return result;
  }

  /**
   * Derives private key bytes for signing.
   *
   * Derivation errors are deliberately collapsed to a generic message so error
   * responses cannot include library context around private key material.
   *
   * @param params - The derivation parameters.
   * @param params.coinTypeNode - The Solana coin-type node for the account's entropy source.
   * @param params.account - The account to derive private key bytes for.
   * @returns Private key bytes for the account.
   */
  async #deriveSigningPrivateKey({
    coinTypeNode,
    account,
  }: {
    coinTypeNode: SLIP10Node;
    account: ExtendedKeyringAccount;
  }): Promise<Uint8Array> {
    try {
      const { privateKeyBytes } = await deriveSolanaKeypairFromCoinTypeNode({
        coinTypeNode,
        accountIndex: account.index,
      });

      return privateKeyBytes;
    } catch {
      throw new Error('Unable to derive private key');
    }
  }

  /**
   * Signs in to the Solana blockchain. Receives a sign in intent object
   * that contains data like domain, or uri, then converts it into a message
   * using `JSON.stringify()`, then signs the message.
   *
   * @param account - The account to sign the message.
   * @param params - A sign in intent object that contains data like domain, or uri.
   * @returns A Promise that resolves to the signed message.
   * @throws If the request is invalid.
   */
  async signIn(
    account: ExtendedKeyringAccount,
    params: SolanaSignInRequest['params'],
  ): Promise<SolanaSignInResponse> {
    this.#logger.log('Signing in', account, params);

    const { address } = account;
    const messageUtf8 = this.#formatSignInMessage(params);
    const messageBytes = getUtf8Codec().encode(messageUtf8);
    const messageBase64 = getBase64Codec().decode(messageBytes);

    const signMessageResponse = await this.signMessage(account, messageBase64);

    const result = {
      account: {
        address,
      },
      ...signMessageResponse,
    };

    assert(result, SolanaSignInResponseStruct);

    return result;
  }

  /**
   * Verifies that the passed signature was rightfully created by signing the
   * passed message with the passed account's private key.
   *
   * @param account - The account that is being verified.
   * @param signatureBase58 - The signature to verify.
   * @param messageBase64 - The original message.
   * @returns A Promise that resolves to a boolean indicating whether the
   * signature is valid.
   */
  async verifySignature(
    account: ExtendedKeyringAccount,
    signatureBase58: Infer<typeof Base58Struct>,
    messageBase64: Infer<typeof Base64Struct>,
  ): Promise<boolean> {
    this.#logger.log('Verifying signature', {
      account,
      signatureBase58,
      messageBase64,
    });

    assert(signatureBase58, Base58Struct);
    assert(messageBase64, Base64Struct);

    const signatureBytes = getBase58Codec().encode(
      signatureBase58,
    ) as SignatureBytes;
    const messageBytes = getBase64Codec().encode(messageBase64);

    const { privateKeyBytes } = await deriveSolanaKeypair({
      entropySource: account.entropySource,
      derivationPath: account.derivationPath,
    });

    const signer =
      await createKeyPairSignerFromPrivateKeyBytes(privateKeyBytes);

    const verified = await verifySignature(
      signer.keyPair.publicKey,
      signatureBytes,
      messageBytes,
    );

    return verified;
  }

  /**
   * Formats a Solana Sign-In message into a string.
   *
   * @param signInParams - The sign-in message parameters.
   * @returns The formatted message as a string.
   */
  #formatSignInMessage(signInParams: SolanaSignInRequest['params']): string {
    // ${domain} wants you to sign in with your Solana account:
    // ${address}
    //
    // ${statement}
    //
    // URI: ${uri}
    // Version: ${version}
    // Chain ID: ${chain}
    // Nonce: ${nonce}
    // Issued At: ${issued-at}
    // Expiration Time: ${expiration-time}
    // Not Before: ${not-before}
    // Request ID: ${request-id}
    // Resources:
    // - ${resources[0]}
    // - ${resources[1]}
    // ...
    // - ${resources[n]}

    const {
      domain,
      address,
      statement,
      uri,
      version,
      chainId,
      nonce,
      issuedAt,
      expirationTime,
      notBefore,
      requestId,
      resources,
    } = signInParams;

    // The inputs are already sanitized by the struct validation
    // So there is no need to sanitize again here
    let message = `${domain ?? ''} wants you to sign in with your Solana account:\n`;
    message += `${address ?? ''}`;

    if (statement) {
      message += `\n\n${statement}`;
    }

    const fields: string[] = [];
    if (uri) {
      fields.push(`URI: ${uri}`);
    }
    if (version) {
      fields.push(`Version: ${version}`);
    }
    if (chainId) {
      fields.push(`Chain ID: ${chainId}`);
    }
    if (nonce) {
      fields.push(`Nonce: ${nonce}`);
    }
    if (issuedAt) {
      fields.push(`Issued At: ${issuedAt}`);
    }
    if (expirationTime) {
      fields.push(`Expiration Time: ${expirationTime}`);
    }
    if (notBefore) {
      fields.push(`Not Before: ${notBefore}`);
    }
    if (requestId) {
      fields.push(`Request ID: ${requestId}`);
    }
    if (resources && resources.length > 0) {
      fields.push(`Resources:`);
      for (const resource of resources) {
        fields.push(`- ${resource}`);
      }
    }
    if (fields.length) {
      message += `\n\n${fields.join('\n')}`;
    }

    return message;
  }
}
