import { sha256 } from '@metamask/cryptography/sha';
import {
  getScanOptions,
  getTransactionSecurityProperties,
} from '@metamask/snap-networks-utils';
import type { ExtendedKeyringAccount } from '@metamask/snap-networks-utils';
import { assert } from '@metamask/superstruct';
import { bytesToHex, hexToBytes } from '@metamask/utils';
import { BigNumber } from 'bignumber.js';
import type { Types as TronwebTypes } from 'tronweb';

import { isContractTypeSupported } from '../../../../clients/security-alerts-api/utils';
import { Network, Networks, ZERO } from '../../../../constants';
import snapContext from '../../../../context';
import { BackgroundEventMethod } from '../../../../handlers/cronjob/cronjob';
import { EXPIRED_TRANSACTION_SCAN } from '../../../../services/transaction-scan/buildExpiredScanResult';
import { TRX_IMAGE_SVG } from '../../../../static/tron-logo';
import { FetchStatus } from '../../../../types/snap';
import { sunToTrx, toRawAmount } from '../../../../utils/conversion';
import logger from '../../../../utils/logger';
import { SignTransactionRequestStruct } from '../../../../validation/structs';
import type { TronWalletKeyringRequest } from '../../../../validation/structs';
import { getTransactionTrxValue } from '../../../../validation/transaction';
import { withFeeIcons } from '../../utils/withFeeIcons';
import { ConfirmSignTransaction } from './ConfirmSignTransaction';
import { CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME } from './types';
import type {
  ConfirmSignTransactionContext,
  ConfirmSignTransactionResult,
} from './types';

export const DEFAULT_CONTEXT: ConfirmSignTransactionContext = {
  scope: Network.Mainnet,
  account: null,
  transaction: {
    rawDataHex: '',
    type: '',
  },
  origin: '',
  networkImage: TRX_IMAGE_SVG,
  scan: null,
  scanFetchStatus: FetchStatus.Initial,
  tokenPrices: {},
  tokenPricesFetchStatus: FetchStatus.Initial,
  fees: [],
  resources: { energy: '0', bandwidth: '0' },
  feesFetchStatus: FetchStatus.Initial,
  isInsufficientBalance: false,
  preferences: {
    locale: 'en',
    currency: 'usd',
    hideBalances: false,
    useSecurityAlerts: true,
    useExternalPricingData: true,
    simulateOnChainActions: true,
    useTokenDetection: true,
    batchCheckBalances: true,
    displayNftMedia: false,
    useNftDetection: false,
  },
};

/**
 * Renders the confirmation dialog for a sign transaction request.
 *
 * @param request - The keyring request to confirm.
 * @param account - The account that the request is for.
 * @param rawData - The raw data of the transaction.
 * @returns The dialog result and the security properties of the scan shown.
 */
