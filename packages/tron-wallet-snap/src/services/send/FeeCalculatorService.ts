/* eslint-disable @typescript-eslint/naming-convention */
import { FeeType } from '@metamask/keyring-api';
import type { Logger } from '@metamask/snap-networks-utils';
import { BigNumber } from 'bignumber.js';
import { TronWeb } from 'tronweb';
import type { Types as TronwebTypes } from 'tronweb';

import type { SnapClient } from '../../clients/snap/SnapClient';
import type { TronHttpClient } from '../../clients/tron-http/TronHttpClient';
import type {
  ChainParameter,
  ContractInfo,
} from '../../clients/tron-http/types';
import { TrongridAccountNotFoundError } from '../../clients/trongrid/errors';
import type { TrongridApiClient } from '../../clients/trongrid/TrongridApiClient';
import type { Network } from '../../constants';
import {
  FALLBACK_ACCOUNT_UPGRADE_COST_SUN,
  FALLBACK_CREATE_ACCOUNT_FEE_SUN,
  FALLBACK_CREATE_NEW_ACCOUNT_FEE_SUN,
  FALLBACK_ENERGY_PRICE_SUN,
  FALLBACK_GET_ENERGY_FEE_SUN,
  FALLBACK_GET_TRANSACTION_FEE_SUN,
  MEMO_FEE_TRX,
  Networks,
  SUN_IN_TRX,
  ZERO,
} from '../../constants';
import { FeeUnavailableError } from './errors';
import type {
  AccountActivationFee,
  ActivationAssessment,
  ActivationTransfer,
  ComputeFeeResult,
} from './types';

type Transaction = TronwebTypes.Transaction;

/**
 * Bandwidth calculation constants.
 *
 * Transaction byte size is calculated based on the protobuf Transaction structure:
 *
 * ```
 * message Transaction {
 *   raw raw_data = 1;
 *   repeated bytes signature = 2;
 *   repeated Result ret = 5;
 * }
 * ```
 *
 * The formula is: raw_data_bytes + signature_bytes + MAX_RESULT_SIZE_IN_TX + protobuf_overhead
 *
 * See: https://github.com/tronprotocol/wallet-cli/issues/292
 */

/**
 * Standard ECDSA signature size (r, s, v) = 65 bytes
 */
const SIGNATURE_SIZE = 65;

/**
 * From java-tron source code: transaction byte size includes MAX_RESULT_SIZE_IN_TX (64 bytes)
 * which is added for each contract when VM is supported.
 * The ret field is cleared before serialization and this constant is added instead.
 */
const MAX_RESULT_SIZE_IN_TX = 64;

/**
 * Protobuf overhead for LEN-typed tags and length prefixes.
 *
 * Protobuf represents data as: (tag)(len-prefix if needed)(data)
 * - raw_data field: 1 byte tag + 2 bytes len-prefix (data usually > 127 bytes)
 * - signature field: 1 byte tag + 1 byte len-prefix (signature is 65 bytes < 127)
 * Total: 5 bytes
 */
const PROTOBUF_OVERHEAD = 5;

const UNSIGNED_TX_OVERHEAD =
  SIGNATURE_SIZE + MAX_RESULT_SIZE_IN_TX + PROTOBUF_OVERHEAD;

/**
 * System contracts that only consume bandwidth (zero energy).
 * These are native TRON protocol operations that don't execute VM code.
 *
 * Only CreateSmartContract and TriggerSmartContract consume energy
 * because they execute smart contract bytecode.
 *
 * See: https://tronprotocol.github.io/documentation-en/mechanism-algorithm/system-contracts/
 */
const ZERO_ENERGY_SYSTEM_CONTRACTS = new Set([
  // Staking
  'FreezeBalanceContract',
  'FreezeBalanceV2Contract',
  'UnfreezeBalanceContract',
  'UnfreezeBalanceV2Contract',
  'WithdrawExpireUnfreezeContract',
  'CancelAllUnfreezeV2Contract',
  // Resource delegation
  'DelegateResourceContract',
  'UnDelegateResourceContract',
  // Voting
  'VoteWitnessContract',
  // Account management
  'AccountCreateContract',
  'AccountUpdateContract',
  'AccountPermissionUpdateContract',
  'SetAccountIdContract',
  // Witness/SR operations
  'WitnessCreateContract',
  'WitnessUpdateContract',
  'UpdateBrokerageContract',
  // TRC10/Asset operations
  'AssetIssueContract',
  'ParticipateAssetIssueContract',
  'UnfreezeAssetContract',
  'UpdateAssetContract',
  // Proposals
  'ProposalCreateContract',
  'ProposalApproveContract',
  'ProposalDeleteContract',
  // Exchange
  'ExchangeCreateContract',
  'ExchangeInjectContract',
  'ExchangeWithdrawContract',
  'ExchangeTransactionContract',
  // Smart contract management (no VM execution)
  'ClearABIContract',
  'UpdateSettingContract',
  'UpdateEnergyLimitContract',
  // Other
  'WithdrawBalanceContract',
  'ShieldedTransferContract',
]);

