import { sha256 } from '@metamask/cryptography/sha';
import { TransactionStatus } from '@metamask/keyring-api';
import {
  DEFAULT_METAMASK_ORIGIN,
  normalizeError,
} from '@metamask/snap-networks-utils';
import type { AnalyticsService, Logger } from '@metamask/snap-networks-utils';
import type { Json, JsonRpcRequest } from '@metamask/snaps-sdk';
import {
  InvalidParamsError,
  MethodNotFoundError,
  UserRejectedRequestError,
} from '@metamask/snaps-sdk';
import { assert } from '@metamask/superstruct';
import { bytesToHex, hexToBytes } from '@metamask/utils';
import { BigNumber } from 'bignumber.js';
import type { TronWeb, Types as TronwebTypes } from 'tronweb';

import type { SnapClient } from '../../clients/snap/SnapClient';
import type { TronWebFactory } from '../../clients/tronweb/TronWebFactory';
import {
  FALLBACK_FEE,
  FEE_LIMIT,
  INACTIVE_ACCOUNT_ADDRESS,
  Network,
  Networks,
  TRACK_TX_INTERVAL,
  ZERO,
} from '../../constants';
import type { TronKeyringAccount } from '../../entities/tronKeyringAccount';
import { isDerivedTronKeypair } from '../../services/accounts/AccountsService';
import type { AccountsService } from '../../services/accounts/AccountsService';
import type { AssetsService } from '../../services/assets/AssetsService';
import type { StakedCaipAssetType } from '../../services/assets/types';
import type { ConfirmationHandler } from '../../services/confirmation/ConfirmationHandler';
import type { FeeCalculatorService } from '../../services/send/FeeCalculatorService';
import type { SendService } from '../../services/send/SendService';
import type { StakingService } from '../../services/staking/StakingService';
import type { TransactionExpirationRefresherService } from '../../services/transaction-expiration-refresher/TransactionExpirationRefresherService';
import { TransactionMapper } from '../../services/transactions/TransactionsMapper';
import type { TransactionsService } from '../../services/transactions/TransactionsService';
import { assertOrThrow } from '../../utils/assertOrThrow';
import {
  isSuccessfulBroadcast,
  throwOnTransientBroadcastFailure,
} from '../../utils/broadcast';
import { parseTronCaipAssetType } from '../../utils/caip';
import { sunToTrx, trxToSun } from '../../utils/conversion';
import { resolveTransactionType } from '../../utils/transactionType';
import {
  assertTransactionSignerConsistency,
  assertTransactionStructure,
} from '../../validation/transaction';
import { BackgroundEventMethod } from '../cronjob/cronjob';
import { ClientRequestMethod, SendErrorCodes } from './types';
import {
  ClaimTrxStakingRewardsRequestStruct,
  ClaimUnstakedTrxRequestStruct,
  ComputeFeeRequestStruct,
  ComputeFeeResponseStruct,
  ComputeStakeFeeRequestStruct,
  GetMaxSendableAmountRequestStruct,
  OnAddressInputRequestStruct,
  OnAmountInputRequestStruct,
  OnConfirmSendRequestStruct,
  OnConfirmStakeRequestStruct,
  OnConfirmUnstakeRequestStruct,
  OnStakeAmountInputRequestStruct,
  OnUnstakeAmountInputRequestStruct,
  parseProofOfOwnershipMessage,
  parseRewardsMessage,
  SignAndSendTransactionRequestStruct,
  SignProofOfOwnershipBatchRequestStruct,
  SignProofOfOwnershipRequestStruct,
  SignRewardsMessageRequestStruct,
} from './validation';
import type { SignProofOfOwnershipBatchResponse } from './validation';

type TransactionRawData = TronwebTypes.Transaction['raw_data'] & {
  // eslint-disable-next-line @typescript-eslint/naming-convention
  fee_limit?: number;
};

/**
 * Validated proof-of-ownership signing request with its original input index.
 */
type SigningRequest = {
  index: number;
  accountId: string;
  account: TronKeyringAccount;
  message: string;
};

type BatchSigningResult = SignProofOfOwnershipBatchResponse['results'][number];

type SigningRequestValidation =
  | {
      status: 'valid';
      signingRequest: SigningRequest;
    }
  | {
      status: 'invalid';
      result: BatchSigningResult;
    };

function getUniqueAccountIds(items: { accountId: string }[]): string[] {
  const seen = new Set<string>();
  const uniqueIds: string[] = [];
  items.forEach(({ accountId }) => {
    const normalizedId = accountId.toLowerCase();
    if (!seen.has(normalizedId)) {
      seen.add(normalizedId);
      uniqueIds.push(accountId);
    }
  });
  return uniqueIds;
}

function getAccountsByNormalizedId(
  accounts: TronKeyringAccount[],
): Map<string, TronKeyringAccount> {
  const accountsByNormalizedId = new Map<string, TronKeyringAccount>();

  accounts.forEach((account) => {
    accountsByNormalizedId.set(account.id.toLowerCase(), account);
  });

  return accountsByNormalizedId;
}

function validateSigningRequest(
  {
    accountId,
    message,
  }: {
    accountId: string;
    message: string;
  },
  index: number,
  accountsById: Map<string, TronKeyringAccount>,
): SigningRequestValidation {
  const account = accountsById.get(accountId.toLowerCase());
  if (account === undefined) {
    return {
      status: 'invalid',
      result: {
        accountId,
        error: `Account not found: ${accountId}`,
      },
    };
  }

  try {
    const { address: messageAddress } = parseProofOfOwnershipMessage(message);

    if (messageAddress !== account.address) {
      return {
        status: 'invalid',
        result: {
          accountId,
          error: `Address in proof-of-ownership message (${messageAddress}) does not match signing account address (${account.address})`,
        },
      };
    }

    return {
      status: 'valid',
      signingRequest: {
        index,
        accountId,
        account,
        message,
      },
    };
  } catch (parseError) {
    return {
      status: 'invalid',
      result: {
        accountId,
        error: normalizeError(parseError).message,
      },
    };
  }
}

