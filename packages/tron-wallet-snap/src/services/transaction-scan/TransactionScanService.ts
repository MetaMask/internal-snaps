import type {
  ExtendedKeyringAccount,
  SecurityAlertsScanOption,
} from '@metamask/snap-networks-utils';
import {
  BaseTransactionScanService,
  DEFAULT_METAMASK_ORIGIN,
} from '@metamask/snap-networks-utils';
import { assert, is } from '@metamask/superstruct';
import { BigNumber } from 'bignumber.js';
import type { Types as TronwebTypes } from 'tronweb';

import type {
  AssetChange,
  AssetDiff,
  SecurityAlertSimulationValidationResponse,
  TronScanRequestBody,
} from '../../clients/security-alerts-api/structs';
import {
  Erc1155AssetChangeStruct,
  Erc721AssetChangeStruct,
  SecurityAlertResponseStruct,
  SecurityAlertRequestStruct,
} from '../../clients/security-alerts-api/structs';
import type { SecurityAlertsMetadata } from '../../clients/security-alerts-api/types';
import {
  extractScanParametersFromTransactionData,
  isContractTypeSupported,
} from '../../clients/security-alerts-api/utils';
import type { Network } from '../../constants';
import { isTransactionWellFormed } from '../../validation/transaction';
import type {
  TransactionScanAssetChange,
  TransactionScanError,
  TransactionScanResult,
} from './types';
import { SimulationStatus } from './types';

export class TransactionScanService extends BaseTransactionScanService {
  /**
   * Scans a Tron transaction for security issues.
   *
   * @param params - The parameters for the function.
   * @param params.accountAddress - The address of the account.
   * @param params.transactionRawData - The raw data of the transaction.
   * @param params.origin - The origin of the transaction.
   * @param params.scope - The network scope.
   * @param params.options - The options for the scan (simulation, validation).
   * @param params.account - The account for analytics tracking.
   * @returns The result of the scan, or null if the scan failed.
   */
  async scanTransaction({
    accountAddress,
    transactionRawData,
    origin,
    scope,
    options = ['simulation', 'validation'],
    account,
  }: {
    accountAddress: string;
    transactionRawData: TronwebTypes.Transaction['raw_data'];
    origin: string;
    scope: Network;
    options?: SecurityAlertsScanOption[];
    account?: ExtendedKeyringAccount;
  }): Promise<TransactionScanResult | null> {
    if (!isTransactionWellFormed(transactionRawData)) {
      this.logger.warn(
        'Malformed transaction: Tron transactions must contain exactly one contract',
      );

      return {
        status: 'ERROR',
        estimatedChanges: { assets: [] },
        validation: { type: null, reason: null },
        error: {
          type: 'MALFORMED_TRANSACTION',
          code: null,
          message: 'Tron transactions must contain exactly one contract entry.',
        },
        validationError: null,
        simulationStatus: SimulationStatus.Failed,
      };
    }

    if (!isContractTypeSupported(transactionRawData)) {
      this.logger.info(
        'Transaction contract type is not supported for simulation, skipping scan',
      );

      return {
        status: 'SUCCESS',
        estimatedChanges: { assets: [] },
        validation: { type: null, reason: null },
        error: null,
        validationError: null,
        simulationStatus: SimulationStatus.Skipped,
      };
    }

    try {
      this.logger.info('Scanning Tron transaction with Security Alerts API');

      const scanParameters =
        extractScanParametersFromTransactionData(transactionRawData);

      const requestBody = {
        account_address: accountAddress,
        metadata: this.#buildMetadata(origin),
        data: scanParameters,
        options,
      } satisfies TronScanRequestBody;

      assert(requestBody, SecurityAlertRequestStruct, 'Tron scan request body');

      const result: unknown =
        await this.securityAlertsApiClient.scanTransaction(requestBody);

      assert(result, SecurityAlertResponseStruct, 'Tron scan response body');

      if (options.includes('validation') && !result.validation) {
        throw new Error(
          `No validation scan results returned for scope ${scope} and origin ${origin}`,
        );
      }

      const scan = this.#mapScan(result, options);

      // Only a requested security validation is a security scan. A
      // simulation-only request must not be reported as one.
      if (options.includes('validation')) {
        await this.trackScanCompleted(
          { origin, scope, accountType: account?.type },
          scan,
        );
      }

      return scan;
    } catch (error) {
      this.logger.error(error);

      await this.trackError(error);

      if (options.includes('validation')) {
        await this.trackScanFailed({
          origin,
          scope,
          accountType: account?.type,
        });
      }

      return null;
    }
  }