export class FeeCalculatorService {
  readonly #logger: Logger;

  readonly #trongridApiClient: TrongridApiClient;

  readonly #tronHttpClient: TronHttpClient;

  readonly #snapClient: SnapClient;

  constructor({
    logger,
    trongridApiClient,
    tronHttpClient,
    snapClient,
  }: {
    logger: Logger;
    trongridApiClient: TrongridApiClient;
    tronHttpClient: TronHttpClient;
    snapClient: SnapClient;
  }) {
    this.#logger = logger.withPrefix('[💸 FeeCalculatorService]');
    this.#trongridApiClient = trongridApiClient;
    this.#tronHttpClient = tronHttpClient;
    this.#snapClient = snapClient;
  }

  /**
   * Calculate the bandwidth needed for a transaction (size in bytes).
   *
   * Based on java-tron implementation, the transaction byte size is:
   * raw_data_bytes + signature_bytes + MAX_RESULT_SIZE_IN_TX + protobuf_overhead
   *
   * For unsigned transactions, we use the standard ECDSA signature size (65 bytes).
   * For signed transactions, we use the actual signature bytes.
   *
   * See: https://github.com/tronprotocol/wallet-cli/issues/292
   *
   * @param transaction - The transaction (signed or unsigned)
   * @returns BigNumber - The calculated bandwidth in bytes
   */
  #calculateBandwidth(transaction: Transaction): BigNumber {
    // eslint-disable-next-line no-restricted-globals
    const rawDataBytes = Buffer.from(
      transaction.raw_data_hex,
      'hex',
    ).byteLength;

    // If transaction is already signed, use actual signature bytes
    const signedTx = transaction as Transaction & { signature?: string[] };
    if (signedTx.signature && Array.isArray(signedTx.signature)) {
      const signatureBytes = signedTx.signature.reduce(
        (sum, signatureHex) => sum + signatureHex.length / 2,
        0,
      );
      return BigNumber(
        rawDataBytes +
          signatureBytes +
          MAX_RESULT_SIZE_IN_TX +
          PROTOBUF_OVERHEAD,
      );
    }