export class ClientRequestHandler {
  readonly #logger: Logger;

  readonly #accountsService: AccountsService;

  readonly #assetsService: AssetsService;

  readonly #sendService: SendService;

  readonly #tronWebFactory: TronWebFactory;

  readonly #feeCalculatorService: FeeCalculatorService;

  readonly #snapClient: SnapClient;

  readonly #analyticsService: AnalyticsService;

  readonly #stakingService: StakingService;

  readonly #confirmationHandler: ConfirmationHandler;

  readonly #transactionsService: TransactionsService;

  readonly #transactionExpirationRefresherService: TransactionExpirationRefresherService;

  constructor({
    logger,
    accountsService,
    assetsService,
    sendService,
    feeCalculatorService,
    tronWebFactory,
    snapClient,
    stakingService,
    confirmationHandler,
    transactionsService,
    transactionExpirationRefresherService,
    analyticsService,
  }: {
    logger: Logger;
    accountsService: AccountsService;
    assetsService: AssetsService;
    sendService: SendService;
    feeCalculatorService: FeeCalculatorService;
    tronWebFactory: TronWebFactory;
    snapClient: SnapClient;
    stakingService: StakingService;
    confirmationHandler: ConfirmationHandler;
    transactionsService: TransactionsService;
    transactionExpirationRefresherService: TransactionExpirationRefresherService;
    analyticsService: AnalyticsService;
  }) {
    this.#logger = logger.withPrefix('[👋 ClientRequestHandler]');
    this.#accountsService = accountsService;
    this.#assetsService = assetsService;
    this.#sendService = sendService;
    this.#feeCalculatorService = feeCalculatorService;
    this.#tronWebFactory = tronWebFactory;
    this.#snapClient = snapClient;
    this.#analyticsService = analyticsService;
    this.#stakingService = stakingService;
    this.#confirmationHandler = confirmationHandler;
    this.#transactionsService = transactionsService;
    this.#transactionExpirationRefresherService =
      transactionExpirationRefresherService;
  }

  /**
   * Handles JSON-RPC requests originating exclusively from the client - as defined in [SIP-31](https://github.com/MetaMask/SIPs/blob/main/SIPS/sip-31.md) -
   * by routing them to the appropriate use case, based on the method. Some methods need to be implemented
   * as part of the [Unified Non-EVM Send](https://www.notion.so/metamask-consensys/Unified-Non-EVM-Send-248f86d67d6880278445f9ad75478471) specification.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request.
   * @throws {MethodNotFoundError} If the method is not found.
   * @throws {InvalidParamsError} If the params are invalid.
   */
  async handle(request: JsonRpcRequest): Promise<Json> {
    this.#logger.log('Handling client request', request);

    const { method } = request;

    switch (method as ClientRequestMethod) {
      /**
       * Wallet Standard
       */
      case ClientRequestMethod.SignAndSendTransaction:
        return this.#handleSignAndSendTransaction(request);
      /**
       * Unified non-EVM Send
       */
      case ClientRequestMethod.OnAddressInput:
        return this.#handleOnAddressInput(request);
      case ClientRequestMethod.OnAmountInput:
        return this.#handleOnAmountInput(request);
      case ClientRequestMethod.ConfirmSend:
        return this.#handleConfirmSend(request);
      case ClientRequestMethod.ComputeFee:
        return this.#handleComputeFee(request);
      case ClientRequestMethod.GetMaxSendableAmount:
        return this.#handleGetMaxSendableAmount(request);
      case ClientRequestMethod.ComputeStakeFee:
        return this.#handleComputeStakeFee(request);
      /**
       * Staking
       */
      case ClientRequestMethod.OnStakeAmountInput:
        return this.#handleOnStakeAmountInput(request);
      case ClientRequestMethod.ConfirmStake:
        return this.#handleConfirmStake(request);
      case ClientRequestMethod.OnUnstakeAmountInput:
        return this.#handleOnUnstakeAmountInput(request);
      case ClientRequestMethod.ConfirmUnstake:
        return this.#handleConfirmUnstake(request);
      case ClientRequestMethod.ClaimUnstakedTrx:
        return this.#handleClaimUnstakedTrx(request);
      case ClientRequestMethod.ClaimTrxStakingRewards:
        return this.#handleClaimTrxStakingRewards(request);
      /**
       * Sign Rewards Message
       */
      case ClientRequestMethod.SignRewardsMessage:
        return this.#handleSignRewardsMessage(request);
      /**
       * Sign Proof of Ownership
       */
      case ClientRequestMethod.SignProofOfOwnership:
        return this.#handleSignProofOfOwnership(request);
      case ClientRequestMethod.SignProofOfOwnershipBatch:
        return this.#handleSignProofOfOwnershipBatch(request);
      default:
        throw new MethodNotFoundError() as Error;
    }
  }

  /**
   * Handles the signing and sending of a transaction.
   *
   * CRITICAL SECURITY REQUIREMENT:
   * This method does NOT request user confirmation. The caller is responsible
   * for obtaining explicit user consent before invoking this method.
   *
   * The caller MUST:
   * - Display transaction details (recipient, amount, fees) to the user
   * - Obtain explicit user approval before calling this method
   * - Validate transaction authenticity and integrity
   *
   * Failure to implement caller-side consent will result in transactions being
   * signed and broadcast without user knowledge, creating a critical security
   * vulnerability.
   *
   * @param request - The JSON-RPC request containing transaction details.
   * @returns The transaction result with hash and status.
   */
  async #handleSignAndSendTransaction(request: JsonRpcRequest): Promise<Json> {
    assertOrThrow(
      request,
      SignAndSendTransactionRequestStruct,
      new InvalidParamsError(),
    );

    /**
     * Transaction here is in base64 format.
     */
    const {
      transaction: transactionBase64,
      accountId,
      scope,
      options: { type, sourceAssetId, destAssetId },
    } = request.params;