  /**
   * Builds the scan request metadata for an origin.
   *
   * In-app transactions report the `metamask` pseudo-origin, which is not a
   * dapp URL; it is reported with the non-dApp marker so in-app scans are
   * not attributed to a dapp. DApp origins are reported as the dApp's URL.
   *
   * @param origin - The origin of the transaction.
   * @returns The scan request metadata.
   */
  #buildMetadata(origin: string): SecurityAlertsMetadata {
    return origin === DEFAULT_METAMASK_ORIGIN
      ? { non_dapp: true }
      : { domain: origin };
  }

  /**
   * Maps the raw API response to our internal scan result format.
   *
   * @param result - The raw API response.
   * @param options - The requested scan sections.
   * @returns The mapped scan result.
   */
  #mapScan(
    result: SecurityAlertSimulationValidationResponse,
    options: SecurityAlertsScanOption[],
  ): TransactionScanResult {
    const status = this.#resolveStatus(result);

    return {
      status,
      estimatedChanges: {
        assets: this.#mapAssetDiffs(
          result.simulation?.account_summary?.assets_diffs,
        ),
      },
      validation: {
        type: result.validation?.result_type ?? null,
        reason: result.validation?.reason ?? null,
        description: result.validation?.description ?? null,
      },
      error: this.#mapSimulationError(result.simulation),
      validationError: this.#mapValidationError(result, options),
      simulationStatus:
        status === 'ERROR'
          ? SimulationStatus.Failed
          : SimulationStatus.Completed,
    };
  }

  /**
   * Resolves the scan status from the API simulation status. Validation
   * failures are not reflected here: per the Blockaid schema the validation
   * `status` is always 'Success' (even in the validation-error variant),
   * and a failed validation is surfaced through `result_type` instead.
   *
   * @param result - The raw API response.
   * @returns The resolved scan status.
   */
  #resolveStatus(
    result: SecurityAlertSimulationValidationResponse,
  ): TransactionScanResult['status'] {
    return result.simulation?.status === 'Error' ||
      result.validation?.result_type === 'Error'
      ? 'ERROR'
      : 'SUCCESS';
  }

  /**
   * Maps raw asset diffs from the API into internal asset change representations.
   *
   * @param assetDiffs - The raw asset diffs from the simulation.
   * @returns The mapped asset changes.
   */
  #mapAssetDiffs(
    assetDiffs: AssetDiff[] | undefined,
  ): TransactionScanAssetChange[] {
    if (!assetDiffs) {
      return [];
    }

    return assetDiffs.flatMap((asset) => {
      const change = asset.in?.[0] ?? asset.out?.[0];

      return change && this.#isDisplayableChange(change)
        ? [this.#mapAssetDiff(asset, change)]
        : [];
    });
  }

  /**
   * Checks whether an asset change is displayable (value or token_id).
   *
   * @param change - The asset change to check.
   * @returns True if the asset change is displayable.
   */
  #isDisplayableChange(change: AssetChange): boolean {
    // NFT types (ERC721/ERC1155) use token_id instead of value
    return (
      is(change, Erc721AssetChangeStruct) ||
      is(change, Erc1155AssetChangeStruct) ||
      change.value !== undefined
    );
  }

  /**
   * Maps a single asset diff to our internal asset change format.
   *
   * @param asset - The asset diff to map.
   * @param change - The first change of the diff, as picked by
   * {@link #mapAssetDiffs}.
   * @returns The mapped asset change.
   */
  #mapAssetDiff(
    asset: AssetDiff,
    change: AssetChange,
  ): TransactionScanAssetChange {
    return {
      type: asset.in?.[0] ? ('in' as const) : ('out' as const),
      symbol: asset.asset.symbol ?? asset.asset_type,
      name: asset.asset.name ?? asset.asset_type,
      logo: asset.asset.logo_url ?? null,
      value: this.#computeDisplayValue(change, asset.asset.decimals),
      price: change.usd_price ?? null,
      assetType: asset.asset_type,
    };
  }

  /**
   * Computes the human-readable display value for an asset change.
   * Handles NFT types (ERC721/ERC1155) and fungible tokens differently.
   *
   * @param change - The asset change from the API.
   * @param decimals - The token decimals (for fungible tokens).
   * @returns The display value string.
   */
  #computeDisplayValue(
    change: AssetChange,
    decimals: number | undefined,
  ): string {
    if (is(change, Erc1155AssetChangeStruct)) {
      return change.value;
    }

    if (is(change, Erc721AssetChangeStruct)) {
      // NFT assets (ERC721): each token is a single unit
      return '1';
    }

    if (change.raw_value && decimals !== undefined) {
      return new BigNumber(change.raw_value)
        .dividedBy(new BigNumber(10).pow(decimals))
        .toFixed();
    }

    return '0';
  }

  /**
   * Maps a failed validation from the API response. A requested validation
   * that returned an `Error` result type is a validation error. It is kept
   * apart from the simulation error, which describes the transaction itself.
   *
   * @param result - The raw API response.
   * @param options - The requested scan sections.
   * @returns The mapped validation error, or null if the validation did not fail.
   */
  #mapValidationError(
    result: SecurityAlertSimulationValidationResponse,
    options: SecurityAlertsScanOption[],
  ): TransactionScanError | null {
    const { validation } = result;

    if (options.includes('validation') && validation?.result_type === 'Error') {
      return {
        type: 'validation',
        code: validation.reason ?? null,
        message: validation.description ?? null,
      };
    }

    return null;
  }

  /**
   * Maps simulation error information from the API response.
   *
   * @param simulation - The simulation result from the API.
   * @returns The mapped error, or null if no error.
   */
  #mapSimulationError(
    simulation: SecurityAlertSimulationValidationResponse['simulation'],
  ): TransactionScanError | null {
    if (!simulation) {
      return null;
    }

    if (!simulation.error && !simulation.error_details) {
      return null;
    }

    return {
      type: null,
      code: simulation.error_details?.code ?? null,
      message: simulation.error ?? null,
    };
  }
}