    // Unsigned transaction: assume single standard ECDSA signature (65 bytes)
    return BigNumber(rawDataBytes + UNSIGNED_TX_OVERHEAD);
  }

  /**
   * Calculate the energy requirements for a TRON transaction.
   * Depends on the type of contracts in the transaction.
   *
   * @param scope - The network scope for the transaction
   * @param transaction - The transaction (signed or unsigned)
   * @param feeLimit - Optional fee limit in SUN to use for fallback calculation
   * @returns Promise<BigNumber> - The calculated energy consumption
   */
  async #calculateEnergy(
    scope: Network,
    transaction: Transaction,
    feeLimit?: number,
  ): Promise<BigNumber> {
    const contracts = transaction.raw_data.contract;

    if (!contracts || contracts.length === 0) {
      this.#logger.log(
        'No contracts found in transaction, assuming zero energy usage',
      );
      return ZERO;
    }

    let totalEnergy = ZERO;

    for (const contract of contracts) {
      const contractType = contract.type as string;
      this.#logger.log(`Calculating energy for contract type: ${contractType}`);

      let currentContractEnergy: BigNumber;

      if (
        contractType === 'TransferContract' ||
        contractType === 'TransferAssetContract'
      ) {
        /**
         * Native TRX transfers + TRC10 token transfers
         */
        currentContractEnergy = ZERO;
      } else if (contractType === 'TriggerSmartContract') {
        /**
         * Smart contract calls (TRC20, swaps, etc.)
         */
        currentContractEnergy = BigNumber(
          await this.#estimateTriggerSmartContractEnergy(
            scope,
            contract,
            feeLimit,
          ),
        );
      } else if (ZERO_ENERGY_SYSTEM_CONTRACTS.has(contractType)) {
        /**
         * System contracts - don't consume energy
         */
        this.#logger.log(
          `System contract ${contractType} detected, zero energy consumption`,
        );
        currentContractEnergy = ZERO;
      } else {
        /**
         * Unknown contract type, use conservative energy estimate.
         */
        this.#logger.warn(
          `Unknown contract type: ${contractType}, using conservative estimate`,
        );
        currentContractEnergy = BigNumber(130000);
      }

      this.#logger.log(
        `Contract ${contractType} energy: ${currentContractEnergy.toString()}`,
      );
      totalEnergy = totalEnergy.plus(currentContractEnergy);
    }

    this.#logger.log(`Total energy for transaction: ${totalEnergy.toString()}`);

    return totalEnergy;
  }

  /**
   * Check if an account is activated (exists on the network).
   * An account is considered not activated if it has never received any assets.
   *
   * A failed lookup is not the same as an inactive account: treating it as one
   * would silently charge an activation fee. Fail loudly instead.
   *
   * @param scope - The network scope to check
   * @param address - The TRON address to check
   * @returns Promise<boolean> - True if the account is activated, false if it
   * does not exist yet
   * @throws {@link FeeUnavailableError} when activation cannot be determined
   */
  async #isAccountActivated(scope: Network, address: string): Promise<boolean> {
    try {
      await this.#trongridApiClient.getAccountInfoByAddress(scope, address);
      return true;
    } catch (error) {
      if (error instanceof TrongridAccountNotFoundError) {
        this.#logger.log(`Account ${address} is not activated on ${scope}`);
        return false;
      }

      await this.#snapClient.trackError(error as Error);
      this.#logger.error(
        { error },
        `Failed to determine activation for ${address} on ${scope}`,
      );
      throw new FeeUnavailableError();
    }
  }

  /**
   * Fetch chain parameters for `scope`, degrading gracefully when TronGrid is
   * unavailable.
   *
   * Resolution order: (1) live TronGrid fetch; (2) last-known cached chain
   * parameters via `peekCachedChainParameters`; (3) if neither is available,
   * throw {@link FeeUnavailableError}.
   *
   * The live-fetch failure is reported via `trackError` (Sentry) so the
   * degraded path is observable.
   *
   * @param scope - The network scope to fetch chain parameters for.
   * @returns Chain parameters (live, or last-known cached).
   * @throws {@link FeeUnavailableError} when no live and no cached data exists.
   */
  async #getChainParameters(scope: Network): Promise<ChainParameter[]> {
    try {
      return await this.#trongridApiClient.getChainParameters(scope);
    } catch (error) {
      await this.#snapClient.trackError(error as Error);
      this.#logger.error(
        { error },
        'Failed to fetch chain parameters, attempting cached fallback',
      );

      try {
        const cached =
          await this.#trongridApiClient.peekCachedChainParameters(scope);
        if (cached && cached.length > 0) {
          this.#logger.log(
            'Using last-known cached chain parameters as fee floor',
          );
          return cached;
        }
      } catch (cacheError) {
        this.#logger.warn(
          { error: cacheError },
          'Failed to read cached chain parameters for fee floor',
        );
      }

      this.#logger.log('No cached chain parameters available');
      throw new FeeUnavailableError();
    }
  }

  /**
   * Calculate fallback energy from fee limit.
   * Uses fee limit and energy price to derive maximum energy that could be consumed.
   *
   * @param scope - The network scope for the contract
   * @param feeLimit - The fee limit in SUN
   * @returns Promise<number> - The calculated max energy from fee limit
   */
  async #calculateFallbackEnergyFromFeeLimit(
    scope: Network,
    feeLimit: number,
  ): Promise<number> {
    const chainParameters = await this.#getChainParameters(scope);
    const energyPrice =
      chainParameters.find((param) => param.key === 'getEnergyFee')?.value ??
      FALLBACK_ENERGY_PRICE_SUN;

    const maxEnergyFromFeeLimit = Math.floor(feeLimit / energyPrice);

    this.#logger.log(
      {
        feeLimit,
        energyPrice,
        maxEnergyFromFeeLimit,
      },
      `Calculated fallback energy from fee limit`,
    );

    return maxEnergyFromFeeLimit;
  }

  /**
   * Get fallback energy estimate when simulation fails or is unavailable.
   * Uses fee limit to calculate max energy if provided, otherwise returns a conservative default.
   *
   * @param scope - The network scope for the contract
   * @param feeLimit - Optional fee limit in SUN to use for calculation
   * @returns Promise<number> - The fallback energy estimate
   */
  async #getFallbackEnergy(scope: Network, feeLimit?: number): Promise<number> {
    if (feeLimit !== undefined && feeLimit > 0) {
      return this.#calculateFallbackEnergyFromFeeLimit(scope, feeLimit);
    }
    return 130000; // Default conservative estimate
  }

  /**
   * Calculate how energy is shared between user and contract deployer.
   *
   * TRON's Energy Sharing Mechanism:
   * - consume_user_resource_percent: % of energy the USER pays (0-100).
   * 100 = user pays all (default if missing), 0 = deployer pays all.
   * - origin_energy_limit: max energy deployer subsidizes per tx.
   * 0 = no subsidy (default if missing).
   * - deployer's available energy: the deployer's actual energy balance.
   *
   * @see https://developers.tron.network/docs/energy-consumption-mechanism
   * @param totalEnergy - Total energy needed for the transaction
   * @param contractInfo - Contract info with energy sharing parameters (null = user pays all)
   * @param deployerAvailableEnergy - Deployer's available energy.
   * @returns Object containing the energy the user must pay
   */
  #calculateEnergySharing(
    totalEnergy: number,
    contractInfo: ContractInfo | null,
    deployerAvailableEnergy: number | null,
  ): { userEnergy: number } {
    // If no contract info or API failed, user pays everything
    if (!contractInfo) {
      return { userEnergy: totalEnergy };
    }

    // consume_user_resource_percent: % the USER pays (default 100 = user pays all)
    const userPercent = contractInfo.consume_user_resource_percent ?? 100;
    // origin_energy_limit: max deployer subsidy (default 0 = no subsidy)
    const maxDeployerSubsidy = contractInfo.origin_energy_limit ?? 0;

    // If user pays 100% or deployer has no subsidy budget, user pays all
    if (userPercent >= 100 || maxDeployerSubsidy <= 0) {
      return { userEnergy: totalEnergy };
    }

    // Calculate theoretical split
    const userTheoretical = Math.ceil(totalEnergy * (userPercent / 100));
    const deployerTheoretical = totalEnergy - userTheoretical;

    // Deployer's contribution is capped
    let deployerActual = Math.min(deployerTheoretical, maxDeployerSubsidy);
    if (deployerAvailableEnergy === null) {
      deployerActual = 0;
    } else {
      deployerActual = Math.min(deployerActual, deployerAvailableEnergy);
    }
    // User pays the rest
    const userActual = totalEnergy - deployerActual;

    this.#logger.log(
      {
        totalEnergy,
        userPercent,
        maxDeployerSubsidy,
        deployerAvailableEnergy,
        userTheoretical,
        deployerTheoretical,
        deployerActual,
        userActual,
      },
      'Energy sharing calculation',
    );

    return { userEnergy: userActual };
  }

  /**
   * Fetch the deployer's available energy.
   * Returns null if the deployer address is not known or the fetch fails.
   *
   * @param scope - The network scope
   * @param deployerAddress - The deployer's address (hex or base58)
   * @returns Promise<number | null> - Available energy or null on failure
   */
  async #getDeployerAvailableEnergy(
    scope: Network,
    deployerAddress: string | undefined,
  ): Promise<number | null> {
    if (!deployerAddress) {
      return null;
    }

    try {
      const resources = await this.#tronHttpClient.getAccountResources(
        scope,
        deployerAddress,
      );

      // Available energy = EnergyLimit - EnergyUsed
      const energyLimit = resources.EnergyLimit ?? 0;
      const energyUsed = resources.EnergyUsed ?? 0;
      const availableEnergy = Math.max(0, energyLimit - energyUsed);

      this.#logger.log(
        {
          deployerAddress,
          energyLimit,
          energyUsed,
          availableEnergy,
        },
        'Fetched deployer available energy',
      );

      return availableEnergy;
    } catch (error) {
      await this.#snapClient.trackError(error as Error);
      this.#logger.error(
        { error, deployerAddress },
        'Failed to fetch deployer energy',
      );
      return null;
    }
  }

  /**
   * Estimate energy consumption for contract calls of type TriggerSmartContract.
   * Uses direct TronGrid API call for accurate energy estimation.
   * Accounts for energy sharing mechanism at the contract level.
   * Based on TIP-544: https://github.com/tronprotocol/tips/blob/master/tip-544.md
   *
   * @param scope - The network scope for the contract
   * @param contract - The contract object from the transaction
   * @param feeLimit - Optional fee limit in SUN to use for fallback calculation
   * @returns Promise<number> - The estimated energy the USER will pay (after deployer subsidy)
   */
  async #estimateTriggerSmartContractEnergy(
    scope: Network,
    // TODO: Replace `any` with type
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    contract: any,
    feeLimit?: number,
  ): Promise<number> {
    try {
      const {
        data,
        owner_address: ownerAddress,
        contract_address: contractAddress,
        call_value: callValue,
        token_id: tokenId,
        call_token_id: callTokenId,
        call_token_value: callTokenValue,
      } = contract.parameter.value;

      if (!data) {
        this.#logger.warn('No data field found in contract, using fallback');
        throw new Error('No data field found in contract');
      }

      this.#logger.log(
        {
          contractAddress,
          ownerAddress,
          callValue,
          tokenId,
          callTokenId,
          callTokenValue,
        },
        `Estimating energy`,
      );

      // Fetch contract info and energy estimation in parallel
      const [result, contractInfo] = await Promise.all([
        this.#tronHttpClient.triggerConstantContract(scope, {
          /**
           * These addresses are in hex format. If they weren't we would need to
           * pass `visible: true` to the request.
           */
          owner_address: ownerAddress,
          contract_address: contractAddress,
          data,
          call_value: callValue,
          token_id: tokenId,
          call_token_id: callTokenId,
          call_token_value: callTokenValue,
        }),
        // Graceful fallback: if getContract fails, contractInfo will be null
        this.#tronHttpClient
          .getContract(scope, contractAddress)
          .catch(async (error) => {
            await this.#snapClient.trackError(error as Error);
            this.#logger.error(
              'Failed to fetch contract info for energy sharing, assuming user pays all',
            );
            return null;
          }),
      ]);

      /**
       * If the transaction simulation failed, we use the fallback energy estimate.
       */
      if (result.transaction.ret[0]?.ret === 'FAILED') {
        throw new Error('Simulation yields failed result');
      }

      if ('energy_used' in result) {
        const totalEnergy = result.energy_used;

        // Fetch deployer's available energy
        const deployerAvailableEnergy = await this.#getDeployerAvailableEnergy(
          scope,
          contractInfo?.origin_address,
        );

        // Calculate user's portion based on energy sharing
        const { userEnergy } = this.#calculateEnergySharing(
          totalEnergy,
          contractInfo,
          deployerAvailableEnergy,
        );

        this.#logger.log(
          {
            data: data.slice(0, 8),
            totalEnergy,
            userEnergy,
            energyPenalty: result.energy_penalty,
            hasEnergySharing: contractInfo !== null,
            deployerAvailableEnergy,
          },
          `Energy estimate for ${data.slice(0, 8)}: user pays ${userEnergy} of ${totalEnergy} units`,
        );

        return userEnergy;
      }

      this.#logger.warn('No energy_used in result, using fallback');
      return this.#getFallbackEnergy(scope, feeLimit);
    } catch (error) {
      await this.#snapClient.trackError(error as Error);
      this.#logger.error(
        { error },
        'Failed to estimate smart contract energy, using fallback',
      );
      return this.#getFallbackEnergy(scope, feeLimit);
    }
  }

  /**
   * Collect TRX and TRC-10 transfers that can activate a recipient.
   *
   * @param transaction - The transaction to inspect.
   * @returns Transfer legs with owner and recipient addresses.
   */
  #getActivationTransfers(transaction: Transaction): ActivationTransfer[] {
    const contracts = transaction.raw_data.contract;
    if (!contracts || contracts.length === 0) {
      return [];
    }

    const transfers: ActivationTransfer[] = [];

    for (const contract of contracts) {
      const contractType = contract.type as string;
      if (
        contractType !== 'TransferContract' &&
        contractType !== 'TransferAssetContract'
      ) {
        continue;
      }

      const {
        amount,
        to_address: toAddress,
        owner_address: ownerAddress,
      } = contract.parameter.value as {
        amount: number;
        to_address: string;
        owner_address: string;
      };

      if (amount > 0 && toAddress) {
        transfers.push({ toAddress, ownerAddress });
      }
    }

    return transfers;
  }

  /**
   * Convert a hex or Base58 TRON address to Base58 for FullNode APIs that
   * use `visible: true`.
   *
   * @param address - Hex (`41…`) or Base58 (`T…`) address.
   * @returns Base58 address, or the original string if conversion fails.
   */
  #toBase58Address(address: string): string {
    if (address.startsWith('T')) {
      return address;
    }

    try {
      return TronWeb.address.fromHex(address);
    } catch {
      return address;
    }
  }

  /**
   * Sender staked Bandwidth remaining (`NetLimit - NetUsed`). Daily free
   * Bandwidth cannot pay for account activation.
   *
   * @param scope - Network scope.
   * @param ownerAddress - Transaction owner (hex or Base58).
   * @returns Staked Bandwidth remaining, or 0 if the fetch fails.
   */
  async #getSenderStakedBandwidth(
    scope: Network,
    ownerAddress: string | undefined,
  ): Promise<BigNumber> {
    if (!ownerAddress) {
      return ZERO;
    }

    try {
      const resources = await this.#tronHttpClient.getAccountResources(
        scope,
        this.#toBase58Address(ownerAddress),
      );
      const netLimit = resources.NetLimit ?? 0;
      const netUsed = resources.NetUsed ?? 0;
      return BigNumber.max(0, netLimit - netUsed);
    } catch (error) {
      await this.#snapClient.trackError(error as Error);
      this.#logger.error(
        { error, ownerAddress },
        'Failed to fetch sender staked Bandwidth for account activation',
      );
      return ZERO;
    }
  }

  /**
   * Available Energy and Bandwidth for the transaction owner.
   *
   * Used when callers do not supply them. A failed read fails closed to zero
   * so the fee is estimated worst-case rather than acting on stale resources.
   *
   * @param scope - Network scope.
   * @param transaction - The transaction whose owner resources are needed.
   * @returns Available Energy and Bandwidth.
   */
  async #getAvailableResources(
    scope: Network,
    transaction: Transaction,
  ): Promise<{ energy: BigNumber; bandwidth: BigNumber }> {
    const ownerAddress = this.#getTransactionOwnerAddress(transaction);

    if (!ownerAddress) {
      return { energy: ZERO, bandwidth: ZERO };
    }

    try {
      const resources = await this.#tronHttpClient.getAccountResources(
        scope,
        this.#toBase58Address(ownerAddress),
      );

      const energyLimit = resources.EnergyLimit ?? 0;
      const energyUsed = resources.EnergyUsed ?? 0;
      const bandwidthLimit =
        (resources.freeNetLimit ?? 0) + (resources.NetLimit ?? 0);
      const bandwidthUsed =
        (resources.freeNetUsed ?? 0) + (resources.NetUsed ?? 0);

      return {
        energy: BigNumber.max(0, energyLimit - energyUsed),
        bandwidth: BigNumber.max(0, bandwidthLimit - bandwidthUsed),
      };
    } catch (error) {
      await this.#snapClient.trackError(error as Error);
      this.#logger.error(
        { error, ownerAddress },
        'Failed to fetch account resources; estimating fees worst-case',
      );
      return { energy: ZERO, bandwidth: ZERO };
    }
  }

  /**
   * The transaction owner address (hex or Base58), when present.
   *
   * @param transaction - The transaction to inspect.
   * @returns The owner address, if the transaction has one.
   */
  #getTransactionOwnerAddress(transaction: Transaction): string | undefined {
    const value = transaction.raw_data?.contract?.[0]?.parameter?.value as
      | { owner_address?: string }
      | undefined;

    return value?.owner_address;
  }

  /**
   * Assess whether this transaction activates any new accounts.
   *
   * Native TRX and TRC-10 transfers to never-funded addresses create the
   * recipient on-chain.
   *
   * @see https://developers.tron.network/docs/account#activating-an-account
   * @param options - Scope and transaction.
   * @param options.scope - The network scope to check.
   * @param options.transaction - The transaction that may activate recipients.
   * @returns Whether an unactivated recipient exists and the sender address.
   */
  async #assessAccountActivation({
    scope,
    transaction,
  }: {
    scope: Network;
    transaction: Transaction;
  }): Promise<ActivationAssessment> {
    const transfers = this.#getActivationTransfers(transaction);
    if (transfers.length === 0) {
      return { isActivatingAccount: false, ownerAddress: undefined };
    }

    const activationResults = await Promise.all(
      transfers.map(async ({ toAddress, ownerAddress }) => {
        const isActivated = await this.#isAccountActivated(scope, toAddress);
        return { toAddress, ownerAddress, isActivated };
      }),
    );

    const unactivated = activationResults.filter(
      ({ toAddress, isActivated }) => {
        if (!isActivated) {
          this.#logger.log(
            `Account ${toAddress} is not activated, activation fee required`,
          );
          return true;
        }
        return false;
      },
    );

    return {
      isActivatingAccount: unactivated.length > 0,
      ownerAddress: unactivated[0]?.ownerAddress,
    };
  }

  /**
   * Chain-parameter values used to price account activation.
   *
   * Create-account Bandwidth = `getCreateAccountFee` / `getTransactionFee`
   * (100,000 sun / 1,000 sun per byte = 100 Bandwidth on mainnet).
   *
   * @param chainParameters - Live or cached chain parameters.
   * @returns Activation burn, Bandwidth-shortfall burn, and Bandwidth quota.
   */
  #getActivationFeeParams(chainParameters: ChainParameter[]): {
    activationFeeTrx: BigNumber;
    createAccountFeeTrx: BigNumber;
    createAccountBandwidth: BigNumber;
  } {
    const createNewAccountFeeSun =
      chainParameters.find(
        (param) => param.key === 'getCreateNewAccountFeeInSystemContract',
      )?.value ?? FALLBACK_CREATE_NEW_ACCOUNT_FEE_SUN;
    const createAccountFeeSun =
      chainParameters.find((param) => param.key === 'getCreateAccountFee')
        ?.value ?? FALLBACK_CREATE_ACCOUNT_FEE_SUN;
    const transactionFeeSun =
      chainParameters.find((param) => param.key === 'getTransactionFee')
        ?.value ?? FALLBACK_GET_TRANSACTION_FEE_SUN;

    const bandwidthQuota =
      transactionFeeSun > 0
        ? BigNumber(createAccountFeeSun).dividedToIntegerBy(transactionFeeSun)
        : BigNumber(createAccountFeeSun).dividedToIntegerBy(
            FALLBACK_GET_TRANSACTION_FEE_SUN,
          );

    return {
      activationFeeTrx: BigNumber(createNewAccountFeeSun).div(SUN_IN_TRX),
      createAccountFeeTrx: BigNumber(createAccountFeeSun).div(SUN_IN_TRX),
      createAccountBandwidth: bandwidthQuota,
    };
  }

  /**
   * Activation cost for a recipient that is known, or assumed, to be inactive.
   *
   * The account-creation burn always applies. The create-account Bandwidth
   * quota is either consumed from the sender's staked Bandwidth, or replaced
   * by the `getCreateAccountFee` burn when there is not enough of it. Free
   * daily Bandwidth cannot pay for activation.
   *
   * @param options - The activation context.
   * @param options.scope - The network scope to resolve chain parameters for.
   * @param options.isActivated - Whether the recipient already exists on-chain.
   * @param options.senderAddress - The transaction owner (hex or Base58).
   * @returns The TRX fee and Bandwidth consumed by activation.
   */
  async #calculateActivationFee({
    scope,
    isActivated,
    senderAddress,
  }: {
    scope: Network;
    isActivated: boolean;
    senderAddress: string | undefined;
  }): Promise<AccountActivationFee> {
    if (isActivated) {
      return { trxFee: ZERO, bandwidthNeeded: ZERO };
    }

    const { activationFeeTrx, createAccountFeeTrx, createAccountBandwidth } =
      this.#getActivationFeeParams(await this.#getChainParameters(scope));

    const stakedBandwidth = await this.#getSenderStakedBandwidth(
      scope,
      senderAddress,
    );

    if (stakedBandwidth.isGreaterThanOrEqualTo(createAccountBandwidth)) {
      return {
        trxFee: activationFeeTrx,
        bandwidthNeeded: createAccountBandwidth,
      };
    }

    return {
      trxFee: activationFeeTrx.plus(createAccountFeeTrx),
      bandwidthNeeded: ZERO,
    };
  }

  /**
   * Account activation fee for a send.
   *
   * Omitting `toAddress` means the destination is not known yet, so the
   * recipient is conservatively assumed to be inactive.
   *
   * @param options - The activation context.
   * @param options.scope - The network scope to resolve chain parameters for.
   * @param options.toAddress - The recipient address, if known.
   * @param options.senderAddress - The transaction owner (hex or Base58).
   * @returns The TRX fee and Bandwidth consumed by activation.
   */
  async getAccountActivationFee({
    scope,
    toAddress,
    senderAddress,
  }: {
    scope: Network;
    toAddress: string | undefined;
    senderAddress: string | undefined;
  }): Promise<AccountActivationFee> {
    const isActivated =
      toAddress !== undefined &&
      (await this.#isAccountActivated(scope, toAddress));

    return this.#calculateActivationFee({
      scope,
      isActivated,
      senderAddress,
    });
  }

  /**
   * Calculate memo/note fee for the transaction.
   * Per Tron protocol, adding a memo/note incurs a flat 1 TRX fee.
   * The memo is stored in `raw_data.data` at the transaction level,
   * distinct from the contract-level `data` field used for smart contract calls.
   *
   * @see https://developers.tron.network/docs/tron-protocol-transaction
   * @param transaction - The transaction to check for a memo
   * @returns BigNumber - The memo fee in TRX (1 TRX if memo present, 0 otherwise)
   */
  #memoFee(transaction: Transaction): BigNumber {
    const rawData = transaction.raw_data as Record<string, unknown>;
    const memo = rawData.data as string | undefined;
    if (memo && memo.length > 0) {
      this.#logger.log('Transaction contains memo, adding 1 TRX memo fee');
      return MEMO_FEE_TRX;
    }
    return ZERO;
  }

  /**
   * Calculate the irreversible account-upgrade burn for WitnessCreateContract.
   *
   * Registering as a Super Representative candidate burns
   * `getAccountUpgradeCost` TRX (default 9,999). This is a protocol-level debit
   * separate from bandwidth/energy, and must be disclosed before signing.
   *
   * @see https://developers.tron.network/docs/super-representatives
   * @param options - The options object
   * @param options.scope - The network scope to resolve chain parameters for
   * @param options.transaction - The transaction to inspect
   * @returns Promise<BigNumber> - The upgrade burn fee in TRX (0 if not WitnessCreate)
   */
  async #accountUpgradeFee({
    scope,
    transaction,
  }: {
    scope: Network;
    transaction: Transaction;
  }): Promise<BigNumber> {
    const contracts = transaction.raw_data.contract;

    if (!contracts || contracts.length === 0) {
      return ZERO;
    }

    const hasWitnessCreate = contracts.some(
      (contract) => (contract.type as string) === 'WitnessCreateContract',
    );

    if (!hasWitnessCreate) {
      return ZERO;
    }

    let upgradeCostSun = FALLBACK_ACCOUNT_UPGRADE_COST_SUN;

    try {
      const chainParameters = await this.#getChainParameters(scope);
      upgradeCostSun =
        chainParameters.find((param) => param.key === 'getAccountUpgradeCost')
          ?.value ?? FALLBACK_ACCOUNT_UPGRADE_COST_SUN;
    } catch (error) {
      // Still disclose the default burn when chain parameters are unavailable.
      this.#logger.warn(
        { error },
        'Failed to fetch account upgrade cost, using fallback 9999 TRX',
      );
    }

    const upgradeCostTrx = BigNumber(upgradeCostSun).div(SUN_IN_TRX);

    this.#logger.log(
      `WitnessCreateContract detected, adding ${upgradeCostTrx.toString()} TRX account upgrade fee`,
    );

    return upgradeCostTrx;
  }

  /**
   * Calculate complete fee breakdown for a TRON transaction.
   * Supports both signed and unsigned transactions.
   * Handles both free resource consumption and TRX costs for overages.
   *
   * @param params - The parameters for the fee calculation
   * @param params.scope - The network scope for the transaction
   * @param params.transaction - The transaction (signed or unsigned)
   * @param params.availableEnergy - Available energy for the transaction owner.
   * Fetched from the chain when omitted.
   * @param params.availableBandwidth - Available bandwidth for the transaction
   * owner. Fetched from the chain when omitted.
   * @param params.feeLimit - Optional fee limit in SUN to use for fallback energy calculation
   * @param params.skipAccountActivation - Skip recipient activation assessment.
   * Use for quote-only probes whose recipient is not the real destination; the
   * caller adds the activation reserve itself.
   * @returns Promise<ComputeFeeResult> - Complete fee breakdown
   */
  async computeFee({
    scope,
    transaction,
    availableEnergy,
    availableBandwidth,
    feeLimit,
    skipAccountActivation = false,
  }: {
    scope: Network;
    transaction: Transaction;
    availableEnergy?: BigNumber;
    availableBandwidth?: BigNumber;
    feeLimit?: number;
    skipAccountActivation?: boolean;
  }): Promise<ComputeFeeResult> {
    this.#logger.log(
      'Calculating fee for transaction ',
      JSON.stringify(transaction),
    );

    const fetchedResources =
      availableEnergy === undefined || availableBandwidth === undefined
        ? await this.#getAvailableResources(scope, transaction)
        : undefined;
    const energy = availableEnergy ?? fetchedResources?.energy ?? ZERO;
    const bandwidth = availableBandwidth ?? fetchedResources?.bandwidth ?? ZERO;

    // resources the transaction is expected to consume
    const energyNeeded = await this.#calculateEnergy(
      scope,
      transaction,
      feeLimit,
    );

    const activation = skipAccountActivation
      ? { isActivatingAccount: false, ownerAddress: undefined }
      : await this.#assessAccountActivation({
          scope,
          transaction,
        });

    /**
     * Calculate the total TRX cost from all sources...
     */
    let totalTrxCost = ZERO;

    let bandwidthNeeded: BigNumber;
    let bandwidthToPayInTRX = ZERO;

    if (activation.isActivatingAccount) {
      const activationFee = await this.#calculateActivationFee({
        scope,
        isActivated: false,
        senderAddress: activation.ownerAddress,
      });

      bandwidthNeeded = activationFee.bandwidthNeeded;
      totalTrxCost = totalTrxCost.plus(activationFee.trxFee);
    } else {
      bandwidthNeeded = this.#calculateBandwidth(transaction);
      const hasEnoughBandwidth =
        bandwidth.isGreaterThanOrEqualTo(bandwidthNeeded);
      bandwidthToPayInTRX = hasEnoughBandwidth ? ZERO : bandwidthNeeded;
    }

    const energyToPayInTRX = BigNumber.max(energyNeeded.minus(energy), ZERO);

    /**
     * First, overages in bandwidth and energy
     */
    if (
      bandwidthToPayInTRX.isGreaterThan(0) ||
      energyToPayInTRX.isGreaterThan(0)
    ) {
      const chainParameters = await this.#getChainParameters(scope);

      const bandwidthCost =
        chainParameters.find((param) => param.key === 'getTransactionFee')
          ?.value ?? FALLBACK_GET_TRANSACTION_FEE_SUN;
      const energyCost =
        chainParameters.find((param) => param.key === 'getEnergyFee')?.value ??
        FALLBACK_GET_ENERGY_FEE_SUN;

      // Calculate TRX cost for bandwidth and energy that needs to be paid
      const bandwidthCostTRX = bandwidthToPayInTRX
        .multipliedBy(bandwidthCost)
        .div(SUN_IN_TRX); // Convert SUN to TRX
      const energyCostTRX = energyToPayInTRX
        .multipliedBy(energyCost)
        .div(SUN_IN_TRX); // Convert SUN to TRX

      totalTrxCost = totalTrxCost.plus(bandwidthCostTRX).plus(energyCostTRX);
    }

    /**
     * Second, memo/note fee
     */
    const memoFee = this.#memoFee(transaction);

    if (memoFee.isGreaterThan(0)) {
      totalTrxCost = totalTrxCost.plus(memoFee);
    }

    /**
     * Third, WitnessCreateContract account-upgrade burn (default 9,999 TRX)
     */
    const accountUpgradeFee = await this.#accountUpgradeFee({
      scope,
      transaction,
    });

    if (accountUpgradeFee.isGreaterThan(0)) {
      totalTrxCost = totalTrxCost.plus(accountUpgradeFee);
    }

    /**
     * Build the fees array - TRX MUST always be first element, even if 0
     */
    const fees: ComputeFeeResult['fees'] = [
      {
        type: FeeType.Base,
        asset: {
          unit: Networks[scope].nativeToken.symbol,
          type: Networks[scope].nativeToken.id,
          amount: Number(totalTrxCost.toFixed(6)).toString(),
          fungible: true as const,
        },
      },
    ];

    return {
      fees,
      // Energy and Bandwidth are reported regardless of whether they are
      // covered by staked resources or paid for in TRX.
      resources: {
        energy: energyNeeded.toString(),
        bandwidth: bandwidthNeeded.toString(),
      },
    };
  }
}