    const account = await this.#accountsService.findByIdOrThrow(accountId);

    const { privateKeyHex, address: signerAddress } =
      await this.#accountsService.deriveTronKeypair({
        entropySource: account.entropySource,
        derivationPath: account.derivationPath,
      });
    const tronWeb = this.#tronWebFactory.createClient(scope, privateKeyHex);

    /**
     * We need to rebuild the transaction due to some extra fields
     */
    // eslint-disable-next-line no-restricted-globals
    let rawDataHex = Buffer.from(transactionBase64, 'base64').toString('hex');
    const rawData = tronWeb.utils.deserializeTx.deserializeTransaction(
      type,
      rawDataHex,
    ) as TransactionRawData;
    rawDataHex = this.#setRawDataFeeLimit(tronWeb, rawData);

    assertTransactionStructure(rawData);
    assertTransactionSignerConsistency(rawData, signerAddress);

    const txID = bytesToHex(await sha256(hexToBytes(rawDataHex))).slice(2);
    const transaction = {
      /**
       * Deserialized transaction always hexadecimal addresses
       */
      visible: false,
      txID,

      raw_data: rawData,

      raw_data_hex: rawDataHex,
    };

    const freshTransaction =
      await this.#transactionExpirationRefresherService.ensureFreshMetadata({
        scope,
        transaction,
      });

    const signedTx = await tronWeb.trx.sign(freshTransaction);
    const result = await this.#tronWebFactory.executeBroadcast(
      scope,
      async () =>
        throwOnTransientBroadcastFailure(
          await tronWeb.trx.sendRawTransaction(signedTx),
        ),
    );

    if (!isSuccessfulBroadcast(result)) {
      throw new Error(`Failed to send transaction: ${result.message}`);
    }
    const txId = result.txid ?? freshTransaction.txID;

    // Immediately create and save a minimal pending transaction
    // This shows the transaction to the user right away
    const pendingTransaction = TransactionMapper.createPendingTransaction({
      txId,
      account,
      scope,
    });

    await this.#transactionsService.save(pendingTransaction);

    /**
     * Client requests come from MetaMask's own unified send flow, matching the
     * unified send path and the background transaction tracker. The origin is
     * lowercased so it is recognized as MetaMask by the security alerts scan
     * and stays consistent with the other non-EVM snaps.
     *
     * The swap/bridge flow also passes the source and destination asset ids,
     * which let the transaction be classified as a same-chain swap or a
     * cross-chain bridge. Without them (unified send, dApp calls) the
     * classification falls back to the contract type.
     */
    const transactionType = resolveTransactionType({
      rawData,
      sourceAssetId,
      destAssetId,
    });

    await this.#analyticsService.trackTransactionSubmitted({
      origin: DEFAULT_METAMASK_ORIGIN,
      accountType: account.type,
      chainIdCaip: scope,
      transactionType,
    });

    await this.#snapClient.scheduleBackgroundEvent({
      method: BackgroundEventMethod.TrackTransaction,
      params: {
        txId,
        scope,
        accountIds: [accountId],
        attempt: 0,
        transactionType,
      },
      duration: TRACK_TX_INTERVAL,
    });

    return {
      transactionId: txId,
    };
  }

  /**
   * Handles the input of an address.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request.
   */
  async #handleOnAddressInput(request: JsonRpcRequest): Promise<Json> {
    try {
      assert(request, OnAddressInputRequestStruct);
      return {
        valid: true,
        errors: [],
      };
    } catch (error) {
      await this.#snapClient.trackError(error as Error);
      return {
        valid: false,
        errors: [{ code: SendErrorCodes.Invalid }],
      };
    }
  }

  /**
   * Handles amount input validation and balance checking.
   * - Asset must exist in the account
   * - Asset amount must not be greater than the account balance
   * - If native TRX + full amount, we need bandwidth
   * -
   *
   * @param request - The JSON-RPC request containing amount and asset details.
   * @returns Validation result with balance and sufficiency status.
   */
  async #handleOnAmountInput(request: JsonRpcRequest): Promise<Json> {
    try {
      assert(request, OnAmountInputRequestStruct);

      const { accountId, assetId, value, toAddress } = request.params;

      const account = await this.#accountsService.findById(accountId);

      /**
       * Check if the account we want to send from exists...
       */
      if (!account) {
        return {
          valid: false,
          errors: [{ code: SendErrorCodes.Required }],
        };
      }

      /**
       * Check if we have enough of the asset we want to send...
       */
      const { chainId: scope, assetNamespace } =
        parseTronCaipAssetType(assetId);

      const [asset, nativeTokenAsset, bandwidthAsset, energyAsset] =
        await this.#assetsService.getAccountAssetsByIDs(accountId, [
          assetId,
          Networks[scope].nativeToken.id,
          Networks[scope].bandwidth.id,
          Networks[scope].energy.id,
        ]);

      const valueBN = new BigNumber(value);
      const assetToSendBalance = asset ? new BigNumber(asset.uiAmount) : ZERO;
      const nativeTokenBalance = nativeTokenAsset
        ? new BigNumber(nativeTokenAsset.uiAmount)
        : ZERO;
      const bandwidthBalance = bandwidthAsset
        ? new BigNumber(bandwidthAsset.uiAmount)
        : ZERO;
      const energyBalance = energyAsset
        ? new BigNumber(energyAsset.uiAmount)
        : ZERO;

      if (!asset || valueBN.isGreaterThan(assetToSendBalance)) {
        return {
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalance }],
        };
      }

      /**
       * Estimate the fees. When the destination is unknown, build against an
       * inactive account so the transfer fee can be quoted. The sender's own
       * address cannot be used because Tron rejects self-transfers, and the
       * Tron zero address cannot be used because token contracts reject it.
       * The probe is only a quote vehicle, so activation is skipped here and
       * reserved separately below.
       */
      const nativeTokenId = Networks[scope].nativeToken.id;
      const isNativeToken = assetId === nativeTokenId;
      const destination =
        toAddress === ''
          ? INACTIVE_ACCOUNT_ADDRESS
          : (toAddress ?? INACTIVE_ACCOUNT_ADDRESS);
      const sendTransaction = await this.#sendService.buildTransaction({
        fromAccountId: accountId,
        toAddress: destination,
        asset,
        amount: valueBN,
        feeLimit: FEE_LIMIT,
      });
      const fees = await this.#feeCalculatorService.computeFee({
        scope,
        transaction: sendTransaction,
        availableEnergy: energyBalance,
        availableBandwidth: bandwidthBalance,
        feeLimit: FEE_LIMIT,
        skipAccountActivation: !toAddress,
      });

      /**
       * The fee calculation already takes into account the energy and bandwidth consumption,
       * so we only need to make sure we have enough TRX to cover overages.
       */
      const baseTrxFee = new BigNumber(
        fees.find((fee) => fee.asset.type === nativeTokenId)?.asset.amount ??
          '0',
      );

      /**
       * An unknown destination is assumed inactive, so add its activation
       * cost: the 1 TRX burn plus the 0.1 TRX Bandwidth shortfall when the
       * sender's staked Bandwidth cannot cover the account creation. Only
       * native TRX and TRC-10 transfers activate recipients; TRC-20 sends do
       * not.
       */
      const activationTrxFee =
        !toAddress && (isNativeToken || assetNamespace === 'trc10')
          ? (
              await this.#feeCalculatorService.getAccountActivationFee({
                scope,
                toAddress: undefined,
                senderAddress: account.address,
              })
            ).trxFee
          : ZERO;

      /**
       * Don't forget that we can also be sending TRX so we must add the fees to the amount that will be
       * sent.
       */
      const totalTrxToSpend = (isNativeToken ? valueBN : ZERO)
        .plus(baseTrxFee)
        .plus(activationTrxFee);

      if (totalTrxToSpend.isGreaterThan(nativeTokenBalance)) {
        return {
          valid: false,
          errors: [{ code: SendErrorCodes.InsufficientBalanceToCoverFee }],
        };
      }

      return {
        valid: true,
        errors: [],
      };
    } catch (error) {
      await this.#snapClient.trackError(error as Error);
      this.#logger.error('Error in #handleOnAmountInput:', error);
      return {
        valid: false,
        errors: [{ code: SendErrorCodes.Invalid }],
      };
    }
  }

  /**
   * Handles the confirmation and sending of a transaction.
   *
   * @param request - The JSON-RPC request containing transaction details.
   * @returns The transaction result with hash and status.
   */
  async #handleConfirmSend(request: JsonRpcRequest): Promise<Json> {
    assertOrThrow(
      request,
      OnConfirmSendRequestStruct,
      new InvalidParamsError(),
    );

    const { fromAccountId, toAddress, amount, assetId } = request.params;

    const account = await this.#accountsService.findById(fromAccountId);

    if (!account) {
      return {
        valid: false,
        errors: [{ code: SendErrorCodes.Invalid }],
      };
    }

    const { chainId: scope } = parseTronCaipAssetType(assetId);

    /**
     * Fetch the sent asset and the account resources fresh, so the
     * validation and fee estimation below never act on stale balances.
     */
    const [asset, bandwidthAsset, energyAsset] =
      await this.#assetsService.fetchAccountAssetsByIDs(account, [
        assetId,
        Networks[scope].bandwidth.id,
        Networks[scope].energy.id,
      ]);

    if (!asset) {
      return {
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      };
    }

    const amountBN = new BigNumber(amount);

    /**
     * Validate that the user has enough funds to cover both the amount
     * and all associated fees (including account activation if applicable).
     * This prevents users from confirming sends that we know will fail.
     */
    const validation = await this.#sendService.validateSend({
      scope,
      fromAccountId,
      toAddress,
      asset,
      amount: amountBN,
      feeLimit: FEE_LIMIT,
    });

    if (!validation.valid) {
      return {
        valid: false,
        errors: [
          { code: validation.errorCode ?? SendErrorCodes.InsufficientBalance },
        ],
      };
    }

    const transaction = await this.#sendService.buildTransaction({
      fromAccountId,
      toAddress,
      asset,
      amount: amountBN,
      feeLimit: FEE_LIMIT,
    });

    const availableEnergy = energyAsset
      ? new BigNumber(energyAsset.rawAmount)
      : ZERO;
    const availableBandwidth = bandwidthAsset
      ? new BigNumber(bandwidthAsset.rawAmount)
      : ZERO;

    const fees = await this.#feeCalculatorService.computeFee({
      scope,
      transaction,
      availableEnergy,
      availableBandwidth,
      feeLimit: FEE_LIMIT,
    });

    const freshTransactionRawData =
      await this.#transactionExpirationRefresherService.ensureFreshRawData({
        scope,
        rawData: transaction.raw_data,
      });

    /**
     * Show the confirmation UI.
     * Client requests come from MetaMask's own unified send flow, so the origin
     * is reported as MetaMask.
     */
    const { confirmed, context } =
      await this.#confirmationHandler.confirmTransactionRequest({
        scope,
        fromAddress: account.address,
        toAddress,
        amount,
        fees,
        asset,
        accountType: account.type,
        origin: DEFAULT_METAMASK_ORIGIN,
        transactionRawData: freshTransactionRawData,
      });

    if (!confirmed) {
      throw new UserRejectedRequestError() as unknown as Error;
    }

    /**
     * Send the built transaction. The confirmation context is passed along so
     * the submitted event reports what the user saw in the confirmation.
     */
    const result = await this.#sendService.signAndSendTransaction({
      scope,
      fromAccountId,
      transaction,
      context,
    });

    // Immediately create and save a detailed pending Send transaction
    // This shows the transaction to the user right away with all details
    const pendingTransaction = TransactionMapper.createPendingSendTransaction({
      txId: result.txid,
      account,
      scope,
      toAddress,
      amount,
      assetType: assetId,
      assetSymbol: asset.symbol,
    });

    await this.#transactionsService.save(pendingTransaction);

    this.#logger.log(
      `Created pending Send transaction ${result.txid} for account ${account.id}`,
    );

    return {
      transactionId: result.txid,
      status: TransactionStatus.Submitted,
    };
  }

  /**
   * Handles the computation of a fee for a TRON transaction.
   * Returns used energy, used bandwidth, and the additional TRX cost breakdown for overages.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request with the detailed fee breakdown.
   * @throws {InvalidParamsError} If the params are invalid.
   */
  async #handleComputeFee(request: JsonRpcRequest): Promise<Json> {
    assertOrThrow(request, ComputeFeeRequestStruct, new InvalidParamsError());

    const {
      params: {
        scope,
        transaction: transactionBase64,
        accountId,
        options: { type, feeLimit },
      },
    } = request;

    /**
     * Recreate the transaction object from base64-encoded raw data.
     * No signing needed - fee calculation uses constant overhead for signature.
     */
    await this.#accountsService.findByIdOrThrow(accountId);

    const tronWeb = this.#tronWebFactory.createClient(scope);

    // eslint-disable-next-line no-restricted-globals
    let rawDataHex = Buffer.from(transactionBase64, 'base64').toString('hex');
    const rawData = tronWeb.utils.deserializeTx.deserializeTransaction(
      type,
      rawDataHex,
    ) as TransactionRawData;
    rawDataHex = this.#setRawDataFeeLimit(tronWeb, rawData, feeLimit);

    assertTransactionStructure(rawData);

    const txID = bytesToHex(await sha256(hexToBytes(rawDataHex))).slice(2);
    const transaction = {
      visible: false,
      txID,

      raw_data: rawData,

      raw_data_hex: rawDataHex,
    };

    /**
     * Get available Energy and Bandwidth from account assets.
     */
    const [bandwidthAsset, energyAsset] =
      await this.#assetsService.getAccountAssetsByIDs(accountId, [
        Networks[scope].bandwidth.id,
        Networks[scope].energy.id,
      ]);

    const availableEnergy = energyAsset
      ? new BigNumber(energyAsset.rawAmount)
      : ZERO;
    const availableBandwidth = bandwidthAsset
      ? new BigNumber(bandwidthAsset.rawAmount)
      : ZERO;

    /**
     * Calculate complete fee breakdown using the service.
     * Uses constant overhead (134 bytes) for unsigned transactions.
     */
    const result = await this.#feeCalculatorService.computeFee({
      scope,
      transaction,
      availableEnergy,
      availableBandwidth,
      feeLimit: FALLBACK_FEE,
    });

    assert(result, ComputeFeeResponseStruct);

    return result;
  }

  /**
   * Computes a fee preview for a staking transaction.
   * It builds and signs a freezeBalanceV2 transaction on the fly and uses the
   * FeeCalculatorService to estimate resource usage and TRX cost.
   *
   * @param request - The JSON-RPC request containing staking details.
   * @returns The detailed fee breakdown for the staking transaction.
   * @throws {InvalidParamsError} If the params are invalid.
   */
  async #handleComputeStakeFee(request: JsonRpcRequest): Promise<Json> {
    assertOrThrow(
      request,
      ComputeStakeFeeRequestStruct,
      new InvalidParamsError(),
    );

    const {
      fromAccountId,
      value,
      options: { purpose },
    } = request.params;

    const account = await this.#accountsService.findByIdOrThrow(fromAccountId);

    const scope = Network.Mainnet;

    const asset = await this.#assetsService.getAccountAssetByID(
      fromAccountId,
      Networks[scope].nativeToken.id,
    );

    const accountBalance = asset ? new BigNumber(asset.uiAmount) : ZERO;
    const requestBalance = BigNumber(value);

    /**
     * Check if account has enough of the asset for staking.
     */
    if (requestBalance.isGreaterThan(accountBalance)) {
      return {
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      };
    }

    const tronWeb = this.#tronWebFactory.createClient(scope);

    const amountInSun = Number(trxToSun(requestBalance));
    const transaction = await tronWeb.transactionBuilder.freezeBalanceV2(
      amountInSun,
      purpose,
      account.address,
    );

    /**
     * Get available Energy and Bandwidth from account assets.
     */
    const [bandwidthAsset, energyAsset] =
      await this.#assetsService.getAccountAssetsByIDs(fromAccountId, [
        Networks[scope].bandwidth.id,
        Networks[scope].energy.id,
      ]);

    const availableEnergy = energyAsset
      ? BigNumber(energyAsset.rawAmount)
      : ZERO;
    const availableBandwidth = bandwidthAsset
      ? BigNumber(bandwidthAsset.rawAmount)
      : ZERO;

    /**
     * Calculate complete fee breakdown using the service.
     * Uses constant overhead (134 bytes) for unsigned transactions.
     */
    const result = await this.#feeCalculatorService.computeFee({
      scope,
      transaction,
      availableEnergy,
      availableBandwidth,
    });

    assert(result, ComputeFeeResponseStruct);

    return result;
  }

  /**
   * Computes the maximum amount that can be sent for the given asset.
   *
   * It uses the same balance source, fee limit, and fee/reserve helpers as
   * `onAmountInput`. For native TRX the maximum leaves enough TRX for the
   * network fees and, when the destination is unknown, the account activation
   * reserve. For TRC-10 and TRC-20 the fee is paid in TRX, so the whole token
   * balance is returned and amount validation reports any TRX shortfall.
   *
   * When the native fees or activation reserve cannot be covered, the full TRX
   * balance is returned instead of 0, so the UI can offer it as the max and
   * let the amount validation surface the shortfall.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The maximum sendable amount, or 0 when there is no balance to send.
   * @throws {InvalidParamsError} If the params are invalid.
   */
  async #handleGetMaxSendableAmount(request: JsonRpcRequest): Promise<Json> {
    assertOrThrow(
      request,
      GetMaxSendableAmountRequestStruct,
      new InvalidParamsError(),
    );

    const { accountId, assetId, toAddress } = request.params;

    const account = await this.#accountsService.findByIdOrThrow(accountId);

    const { chainId: scope } = parseTronCaipAssetType(assetId);

    const [asset, nativeTokenAsset, bandwidthAsset, energyAsset] =
      await this.#assetsService.getAccountAssetsByIDs(accountId, [
        assetId,
        Networks[scope].nativeToken.id,
        Networks[scope].bandwidth.id,
        Networks[scope].energy.id,
      ]);

    if (!asset) {
      return { amount: '0' };
    }

    const nativeTokenId = Networks[scope].nativeToken.id;
    const isNativeToken = asset.assetType === nativeTokenId;

    const assetBalance = new BigNumber(asset.uiAmount);
    const nativeTokenBalance = nativeTokenAsset
      ? new BigNumber(nativeTokenAsset.uiAmount)
      : ZERO;
    const availableEnergy = energyAsset
      ? new BigNumber(energyAsset.rawAmount)
      : ZERO;
    const availableBandwidth = bandwidthAsset
      ? new BigNumber(bandwidthAsset.rawAmount)
      : ZERO;

    const sentBalance = isNativeToken ? nativeTokenBalance : assetBalance;
    if (sentBalance.isLessThanOrEqualTo(ZERO)) {
      return { amount: '0' };
    }

    /**
     * For tokens the fee is paid in TRX, so the whole token balance is the
     * maximum. Amount validation reports any TRX shortfall separately.
     */
    if (!isNativeToken) {
      return { amount: new BigNumber(asset.uiAmount).toFixed() };
    }

    /**
     * The destination is unknown: reserve the account activation cost on top
     * of the quoted fees, so the maximum covers the worst case.
     */
    const activationTrxFee = toAddress
      ? ZERO
      : (
          await this.#feeCalculatorService.getAccountActivationFee({
            scope,
            toAddress,
            senderAddress: account.address,
          })
        ).trxFee;

    /**
     * Quote the TRX fee for sending `amount`. An unknown destination is probed
     * with an inactive account because Tron rejects self-transfers and token
     * contracts reject the zero address; its activation reserve is quoted
     * separately above, so it is skipped here.
     *
     * @param amount - The amount to quote, in UI units.
     * @returns The TRX fee, including the activation reserve.
     */
    const quoteTrxFee = async (amount: BigNumber): Promise<BigNumber> => {
      const transaction = await this.#sendService.buildTransaction({
        fromAccountId: account.id,
        toAddress: toAddress ?? INACTIVE_ACCOUNT_ADDRESS,
        asset,
        amount,
        feeLimit: FEE_LIMIT,
      });

      const quotedFees = await this.#feeCalculatorService.computeFee({
        scope,
        transaction,
        availableEnergy,
        availableBandwidth,
        feeLimit: FEE_LIMIT,
        skipAccountActivation: !toAddress,
      });

      return new BigNumber(
        quotedFees.find((fee) => fee.asset.type === nativeTokenId)?.asset
          .amount ?? '0',
      ).plus(activationTrxFee);
    };

    const balanceInSun = new BigNumber(trxToSun(nativeTokenBalance));

    /**
     * The transaction size, and therefore the bandwidth fee, changes only
     * when the encoded amount crosses a protobuf varint boundary (every
     * seven bits). Probe the amount ranges from the balance down: the first
     * range whose fee still leaves the sender above its lower bound holds
     * the maximum.
     */
    for (
      let bucket = Math.ceil(balanceInSun.toString(2).length / 7);
      bucket >= 1;
      bucket -= 1
    ) {
      const bucketMax = new BigNumber(2).pow(bucket * 7).minus(1);
      const bucketMin =
        bucket === 1
          ? new BigNumber(1)
          : new BigNumber(2).pow((bucket - 1) * 7);
      const probeInSun = BigNumber.min(balanceInSun, bucketMax);
      const feeInSun = new BigNumber(
        trxToSun(await quoteTrxFee(sunToTrx(probeInSun))),
      );
      const maxInSun = balanceInSun.minus(feeInSun);

      if (maxInSun.isGreaterThanOrEqualTo(bucketMin)) {
        return {
          amount: sunToTrx(BigNumber.min(maxInSun, bucketMax))
            .decimalPlaces(asset.decimals, BigNumber.ROUND_DOWN)
            .toFixed(),
        };
      }
    }

    // No amount leaves enough for the fee: surface the full balance so the
    // UI can offer the max and let the amount validation explain why it
    // cannot be sent.
    return { amount: new BigNumber(asset.uiAmount).toFixed() };
  }

  /**
   * Handles the input of a stake amount. Checks if the user has enough of the asset
   * to do the stake.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request.
   */
  async #handleOnStakeAmountInput(request: JsonRpcRequest): Promise<Json> {
    assertOrThrow(
      request,
      OnStakeAmountInputRequestStruct,
      new InvalidParamsError(),
    );

    const { accountId, assetId, value } = request.params;

    await this.#accountsService.findByIdOrThrow(accountId);
    const asset = await this.#assetsService.getAccountAssetByID(
      accountId,
      assetId,
    );

    /**
     * If the account doesn't have this asset, treat it as having zero balance
     */
    const accountBalance = asset ? new BigNumber(asset.uiAmount) : ZERO;
    const requestBalance = new BigNumber(value);

    if (requestBalance.isGreaterThan(accountBalance)) {
      return {
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      };
    }

    return {
      valid: true,
      errors: [],
    };
  }

  /**
   * Handles the confirmation of a stake. Checks if the user has enough of the asset
   * to do the stake and then stakes the asset.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request.
   */
  async #handleConfirmStake(request: JsonRpcRequest): Promise<Json> {
    assertOrThrow(
      request,
      OnConfirmStakeRequestStruct,
      new InvalidParamsError(),
    );

    const {
      fromAccountId,
      assetId,
      value,
      options: { purpose, srNodeAddress },
    } = request.params;

    const account = await this.#accountsService.findByIdOrThrow(fromAccountId);

    const asset = await this.#assetsService.fetchAccountAssetByID(
      account,
      assetId,
    );

    const accountBalance = asset ? new BigNumber(asset.uiAmount) : ZERO;
    const requestBalance = new BigNumber(value);
    /**
     * Check if account has enough of the asset...
     */
    if (requestBalance.isGreaterThan(accountBalance)) {
      return {
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      };
    }

    /**
     * All good. Let's stake.
     */
    await this.#stakingService.stake({
      account,
      assetId,
      amount: requestBalance,
      purpose,
      srNodeAddress,
    });

    return {
      valid: true,
      errors: [],
    };
  }

  /**
   * Check if we have enough of the asset to unstake. Keep in mind
   * that you can unstake TRX that is allocated for Bandwidth or for Energy.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request.
   */
  async #handleOnUnstakeAmountInput(request: JsonRpcRequest): Promise<Json> {
    assertOrThrow(
      request,
      OnUnstakeAmountInputRequestStruct,
      new InvalidParamsError(),
    );

    const {
      accountId,
      assetId,
      value,
      options: { purpose },
    } = request.params;

    /**
     * We convert the `slip44:195` to `slip44:195-staked-for-bandwidth` or `slip44:195-staked-for-energy`
     * depending on the purpose.
     */
    const stakedAssetId = `${assetId}-staked-for-${purpose.toLowerCase()}`;

    await this.#accountsService.findByIdOrThrow(accountId);
    const asset = await this.#assetsService.getAccountAssetByID(
      accountId,
      stakedAssetId,
    );

    const accountBalance = asset ? new BigNumber(asset.uiAmount) : ZERO;
    const requestBalance = new BigNumber(value);

    /**
     * Check if account has enough of the asset...
     */
    if (requestBalance.isGreaterThan(accountBalance)) {
      return {
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      };
    }

    return {
      valid: true,
      errors: [],
    };
  }

  /**
   * Handles the confirmation of an unstake. Checks if the user has enough of the asset
   * to do the unstake.
   *
   * @param request - The JSON-RPC request containing the method and parameters.
   * @returns The response to the JSON-RPC request.
   */
  async #handleConfirmUnstake(request: JsonRpcRequest): Promise<Json> {
    assertOrThrow(
      request,
      OnConfirmUnstakeRequestStruct,
      new InvalidParamsError(),
    );

    const {
      accountId,
      assetId,
      value,
      options: { purpose },
    } = request.params;

    /**
     * We convert the `slip44:195-staked-for-bandwidth` or `slip44:195-staked-for-energy` to `slip44:195`
     * depending on the purpose.
     */
    const stakedAssetId =
      `${assetId}-staked-for-${purpose.toLowerCase()}` as StakedCaipAssetType;

    const account = await this.#accountsService.findByIdOrThrow(accountId);

    const asset = await this.#assetsService.fetchAccountAssetByID(
      account,
      stakedAssetId,
    );

    const accountBalance = asset ? new BigNumber(asset.uiAmount) : ZERO;
    const requestBalance = new BigNumber(value);

    /**
     * Check if account has enough of the asset...
     */
    if (requestBalance.isGreaterThan(accountBalance)) {
      return {
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      };
    }

    /**
     * All good. Let's unstake.
     */
    await this.#stakingService.unstake({
      account,
      assetId: stakedAssetId,
      amount: requestBalance,
    });

    return {
      valid: true,
      errors: [],
    };
  }

  /**
   * Claims TRX that has completed the 14-day unstaking lock period.
   * Uses the WithdrawExpireUnfreezeContract on the Tron network.
   *
   * Shows a confirmation dialog before signing and broadcasting.
   *
   * @param request - The JSON-RPC request containing the account and asset details.
   * @returns The result indicating success or failure with errors.
   * @throws {UserRejectedRequestError} If the user rejects the confirmation.
   */
  async #handleClaimUnstakedTrx(request: JsonRpcRequest): Promise<Json> {
    assertOrThrow(
      request,
      ClaimUnstakedTrxRequestStruct,
      new InvalidParamsError(),
    );

    const { fromAccountId, assetId } = request.params;

    const account = await this.#accountsService.findByIdOrThrow(fromAccountId);

    const { chainId: scope } = parseTronCaipAssetType(assetId);

    const confirmed = await this.#confirmationHandler.confirmClaimUnstakedTrx({
      account,
      scope,
    });

    if (!confirmed) {
      throw new UserRejectedRequestError() as Error;
    }

    await this.#stakingService.claimUnstakedTrx({ account, scope });

    return {
      valid: true,
      errors: [],
    };
  }

  /**
   * Claims accrued voting/staking rewards.
   * Uses the WithdrawBalanceContract on the Tron network.
   *
   * @param request - The JSON-RPC request containing the account and asset details.
   * @returns The result indicating success or failure with errors.
   */
  async #handleClaimTrxStakingRewards(request: JsonRpcRequest): Promise<Json> {
    assertOrThrow(
      request,
      ClaimTrxStakingRewardsRequestStruct,
      new InvalidParamsError(),
    );

    const { fromAccountId, assetId } = request.params;

    const account = await this.#accountsService.findByIdOrThrow(fromAccountId);

    const { chainId: scope } = parseTronCaipAssetType(assetId);

    await this.#stakingService.claimTrxStakingRewards({ account, scope });

    return {
      valid: true,
      errors: [],
    };
  }

  /**
   * Handles signing a rewards message without confirmation.
   *
   * @param request - The JSON-RPC request containing the message to sign.
   * @returns The signature, signed message, and signature type.
   */
  async #handleSignRewardsMessage(request: JsonRpcRequest): Promise<Json> {
    assertOrThrow(
      request,
      SignRewardsMessageRequestStruct,
      new InvalidParamsError(),
    );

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

    // Derive the private key for signing
    const { privateKeyHex } = await this.#accountsService.deriveTronKeypair({
      entropySource: account.entropySource,
      derivationPath: account.derivationPath,
    });

    // Create a TronWeb instance for message signing
    // We can use any network scope since we're just signing a message
    const tronWeb = this.#tronWebFactory.createClient(
      Network.Mainnet,
      privateKeyHex,
    );

    // Decode the base64 message to get the raw message
    // eslint-disable-next-line no-restricted-globals
    const decodedMessage = Buffer.from(message, 'base64').toString('utf8');

    // Sign the message using TronWeb's signMessageV2
    const signature = tronWeb.trx.signMessageV2(decodedMessage, privateKeyHex);

    return {
      signature,
      signedMessage: message,
      signatureType: 'secp256k1',
    };
  }

  /**
   * Handles signing a proof-of-ownership message without confirmation.
   * Message format: `'metamask:proof-of-ownership:{nonce}:{address}'`.
   *
   * @param request - The JSON-RPC request containing the message to sign.
   * @returns An object containing the signature.
   */
  async #handleSignProofOfOwnership(request: JsonRpcRequest): Promise<Json> {
    assertOrThrow(
      request,
      SignProofOfOwnershipRequestStruct,
      new InvalidParamsError(),
    );

    const {
      params: { accountId, message },
    } = request;

    const account = await this.#accountsService.findById(accountId);
    if (!account) {
      throw new InvalidParamsError(`Account not found: ${accountId}`) as Error;
    }

    const { address: messageAddress } = parseProofOfOwnershipMessage(message);

    if (messageAddress !== account.address) {
      throw new InvalidParamsError(
        `Address in proof-of-ownership message (${messageAddress}) does not match signing account address (${account.address})`,
      ) as Error;
    }

    const { privateKeyHex } = await this.#accountsService.deriveTronKeypair({
      entropySource: account.entropySource,
      derivationPath: account.derivationPath,
    });

    // We can use any network scope since we're just signing a message.
    const tronWeb = this.#tronWebFactory.createClient(
      Network.Mainnet,
      privateKeyHex,
    );

    const signature = tronWeb.trx.signMessageV2(message, privateKeyHex);

    return { signature };
  }

  /**
   * Handles silent batch signing of proof-of-ownership messages.
   *
   * Valid items are signed together so key derivation can be grouped by entropy
   * source. Invalid items return per-item errors instead of failing the whole
   * batch.
   *
   * @param request - The JSON-RPC request containing the batch items.
   * @returns The response to the JSON-RPC request.
   */
  async #handleSignProofOfOwnershipBatch(
    request: JsonRpcRequest,
  ): Promise<Json> {
    assertOrThrow(
      request,
      SignProofOfOwnershipBatchRequestStruct,
      new InvalidParamsError(),
    );

    const {
      params: { items },
    } = request;
    const accounts = await this.#accountsService.findByIds(
      getUniqueAccountIds(items),
    );
    const accountsById = getAccountsByNormalizedId(accounts);
    const results: SignProofOfOwnershipBatchResponse['results'] = new Array(
      items.length,
    );
    const signingRequests: SigningRequest[] = [];
    const accountsToDerive: TronKeyringAccount[] = [];

    items.forEach((item, index) => {
      const validationResult = validateSigningRequest(
        item,
        index,
        accountsById,
      );
      if (validationResult.status === 'invalid') {
        results[index] = validationResult.result;
        return;
      }

      const { signingRequest } = validationResult;
      signingRequests.push(signingRequest);
      accountsToDerive.push(signingRequest.account);
    });

    const derivedKeypairs =
      await this.#accountsService.deriveTronKeypairs(accountsToDerive);

    signingRequests.forEach(
      ({ index, accountId, account, message }, signingRequestIndex) => {
        const derivedKeypair = derivedKeypairs[signingRequestIndex];

        if (
          derivedKeypair === undefined ||
          !isDerivedTronKeypair(derivedKeypair)
        ) {
          results[index] = {
            accountId,
            error: derivedKeypair?.error ?? 'Unable to derive private key',
          };
          return;
        }

        try {
          const { address, privateKeyHex } = derivedKeypair;

          if (address !== account.address) {
            results[index] = {
              accountId,
              error: `Derived address (${address}) does not match signing account address (${account.address})`,
            };
            return;
          }

          const tronWeb = this.#tronWebFactory.createClient(
            Network.Mainnet,
            privateKeyHex,
          );
          const signature = tronWeb.trx.signMessageV2(message, privateKeyHex);

          results[index] = { accountId, signature };
        } catch {
          results[index] = {
            accountId,
            error: 'Failed to sign message',
          };
        }
      },
    );

    const result: SignProofOfOwnershipBatchResponse = { results };

    return result;
  }

  /**
   * Sets the fee limit on a transaction's raw data and re-serializes it to hexadecimal format.
   *
   * This method mutates the provided rawData object by setting its fee_limit field,
   * then converts the transaction to protocol buffer format and back to hex encoding.
   * This is necessary when adjusting fee limits for transactions that need higher
   * gas limits (e.g., complex smart contract interactions or swaps).
   *
   * @param tronWeb - The TronWeb client instance used for transaction serialization.
   * @param rawData - The raw transaction data object to modify. This object will be mutated.
   * @param feeLimit - The fee limit to set in SUN (1 TRX = 1,000,000 SUN). Defaults to FEE_LIMIT (100 TRX).
   * @returns The hexadecimal-encoded raw data with the updated fee limit.
   */
  #setRawDataFeeLimit(
    tronWeb: TronWeb,
    rawData: TransactionRawData,
    feeLimit = FEE_LIMIT,
  ): string {
    rawData.fee_limit = feeLimit;
    // Re-serialize rawData to get the updated rawDataHex
    const transactionPb = tronWeb.utils.transaction.txJsonToPb({
      raw_data: rawData,
    });
    return tronWeb.utils.transaction.txPbToRawDataHex(transactionPb);
  }
}