export async function render(
  request: TronWalletKeyringRequest,
  account: ExtendedKeyringAccount,
  rawData: TronwebTypes.Transaction['raw_data'],
): Promise<ConfirmSignTransactionResult> {
  const { snapClient, transactionScanService } = snapContext;
  assert(request.request.params, SignTransactionRequestStruct);

  const {
    request: {
      params: { transaction },
    },
    scope,
    origin,
  } = request;

  // Build initial context
  const context: ConfirmSignTransactionContext = {
    ...DEFAULT_CONTEXT,
    scope,
    account,
    transaction,
    origin: origin ?? 'Unknown',
    scanFetchStatus: FetchStatus.Loading, // Start as Loading (first fetch) not Fetching
    tokenPricesFetchStatus: FetchStatus.Initial,
    feesFetchStatus: FetchStatus.Initial,
  };

  const { assetsService, feeCalculatorService, priceApiClient } = snapContext;

  // Parallelize: Get preferences + Fetch the native asset balance
  const [preferences, nativeTokenAsset] = await Promise.all([
    snapClient.getPreferences().catch(() => DEFAULT_CONTEXT.preferences),
    // A missing native asset (e.g. on a fresh, unfunded account) must not
    // break rendering: fall back to no asset, which is treated as a zero
    // balance when checking for insufficient funds below.
    assetsService
      .getAccountAssetByID(account.id, Networks[scope].nativeToken.id)
      .catch(() => null),
  ]);

  context.preferences = preferences;

  const { useSecurityAlerts, simulateOnChainActions, useExternalPricingData } =
    context.preferences;

  // Calculate fees
  try {
    // Build transaction object from raw data
    const txID = bytesToHex(
      await sha256(hexToBytes(transaction.rawDataHex)),
    ).slice(2);

    const transactionObj: TronwebTypes.Transaction = {
      visible: true,
      txID,

      raw_data: rawData,

      raw_data_hex: transaction.rawDataHex,
    };

    const { fees: feeWithoutIcons, resources } =
      await feeCalculatorService.computeFee({
        scope,
        transaction: transactionObj,
      });

    const fees = withFeeIcons(feeWithoutIcons);

    // Fetch prices if enabled
    const tokenPrices = useExternalPricingData
      ? await priceApiClient
          .getMultipleSpotPrices(
            [`${scope}/slip44:195`],
            context.preferences.currency,
          )
          .catch(() => ({}))
      : {};

    context.fees = fees;
    context.resources = resources;
    context.feesFetchStatus = FetchStatus.Fetched;
    const trxFee = new BigNumber(
      fees.find((fee) => fee.asset.type === Networks[scope].nativeToken.id)
        ?.asset.amount ?? '0',
    );
    const trxBalance = nativeTokenAsset
      ? sunToTrx(
          toRawAmount(
            nativeTokenAsset.balance.amount,
            nativeTokenAsset.metadata.decimals,
          ),
        )
      : ZERO;
    context.isInsufficientBalance = getTransactionTrxValue(rawData)
      .plus(trxFee)
      .isGreaterThan(trxBalance);
    context.tokenPrices = tokenPrices;
    context.tokenPricesFetchStatus = FetchStatus.Fetched;
  } catch {
    context.fees = [];
    context.feesFetchStatus = FetchStatus.Error;
    context.isInsufficientBalance = false;
    context.tokenPrices = {};
    context.tokenPricesFetchStatus = FetchStatus.Error;
  }

  const securityScanEnabled =
    Boolean(transactionScanService) &&
    (useSecurityAlerts || simulateOnChainActions);

  const checkTransactionExpiration = async (): Promise<boolean> => {
    try {
      return await snapContext.transactionExpirationRefresherService.isTransactionExpired(
        {
          scope,
          rawData,
        },
      );
    } catch (error) {
      logger.error('Error checking transaction expiration:', error);
      await snapClient.trackError(error as Error);
      return false;
    }
  };

  if (!securityScanEnabled) {
    // Check local validity before exposing an enabled Confirm button when
    // scans are disabled. Expiry remains independent of scan preferences.
    const isExpired = await checkTransactionExpiration();
    context.scan = isExpired ? EXPIRED_TRANSACTION_SCAN : null;
    context.scanFetchStatus = FetchStatus.Fetched;
  }

  // Create the initial interface, waiting for a scan only when enabled.
  const id = await snapClient.createInterface(
    <ConfirmSignTransaction context={context} />,
    context,
  );

  const dialogPromise = snapClient.showDialog(id);

  // Store the interface ID so the cron refresh can find this dialog.
  const storeIdPromise = snapContext.state.setKey(
    `mapInterfaceNameToId.${CONFIRM_SIGN_TRANSACTION_INTERFACE_NAME}`,
    id,
  );

  try {
    let { scan } = context;

    if (securityScanEnabled) {
      const options = getScanOptions({
        simulateOnChainActions,
        useSecurityAlerts,
      });

      try {
        scan = await transactionScanService.scanTransaction({
          accountAddress: account.address,
          transactionRawData: rawData,
          origin,
          scope,
          options,
        });
      } catch {
        scan = null;
      }
    }

    // Preserve the security verdict while replacing the simulation result.
    if (securityScanEnabled && (await checkTransactionExpiration())) {
      scan = {
        ...EXPIRED_TRANSACTION_SCAN,
        validation: scan?.validation ?? { type: 'Error', reason: null },
      };
    }

    context.scan = scan;
    if (scan) {
      context.scanFetchStatus = FetchStatus.Fetched;
    } else if (securityScanEnabled) {
      context.scanFetchStatus = FetchStatus.Error;
    } else {
      context.scanFetchStatus = FetchStatus.Fetched;
    }

    await storeIdPromise;

    await snapClient.updateInterface(
      id,
      <ConfirmSignTransaction context={context} />,
      context,
    );
  } catch {
    context.scan = null;
    context.scanFetchStatus = FetchStatus.Error;

    await storeIdPromise;

    await snapClient.updateInterface(
      id,
      <ConfirmSignTransaction context={context} />,
      context,
    );
  }

  // Re-scan periodically so the expiry banner appears live as the transaction
  // ages past its TAPOS validity window, regardless of security preferences.
  // Scheduling is best-effort and isolated from the scan result: a failure here
  // must not wipe out a valid scan or flip the UI into a scan error state — the
  // user can still act on the current result, only live refreshes are skipped.
  try {
    await snapClient.scheduleBackgroundEvent({
      method: BackgroundEventMethod.RefreshSignTransaction,
      duration: 'PT20S',
    });
  } catch (error) {
    logger.error('Error scheduling background refresh event:', error);
    await snapClient.trackError(error as Error);
    // Best-effort: live expiry refreshes won't run, but the rendered result
    // stays intact.
  }

  const result = await dialogPromise;

  const validationRequested = securityScanEnabled && useSecurityAlerts;

  // Without validation, or for a contract type the scan service skips, no
  // response is stored, so there is no security data to report.
  const securityProperties =
    validationRequested && isContractTypeSupported(rawData)
      ? getTransactionSecurityProperties(context.scan)
      : undefined;

  return {
    result,
    context: {
      securityProperties,
    },
  };
}
