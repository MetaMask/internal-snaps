import { FeeType } from '@metamask/keyring-api';
import { BigNumber } from 'bignumber.js';
import { Types as TronwebTypes } from 'tronweb';
import type { Mocked, Mock } from 'vitest';

import type { SnapClient } from '../../clients/snap/SnapClient';
import type { TriggerConstantContractResponse } from '../../clients/tron-http';
import type { TronHttpClient } from '../../clients/tron-http/TronHttpClient';
import {
  TrongridAccountNotFoundError,
  TrongridRateLimitError,
} from '../../clients/trongrid/errors';
import type { TrongridApiClient } from '../../clients/trongrid/TrongridApiClient';
import type { TronAccount } from '../../clients/trongrid/types';
import { Network, ZERO } from '../../constants';
import { mockLogger } from '../../utils/mockLogger';
import nativeTransferMock from '../transactions/mocks/trongrid/account-transactions/native-transfer.json';
import trc10TransferMock from '../transactions/mocks/trongrid/account-transactions/trc10-transfer.json';
import trc20TransferMock from '../transactions/mocks/trongrid/account-transactions/trc20-transfer.json';
import { FeeUnavailableError } from './errors';
import { FeeCalculatorService } from './FeeCalculatorService';

type Transaction = TronwebTypes.Transaction;
type TriggerConstantContractMockTransaction = Transaction & {
  ret: { ret: string }[];
};
type TriggerConstantContractMockResponse =
  | TriggerConstantContractResponse
  | (Omit<TriggerConstantContractResponse, 'transaction'> & {
      transaction: TriggerConstantContractMockTransaction;
    });

/**
 * The fee fixtures cover multiple transaction contract types, whereas the
 * constant-contract HTTP endpoint returns a smart-contract transaction. The
 * mocked response only needs the common transaction fields consumed by the
 * fee calculator.
 *
 * @param transaction - The transaction fixture to mark as successful.
 * @returns The transaction fixture with a successful result entry.
 */
const createSuccessfulConstantContractTransaction = (
  transaction: Transaction,
): TriggerConstantContractMockTransaction => ({
  ...transaction,
  ret: [{ ret: 'SUCCESS' }],
});

// Helper to get transaction examples in the expected format
const getTransactionExample = (
  type: 'native' | 'trc10' | 'trc20',
): Transaction => {
  let mockData;
  switch (type) {
    case 'native':
      mockData = nativeTransferMock;
      break;
    case 'trc10':
      mockData = trc10TransferMock;
      break;
    case 'trc20':
      mockData = trc20TransferMock;
      break;
    default:
      // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
      throw new Error(`Unknown transaction type: ${type}`);
  }

  // Extract the transaction structure that matches the expected Transaction type
  return {
    visible: false,
    txID: mockData.txID,
    raw_data_hex: mockData.raw_data_hex,
    raw_data: mockData.raw_data,
  } as Transaction;
};

// Helper to create a large transaction by modifying the TRC20 example
const createLargeTransaction = (dataLength = 2000): Transaction => {
  const baseTransaction = getTransactionExample('trc20');
  // Modify the data field to be much larger to simulate bandwidth issues
  const largeData = 'b'.repeat(dataLength);

  const contract = baseTransaction.raw_data.contract[0];

  if (!contract) {
    throw new Error('Expected the TRC20 fixture to contain a contract.');
  }

  return {
    ...baseTransaction,
    raw_data: {
      ...baseTransaction.raw_data,
      contract: [
        {
          ...contract,
          parameter: {
            ...contract?.parameter,
            value: {
              ...contract?.parameter.value,
              data: largeData,
            } as TronwebTypes.TriggerSmartContract,
          },
        },
      ],
    },
  };
};

type MockTrongridApiClient = Mocked<
  Pick<
    TrongridApiClient,
    | 'getChainParameters'
    | 'getAccountInfoByAddress'
    | 'peekCachedChainParameters'
  >
>;

type MockTronHttpClient = Mocked<
  Pick<TronHttpClient, 'getContract' | 'getAccountResources'>
> & {
  triggerConstantContract: Mock<
    () => Promise<TriggerConstantContractMockResponse>
  >;
};

type WithFeeCalculatorServiceCallback<ReturnValue> = (payload: {
  feeCalculatorService: FeeCalculatorService;
  trongridApiClient: MockTrongridApiClient;
  tronHttpClient: MockTronHttpClient;
  snapClient: Mocked<Pick<SnapClient, 'trackError'>>;
}) => Promise<ReturnValue> | ReturnValue;

/**
 * Wraps a test with a freshly constructed `FeeCalculatorService` and mocked
 * dependencies.
 *
 * The callback receives the service instance along with the mocks so each test
 * can customize dependency behavior and assert interactions in isolation.
 *
 * @param testFunction - The test body to execute with the service and mocked dependencies.
 * @returns The return value of the test callback.
 */
async function withFeeCalculatorService<ReturnValue>(
  testFunction: WithFeeCalculatorServiceCallback<ReturnValue>,
): Promise<ReturnValue> {
  const mockTrongridApiClient: MockTrongridApiClient = {
    getChainParameters: vi.fn().mockResolvedValue([
      { key: 'getTransactionFee', value: 1000 },
      { key: 'getEnergyFee', value: 100 },
      { key: 'getCreateAccountFee', value: 100_000 },
      { key: 'getCreateNewAccountFeeInSystemContract', value: 1_000_000 },
    ]),
    getAccountInfoByAddress: vi.fn(),
    peekCachedChainParameters: vi.fn().mockResolvedValue(undefined),
  };

  const mockTronHttpClient: MockTronHttpClient = {
    triggerConstantContract: vi.fn(),
    getContract: vi.fn().mockResolvedValue(null),
    getAccountResources: vi
      .fn()
      .mockRejectedValue(new Error('Account not found')),
  };

  const mockSnapClient: Mocked<Pick<SnapClient, 'trackError'>> = {
    trackError: vi.fn(),
  };

  const feeCalculatorService = new FeeCalculatorService({
    logger: mockLogger,
    trongridApiClient: mockTrongridApiClient as unknown as TrongridApiClient,
    tronHttpClient: mockTronHttpClient as unknown as TronHttpClient,
    snapClient: mockSnapClient as unknown as SnapClient,
  });

  return await testFunction({
    feeCalculatorService,
    trongridApiClient: mockTrongridApiClient,
    tronHttpClient: mockTronHttpClient,
    snapClient: mockSnapClient,
  });
}

describe('FeeCalculatorService', () => {
  describe('getAccountActivationFee', () => {
    const senderAddress = 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx';

    it('assumes an unknown destination is inactive and burns the default activation cost', async () => {
      await withFeeCalculatorService(
        async ({ feeCalculatorService, trongridApiClient }) => {
          trongridApiClient.getChainParameters.mockResolvedValue([]);

          const fee = await feeCalculatorService.getAccountActivationFee({
            scope: Network.Mainnet,
            toAddress: undefined,
            senderAddress,
          });

          // Default: getCreateNewAccountFeeInSystemContract (1 TRX)
          // + getCreateAccountFee Bandwidth shortfall (0.1 TRX)
          expect(fee.trxFee.toString()).toBe('1.1');
          expect(fee.bandwidthNeeded.toString()).toBe('0');
          expect(
            trongridApiClient.getAccountInfoByAddress,
          ).not.toHaveBeenCalled();
        },
      );
    });

    it('uses staked Bandwidth for the account-creation quota when it is enough', async () => {
      await withFeeCalculatorService(
        async ({ feeCalculatorService, tronHttpClient }) => {
          tronHttpClient.getAccountResources.mockResolvedValue({
            NetLimit: 100,
            NetUsed: 0,
            freeNetLimit: 600,
            freeNetUsed: 0,
          });

          const fee = await feeCalculatorService.getAccountActivationFee({
            scope: Network.Mainnet,
            toAddress: undefined,
            senderAddress,
          });

          expect(fee.trxFee.toString()).toBe('1');
          expect(fee.bandwidthNeeded.toString()).toBe('100');
        },
      );
    });

    it('uses the live chain parameters', async () => {
      await withFeeCalculatorService(
        async ({ feeCalculatorService, trongridApiClient }) => {
          trongridApiClient.getChainParameters.mockResolvedValue([
            {
              key: 'getCreateNewAccountFeeInSystemContract',
              value: 2_000_000,
            },
            { key: 'getCreateAccountFee', value: 200_000 },
          ]);

          const fee = await feeCalculatorService.getAccountActivationFee({
            scope: Network.Mainnet,
            toAddress: undefined,
            senderAddress,
          });

          expect(fee.trxFee.toString()).toBe('2.2');
        },
      );
    });

    it('returns no activation cost when the destination is already activated', async () => {
      await withFeeCalculatorService(
        async ({ feeCalculatorService, trongridApiClient, tronHttpClient }) => {
          trongridApiClient.getAccountInfoByAddress.mockResolvedValue({
            address: 'TExistingActiveAddress123456789012',
            balance: 1000000,
          } as TronAccount);

          const fee = await feeCalculatorService.getAccountActivationFee({
            scope: Network.Mainnet,
            toAddress: 'TExistingActiveAddress123456789012',
            senderAddress,
          });

          expect(fee.trxFee.toString()).toBe('0');
          expect(fee.bandwidthNeeded.toString()).toBe('0');
          expect(tronHttpClient.getAccountResources).not.toHaveBeenCalled();
        },
      );
    });

    it('charges activation when the destination is not activated', async () => {
      await withFeeCalculatorService(
        async ({ feeCalculatorService, trongridApiClient }) => {
          trongridApiClient.getAccountInfoByAddress.mockRejectedValue(
            new TrongridAccountNotFoundError(),
          );

          const fee = await feeCalculatorService.getAccountActivationFee({
            scope: Network.Mainnet,
            toAddress: 'TNewAddress123456789012345678901234',
            senderAddress,
          });

          expect(fee.trxFee.toString()).toBe('1.1');
        },
      );
    });

    it('throws when the activation lookup fails for a reason other than not-found', async () => {
      await withFeeCalculatorService(
        async ({ feeCalculatorService, trongridApiClient, snapClient }) => {
          const error = new Error('network error');
          trongridApiClient.getAccountInfoByAddress.mockRejectedValue(error);

          await expect(
            feeCalculatorService.getAccountActivationFee({
              scope: Network.Mainnet,
              toAddress: 'TExistingAddress12345678901234567',
              senderAddress,
            }),
          ).rejects.toThrow(FeeUnavailableError);

          expect(snapClient.trackError).toHaveBeenCalledWith(error);
        },
      );
    });

    it('throws when neither live nor cached chain parameters are available', async () => {
      await withFeeCalculatorService(
        async ({ feeCalculatorService, trongridApiClient }) => {
          trongridApiClient.getChainParameters.mockRejectedValue(
            new Error('network error'),
          );
          trongridApiClient.peekCachedChainParameters.mockResolvedValue(
            undefined,
          );

          await expect(
            feeCalculatorService.getAccountActivationFee({
              scope: Network.Mainnet,
              toAddress: undefined,
              senderAddress,
            }),
          ).rejects.toThrow(FeeUnavailableError);
        },
      );
    });
  });

  describe('computeFee', () => {
    const mockStakedBandwidth = (
      tronHttpClient: MockTronHttpClient,
      netLimit: number,
      netUsed = 0,
      freeNetLimit = 600,
    ): void => {
      tronHttpClient.getAccountResources.mockResolvedValue({
        NetLimit: netLimit,
        NetUsed: netUsed,
        freeNetLimit,
        freeNetUsed: 0,
      });
    };

    describe('TransferContract scenarios (no energy needed)', () => {
      it('has enough bandwidth', async () => {
        await withFeeCalculatorService(async ({ feeCalculatorService }) => {
          const transaction = getTransactionExample('native');
          const availableEnergy = ZERO;
          const availableBandwidth = BigNumber(1000000); // More than needed

          const result = await feeCalculatorService.computeFee({
            scope: Network.Mainnet,
            transaction,
            availableEnergy,
            availableBandwidth,
          });

          // TRX is always first (even if 0), then bandwidth consumption
          // Native transfer: 132 bytes (raw_data_hex / 2) + 134 = 266 bytes
          expect(result).toStrictEqual({
            fees: [
              {
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '0',
                  fungible: true,
                },
              },
            ],
            resources: { energy: '0', bandwidth: '266' },
          });
        });
      });

      it('fetches account resources including daily free bandwidth when omitted', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const transaction = getTransactionExample('native');

            tronHttpClient.getAccountResources.mockResolvedValue({
              freeNetLimit: 600,
              freeNetUsed: 0,
              NetLimit: 0,
              NetUsed: 0,
            });

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
            });

            expect(tronHttpClient.getAccountResources).toHaveBeenCalledWith(
              Network.Mainnet,
              'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
            );
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '0',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '0', bandwidth: '266' },
            });
          },
        );
      });

      it('estimates fees worst-case when fetching account resources fails', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient, snapClient }) => {
            const transaction = getTransactionExample('native');
            const error = new Error('Resource fetch failed');

            tronHttpClient.getAccountResources.mockRejectedValue(error);

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
            });

            expect(snapClient.trackError).toHaveBeenCalledWith(error);
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '0.266',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '0', bandwidth: '266' },
            });
          },
        );
      });

      it('estimates fees worst-case when transaction has no owner address', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const baseTx = getTransactionExample('native');
            const transaction = {
              ...baseTx,
              raw_data: {
                ...baseTx.raw_data,
                contract: [],
              },
            } as unknown as Transaction;

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
            });

            expect(tronHttpClient.getAccountResources).not.toHaveBeenCalled();
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '0.266',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '0', bandwidth: '266' },
            });
          },
        );
      });

      it('not enough bandwidth', async () => {
        await withFeeCalculatorService(async ({ feeCalculatorService }) => {
          const transaction = getTransactionExample('native');
          const availableEnergy = ZERO;
          const availableBandwidth = BigNumber(100); // Less than needed (266)

          const result = await feeCalculatorService.computeFee({
            scope: Network.Mainnet,
            transaction,
            availableEnergy,
            availableBandwidth,
          });

          // New behavior: When there's not enough bandwidth, ALL bandwidth is paid in TRX
          // Bandwidth needed: 266 bytes
          // No bandwidth consumed (since we don't have enough)
          // TRX cost: 266 * 1000 SUN = 266,000 SUN = 0.266 TRX
          expect(result).toStrictEqual({
            fees: [
              {
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '0.266',
                  fungible: true,
                },
              },
            ],
            resources: { energy: '0', bandwidth: '266' },
          });
        });
      });
    });

    describe('System contract scenarios (no energy needed)', () => {
      // Helper to create a mock transaction with a specific contract type
      const createSystemContractTransaction = (
        contractType: TronwebTypes.ContractType,
      ): Transaction => {
        const baseTransaction = getTransactionExample('native');
        return {
          ...baseTransaction,
          raw_data: {
            ...baseTransaction.raw_data,
            contract: [
              {
                parameter: {
                  value: {
                    owner_address: '41a7d8a35b260395c14aa456297662092ba3b76fc0',
                    frozen_balance: 1000000,
                    resource: 'ENERGY',
                  },
                  type_url: `type.googleapis.com/protocol.${contractType}`,
                },
                type: contractType,
              },
            ],
          },
        };
      };

      it.each([
        'FreezeBalanceV2Contract',
        'UnfreezeBalanceV2Contract',
        'VoteWitnessContract',
        'DelegateResourceContract',
        'UnDelegateResourceContract',
        'WithdrawExpireUnfreezeContract',
        'AccountCreateContract',
        'AccountPermissionUpdateContract',
      ] as TronwebTypes.ContractType[])(
        'returns zero energy for %s',
        async (contractType) => {
          await withFeeCalculatorService(async ({ feeCalculatorService }) => {
            const transaction = createSystemContractTransaction(contractType);
            const availableEnergy = ZERO;
            const availableBandwidth = BigNumber(1000000);

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // System contracts should only have TRX (0) and bandwidth, no energy
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '0',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '0', bandwidth: '266' },
            });
          });
        },
      );

      it('charges bandwidth in TRX when not enough bandwidth for system contract', async () => {
        await withFeeCalculatorService(async ({ feeCalculatorService }) => {
          const transaction = createSystemContractTransaction(
            'FreezeBalanceV2Contract' as TronwebTypes.ContractType,
          );
          const availableEnergy = ZERO;
          const availableBandwidth = BigNumber(100); // Less than needed (266)

          const result = await feeCalculatorService.computeFee({
            scope: Network.Mainnet,
            transaction,
            availableEnergy,
            availableBandwidth,
          });

          // System contracts should only pay for bandwidth in TRX, no energy cost
          // Bandwidth needed: 266 bytes
          // TRX cost: 266 * 1000 SUN = 266,000 SUN = 0.266 TRX
          expect(result).toStrictEqual({
            fees: [
              {
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '0.266',
                  fungible: true,
                },
              },
            ],
            resources: { energy: '0', bandwidth: '266' },
          });
        });
      });
    });

    describe('TriggerSmartContract scenarios (energy needed)', () => {
      it('has enough bandwidth + has enough energy', async () => {
        await withFeeCalculatorService(async ({ feeCalculatorService }) => {
          const transaction = getTransactionExample('trc20');

          const availableEnergy = BigNumber(100000); // More than needed (100000 fallback)
          const availableBandwidth = BigNumber(2000000); // More than needed for TRC20 transaction

          const result = await feeCalculatorService.computeFee({
            scope: Network.Mainnet,
            transaction,
            availableEnergy,
            availableBandwidth,
          });

          // Energy: 130000 (hardcoded), available: 100000
          // Energy consumed: 100000, overage: 30000
          // TRX cost: 30000 * 100 SUN = 3,000,000 SUN = 3 TRX
          // Bandwidth: 211 bytes (raw_data_hex / 2) + 134 = 345 bytes
          expect(result).toStrictEqual({
            fees: [
              {
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '3',
                  fungible: true,
                },
              },
            ],
            resources: { energy: '130000', bandwidth: '345' },
          });
        });
      });

      it('has enough bandwidth + not enough energy', async () => {
        await withFeeCalculatorService(async ({ feeCalculatorService }) => {
          const transaction = getTransactionExample('trc20');

          const availableEnergy = BigNumber(30000); // Less than needed (50000)
          const availableBandwidth = BigNumber(2000000); // More than needed for TRC20 transaction

          const result = await feeCalculatorService.computeFee({
            scope: Network.Mainnet,
            transaction,
            availableEnergy,
            availableBandwidth,
          });

          // Should have TRX first, then bandwidth consumption and energy
          // Energy: 130000 (hardcoded), available: 30000
          // Energy consumed: 30000, overage: 100000
          // TRX cost: 100000 * 100 SUN = 10,000,000 SUN = 10 TRX
          expect(result).toStrictEqual({
            fees: [
              {
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '10',
                  fungible: true,
                },
              },
            ],
            resources: { energy: '130000', bandwidth: '345' },
          });
        });
      });

      it('not enough bandwidth + has enough energy', async () => {
        await withFeeCalculatorService(async ({ feeCalculatorService }) => {
          const largeTransaction = createLargeTransaction();

          const availableEnergy = BigNumber(100000); // More than needed (50000)
          const availableBandwidth = BigNumber(100); // Less than needed (345 bytes actual)

          const result = await feeCalculatorService.computeFee({
            scope: Network.Mainnet,
            transaction: largeTransaction,
            availableEnergy,
            availableBandwidth,
          });

          // Should have TRX first, then energy consumption
          // Energy: 130000 (hardcoded), available: 100000
          // Energy consumed: 100000, overage: 30000
          // Energy TRX cost: 30000 * 100 SUN = 3,000,000 SUN = 3 TRX
          // Note: raw_data_hex doesn't change when we modify the data field,
          // so bandwidth is still 345 bytes (not the larger theoretical size)
          // New behavior: Not enough bandwidth (100 < 345), so ALL bandwidth is paid in TRX
          // Bandwidth TRX cost: 345 * 1000 SUN = 345,000 SUN = 0.345 TRX
          // Total TRX cost: 3.345 TRX
          expect(result).toStrictEqual({
            fees: [
              {
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '3.345',
                  fungible: true,
                },
              },
            ],
            resources: { energy: '130000', bandwidth: '345' },
          });
        });
      });

      it('not enough bandwidth + not enough energy', async () => {
        await withFeeCalculatorService(async ({ feeCalculatorService }) => {
          const largeTransaction = createLargeTransaction();

          const availableEnergy = BigNumber(30000); // Less than needed (50000)
          const availableBandwidth = BigNumber(100); // Less than needed (345)

          const result = await feeCalculatorService.computeFee({
            scope: Network.Mainnet,
            transaction: largeTransaction,
            availableEnergy,
            availableBandwidth,
          });

          // Should have TRX first, then energy consumption
          // Energy: 130000 (hardcoded), available: 30000
          // Energy consumed: 30000, overage: 100000 → 10 TRX
          // New behavior: Not enough bandwidth (100 < 345), so ALL bandwidth is paid in TRX
          // Bandwidth TRX cost: 345 * 1000 SUN = 345,000 SUN = 0.345 TRX
          // Total: 10.345 TRX
          expect(result).toStrictEqual({
            fees: [
              {
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '10.345',
                  fungible: true,
                },
              },
            ],
            resources: { energy: '130000', bandwidth: '345' },
          });
        });
      });
    });

    describe('Edge cases and error handling', () => {
      it('filters out zero amount fees', async () => {
        await withFeeCalculatorService(async ({ feeCalculatorService }) => {
          const transaction = getTransactionExample('native');
          const availableEnergy = ZERO;
          const availableBandwidth = ZERO;

          const result = await feeCalculatorService.computeFee({
            scope: Network.Mainnet,
            transaction,
            availableEnergy,
            availableBandwidth,
          });

          // Should only have TRX cost, no zero amount fees
          // 266 bandwidth * 1000 SUN = 266,000 SUN = 0.266 TRX
          expect(result).toStrictEqual({
            fees: [
              {
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '0.266',
                  fungible: true,
                },
              },
            ],
            resources: { energy: '0', bandwidth: '266' },
          });
        });
      });

      it('handles different networks correctly', async () => {
        await withFeeCalculatorService(async ({ feeCalculatorService }) => {
          const transaction = getTransactionExample('native');
          const availableEnergy = BigNumber(100000);
          const availableBandwidth = BigNumber(1000000);

          const result = await feeCalculatorService.computeFee({
            scope: Network.Shasta,
            transaction,
            availableEnergy,
            availableBandwidth,
          });

          expect(result).toStrictEqual({
            fees: [
              {
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:2494104990/slip44:195',
                  amount: '0',
                  fungible: true,
                },
              },
            ],
            resources: { energy: '0', bandwidth: '266' },
          });
        });
      });

      it('uses fallback values when chain parameters are missing', async () => {
        await withFeeCalculatorService(
          async ({
            feeCalculatorService,
            trongridApiClient,
            tronHttpClient,
          }) => {
            trongridApiClient.getChainParameters.mockResolvedValue([]);

            const transaction = getTransactionExample('trc20');

            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 130000,
              result: { result: true },
              constant_result: [],
              transaction:
                createSuccessfulConstantContractTransaction(transaction),
            });

            const availableEnergy = BigNumber(100000);
            const availableBandwidth = BigNumber(2000000); // Ensure enough bandwidth

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // Should use fallback values: energyFee=100, bandwidthFee=1000
            // Energy: 130000 (hardcoded), available: 100000
            // Energy consumed: 100000, overage: 30000
            // TRX cost: 30000 * 100 SUN = 3,000,000 SUN = 3 TRX
            // Bandwidth: 345 bytes consumed
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '3',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '130000', bandwidth: '345' },
            });
          },
        );
      });

      it('handles very large transactions', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const veryLargeTransaction = createLargeTransaction(10000);

            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 130000,
              result: { result: true },
              constant_result: [],
              transaction:
                createSuccessfulConstantContractTransaction(
                  veryLargeTransaction,
                ),
            });

            const availableEnergy = BigNumber(100000);
            const availableBandwidth = BigNumber(100); // Less than needed (345)

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction: veryLargeTransaction,
              availableEnergy,
              availableBandwidth,
            });

            // Energy: 130000 (hardcoded), available: 100000
            // Energy consumed: 100000, overage: 30000
            // Energy TRX cost: 30000 * 100 = 3,000,000 SUN = 3 TRX
            // Note: Modifying the data field doesn't update raw_data_hex,
            // so bandwidth is still calculated from the original hex (345 bytes)
            // New behavior: Not enough bandwidth (100 < 345), so ALL bandwidth is paid in TRX
            // Bandwidth TRX cost: 345 * 1000 SUN = 345,000 SUN = 0.345 TRX
            // Total TRX cost: 3.345 TRX
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '3.345',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '130000', bandwidth: '345' },
            });
          },
        );
      });

      it('handles exact resource matches', async () => {
        await withFeeCalculatorService(async ({ feeCalculatorService }) => {
          const transaction = getTransactionExample('native');
          const availableEnergy = ZERO;
          const availableBandwidth = BigNumber(266); // Exact match for native transaction

          const result = await feeCalculatorService.computeFee({
            scope: Network.Mainnet,
            transaction,
            availableEnergy,
            availableBandwidth,
          });

          expect(result).toStrictEqual({
            fees: [
              {
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '0',
                  fungible: true,
                },
              },
            ],
            resources: { energy: '0', bandwidth: '266' },
          });
        });
      });
    });

    describe('Account activation fee scenarios', () => {
      it('adds 1 TRX activation fee and 100 Bandwidth when recipient is not activated and sender has staked Bandwidth', async () => {
        await withFeeCalculatorService(
          async ({
            feeCalculatorService,
            trongridApiClient,
            tronHttpClient,
          }) => {
            trongridApiClient.getAccountInfoByAddress.mockRejectedValue(
              new TrongridAccountNotFoundError(),
            );
            mockStakedBandwidth(tronHttpClient, 1000);

            const transaction = getTransactionExample('native');
            const availableEnergy = ZERO;
            // Combined free+staked quota is intentionally large; activation
            // must use staked Bandwidth (100), not tx-size (~266).
            const availableBandwidth = BigNumber(1000000);

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '1',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '0', bandwidth: '100' },
            });
          },
        );
      });

      it('floors the create-account Bandwidth quota when chain params are not evenly divisible', async () => {
        await withFeeCalculatorService(
          async ({
            feeCalculatorService,
            trongridApiClient,
            tronHttpClient,
          }) => {
            trongridApiClient.getAccountInfoByAddress.mockRejectedValue(
              new TrongridAccountNotFoundError(),
            );
            // 100_050 / 1_000 = 100.05; java-tron floors this to 100 Bandwidth.
            trongridApiClient.getChainParameters.mockResolvedValue([
              { key: 'getTransactionFee', value: 1000 },
              { key: 'getEnergyFee', value: 100 },
              { key: 'getCreateAccountFee', value: 100_050 },
              {
                key: 'getCreateNewAccountFeeInSystemContract',
                value: 1_000_000,
              },
            ]);
            // Exactly the floored quota: covered by staked Bandwidth. Without
            // the floor, 100 < 100.05 would wrongly fall back to the TRX burn.
            mockStakedBandwidth(tronHttpClient, 100);

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction: getTransactionExample('native'),
              availableEnergy: ZERO,
              availableBandwidth: BigNumber(1000000),
            });

            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '1',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '0', bandwidth: '100' },
            });
          },
        );
      });

      it('ignores free Bandwidth and burns 0.1 TRX when sender has no staked Bandwidth', async () => {
        await withFeeCalculatorService(
          async ({
            feeCalculatorService,
            trongridApiClient,
            tronHttpClient,
          }) => {
            trongridApiClient.getAccountInfoByAddress.mockRejectedValue(
              new TrongridAccountNotFoundError(),
            );
            mockStakedBandwidth(tronHttpClient, 0, 0, 600);

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction: getTransactionExample('native'),
              availableEnergy: ZERO,
              availableBandwidth: BigNumber(600),
            });

            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '1.1',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '0', bandwidth: '0' },
            });
          },
        );
      });

      it('does not track error when recipient account is not activated', async () => {
        await withFeeCalculatorService(
          async ({
            feeCalculatorService,
            trongridApiClient,
            tronHttpClient,
            snapClient,
          }) => {
            trongridApiClient.getAccountInfoByAddress.mockRejectedValue(
              new TrongridAccountNotFoundError(),
            );
            mockStakedBandwidth(tronHttpClient, 1000);

            await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction: getTransactionExample('native'),
              availableEnergy: ZERO,
              availableBandwidth: BigNumber(1000000),
            });

            expect(snapClient.trackError).not.toHaveBeenCalled();
          },
        );
      });

      it('fails and tracks unexpected errors when the account activation check fails', async () => {
        await withFeeCalculatorService(
          async ({
            feeCalculatorService,
            trongridApiClient,
            tronHttpClient,
            snapClient,
          }) => {
            const error = new Error('Account activation check failed');

            trongridApiClient.getAccountInfoByAddress.mockRejectedValue(error);
            mockStakedBandwidth(tronHttpClient, 1000);

            await expect(
              feeCalculatorService.computeFee({
                scope: Network.Mainnet,
                transaction: getTransactionExample('native'),
                availableEnergy: ZERO,
                availableBandwidth: BigNumber(1000000),
              }),
            ).rejects.toThrow(FeeUnavailableError);

            expect(snapClient.trackError).toHaveBeenCalledWith(error);
          },
        );
      });

      it('does not check activation when skipAccountActivation is set', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, trongridApiClient }) => {
            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction: getTransactionExample('native'),
              availableEnergy: ZERO,
              availableBandwidth: BigNumber(1000000),
              skipAccountActivation: true,
            });

            // No activation fee is added and no recipient lookup happens.
            expect(
              trongridApiClient.getAccountInfoByAddress,
            ).not.toHaveBeenCalled();
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '0',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '0', bandwidth: '266' },
            });
          },
        );
      });

      it('adds 0.1 TRX Bandwidth shortfall instead of tx-size burn when recipient is not activated', async () => {
        await withFeeCalculatorService(
          async ({
            feeCalculatorService,
            trongridApiClient,
            tronHttpClient,
          }) => {
            trongridApiClient.getAccountInfoByAddress.mockRejectedValue(
              new TrongridAccountNotFoundError(),
            );
            mockStakedBandwidth(tronHttpClient, 0);

            const transaction = getTransactionExample('native');
            const availableEnergy = ZERO;
            const availableBandwidth = ZERO;

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '1.1',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '0', bandwidth: '0' },
            });
          },
        );
      });

      it('uses create-account Bandwidth for TRC10 transfers to an unactivated recipient', async () => {
        await withFeeCalculatorService(
          async ({
            feeCalculatorService,
            trongridApiClient,
            tronHttpClient,
          }) => {
            trongridApiClient.getAccountInfoByAddress.mockRejectedValue(
              new TrongridAccountNotFoundError(),
            );
            mockStakedBandwidth(tronHttpClient, 1000);

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction: getTransactionExample('trc10'),
              availableEnergy: ZERO,
              availableBandwidth: BigNumber(1000000),
            });

            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '1',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '0', bandwidth: '100' },
            });
          },
        );
      });

      it('does not add activation fee when recipient account is already activated', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, trongridApiClient }) => {
            // Mock the account check to succeed (account exists)
            trongridApiClient.getAccountInfoByAddress.mockResolvedValue({
              address: 'TExistingActiveAddress123456789012',
              balance: 1000000,
            } as TronAccount);

            const transaction = getTransactionExample('native');
            const availableEnergy = ZERO;
            const availableBandwidth = BigNumber(1000000); // More than needed

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // Should have TRX first (0 since no activation fee), then bandwidth consumption
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '0',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '0', bandwidth: '266' },
            });
          },
        );
      });

      it('does not check activation for TRC20 transfers (no TransferContract)', async () => {
        await withFeeCalculatorService(
          async ({
            feeCalculatorService,
            tronHttpClient,
            trongridApiClient,
          }) => {
            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(130000); // Enough energy
            const availableBandwidth = BigNumber(2000000); // More than needed

            // Mock energy calculation for smart contracts
            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 130000,
              result: { result: true },
              constant_result: [],
              transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
            });

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // Should have TRX first (0), then energy and bandwidth consumption
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '0',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '130000', bandwidth: '345' },
            });

            // getAccountInfoByAddress should not have been called for TRC20
            expect(
              trongridApiClient.getAccountInfoByAddress,
            ).not.toHaveBeenCalled();
          },
        );
      });
    });

    describe('FeeLimit fallback scenarios', () => {
      it('uses feeLimit to calculate fallback energy when simulation fails', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            // Simulate triggerConstantContract failing
            tronHttpClient.triggerConstantContract.mockRejectedValue(
              new Error('Simulation failed'),
            );

            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(50000);
            const availableBandwidth = BigNumber(2000000);

            // feeLimit of 10,000,000 SUN with energy price 100 SUN = 100,000 max energy
            const feeLimit = 10_000_000;

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
              feeLimit,
            });

            // Energy from feeLimit: 10,000,000 / 100 = 100,000 energy
            // Available energy: 50,000
            // Energy consumed: 50,000, overage: 50,000
            // TRX cost: 50,000 * 100 SUN = 5,000,000 SUN = 5 TRX
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '5',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '100000', bandwidth: '345' },
            });
          },
        );
      });

      it('uses default 130000 fallback when simulation fails and no feeLimit provided', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            // Simulate triggerConstantContract failing
            tronHttpClient.triggerConstantContract.mockRejectedValue(
              new Error('Simulation failed'),
            );

            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(30000);
            const availableBandwidth = BigNumber(2000000);

            // No feeLimit provided
            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // Should use default 130,000 fallback energy
            // Available energy: 30,000
            // Energy consumed: 30,000, overage: 100,000
            // TRX cost: 100,000 * 100 SUN = 10,000,000 SUN = 10 TRX
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '10',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '130000', bandwidth: '345' },
            });
          },
        );
      });

      it('uses fallback energy when simulation returns a FAILED result', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient, snapClient }) => {
            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(0);
            const availableBandwidth = BigNumber(2000000);

            tronHttpClient.triggerConstantContract.mockResolvedValue({
              result: { result: false },
              constant_result: [],
              transaction: { ...transaction, ret: [{ ret: 'FAILED' }] },
            } as unknown as TriggerConstantContractResponse);

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // Simulation FAILED → fallback 130000 energy, all owed by user
            // TRX cost: 130000 * 100 SUN / 1,000,000 = 13 TRX
            expect(result.fees[0]).toStrictEqual({
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                amount: '13',
                fungible: true,
              },
            });
            expect(snapClient.trackError).toHaveBeenCalledTimes(1);
          },
        );
      });

      it('tracks the error when contract info fetch fails', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient, snapClient }) => {
            const error = new Error('Contract info fetch failed');

            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 65000,
              result: { result: true },
              constant_result: [],
              transaction: { ret: [{ ret: 'SUCCESS' }] },
            } as unknown as TriggerConstantContractResponse);

            tronHttpClient.getContract.mockRejectedValue(error);

            await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction: getTransactionExample('trc20'),
              availableEnergy: BigNumber(30000),
              availableBandwidth: BigNumber(2000000),
            });

            expect(snapClient.trackError).toHaveBeenCalledWith(error);
          },
        );
      });

      it('tracks the error when smart contract energy estimation fails', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient, snapClient }) => {
            const error = new Error('Simulation failed');

            tronHttpClient.triggerConstantContract.mockRejectedValue(error);

            await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction: getTransactionExample('trc20'),
              availableEnergy: BigNumber(30000),
              availableBandwidth: BigNumber(2000000),
            });

            expect(snapClient.trackError).toHaveBeenCalledWith(error);
          },
        );
      });

      it('ignores feeLimit when simulation succeeds', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(50000);
            const availableBandwidth = BigNumber(2000000);

            // Simulation succeeds with energy_used
            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 65000,
              result: { result: true },
              constant_result: [],
              transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
            });

            // Provide a large feeLimit that would calculate to 200,000 energy
            const feeLimit = 20_000_000;

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
              feeLimit,
            });

            // Should use the actual simulation result (65,000), not the feeLimit calculation
            // Available energy: 50,000
            // Energy consumed: 50,000, overage: 15,000
            // TRX cost: 15,000 * 100 SUN = 1,500,000 SUN = 1.5 TRX
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '1.5',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '65000', bandwidth: '345' },
            });
          },
        );
      });

      it('handles energy_used of zero correctly without falling back', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(50000);
            const availableBandwidth = BigNumber(2000000);

            // Simulation returns energy_used: 0 (legitimate zero energy consumption)
            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 0,
              result: { result: true },
              constant_result: [],
              transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
            });

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // Should use the actual simulation result (0 energy), not fall back
            // Energy consumed: 0 from available, no overage
            // TRX is 0 but still first
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '0',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '0', bandwidth: '345' },
            });
          },
        );
      });

      it('uses feeLimit fallback when simulation returns no energy_used', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(20000);
            const availableBandwidth = BigNumber(2000000);

            // Simulation returns empty/no energy_used
            tronHttpClient.triggerConstantContract.mockResolvedValue({
              result: { result: true },
              constant_result: [],
              transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
            } as unknown as TriggerConstantContractResponse);

            // feeLimit of 5,000,000 SUN with energy price 100 SUN = 50,000 max energy
            const feeLimit = 5_000_000;

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
              feeLimit,
            });

            // Energy from feeLimit: 5,000,000 / 100 = 50,000 energy
            // Available energy: 20,000
            // Energy consumed: 20,000, overage: 30,000
            // TRX cost: 30,000 * 100 SUN = 3,000,000 SUN = 3 TRX
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '3',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '50000', bandwidth: '345' },
            });
          },
        );
      });

      it('uses fallback energy price (420 SUN) when chain parameters are missing', async () => {
        await withFeeCalculatorService(
          async ({
            feeCalculatorService,
            tronHttpClient,
            trongridApiClient,
          }) => {
            // Simulate triggerConstantContract failing
            tronHttpClient.triggerConstantContract.mockRejectedValue(
              new Error('Simulation failed'),
            );

            // Chain parameters missing getEnergyFee
            trongridApiClient.getChainParameters.mockResolvedValue([
              { key: 'getTransactionFee', value: 1000 },
              // No getEnergyFee
            ]);

            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(0);
            const availableBandwidth = BigNumber(2000000);

            // feeLimit of 4,200,000 SUN with fallback energy price 420 SUN = 10,000 max energy
            const feeLimit = 4_200_000;

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
              feeLimit,
            });

            // Energy from feeLimit: 4,200,000 / 420 = 10,000 energy
            // Available energy: 0
            // Energy consumed: 0, overage: 10,000
            // TRX cost: 10,000 * 420 SUN / 1,000,000 = 4.2 TRX
            // But getEnergyFee is missing from chain params, so it uses fallback 100 SUN
            // TRX cost: 10,000 * 100 SUN / 1,000,000 = 1 TRX
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '1',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '10000', bandwidth: '345' },
            });
          },
        );
      });
    });

    describe('Energy sharing mechanism', () => {
      it('applies 50% energy sharing when consume_user_resource_percent = 50', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(0);
            const availableBandwidth = BigNumber(2000000);

            // Total energy: 80000, user pays 50% = 40000
            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 80000,
              result: { result: true },
              constant_result: [],
              transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
            });

            tronHttpClient.getContract.mockResolvedValue({
              origin_address: 'TDeployerAddress123456789012345',
              consume_user_resource_percent: 50,
              origin_energy_limit: 100000,
            });

            tronHttpClient.getAccountResources.mockResolvedValue({
              EnergyLimit: 100000,
              EnergyUsed: 0,
            });

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // User pays 50% of 80000 = 40000 energy
            // TRX cost: 40000 * 100 SUN = 4,000,000 SUN = 4 TRX
            expect(result.fees[0]).toStrictEqual({
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                amount: '4',
                fungible: true,
              },
            });
          },
        );
      });

      it('caps deployer subsidy at origin_energy_limit', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(0);
            const availableBandwidth = BigNumber(2000000);

            // Total: 100000, user 10% = 10000, deployer 90% = 90000 but capped at 50000
            // User actual: 100000 - 50000 = 50000
            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 100000,
              result: { result: true },
              constant_result: [],
              transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
            });

            tronHttpClient.getContract.mockResolvedValue({
              origin_address: 'TDeployerAddress123456789012345',
              consume_user_resource_percent: 10, // User pays 10%, deployer 90%
              origin_energy_limit: 50000, // But capped at 50000
            });

            tronHttpClient.getAccountResources.mockResolvedValue({
              EnergyLimit: 200000,
              EnergyUsed: 0,
            });

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // User pays 50000 energy (100000 - 50000 cap)
            // TRX cost: 50000 * 100 SUN = 5,000,000 SUN = 5 TRX
            expect(result.fees[0]).toStrictEqual({
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                amount: '5',
                fungible: true,
              },
            });
          },
        );
      });

      it('user pays 100% when getContract returns null', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(0);
            const availableBandwidth = BigNumber(2000000);

            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 80000,
              result: { result: true },
              constant_result: [],
              transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
            });
            tronHttpClient.getContract.mockResolvedValue(null);

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // User pays 100% of 80000 energy
            // TRX cost: 80000 * 100 SUN = 8,000,000 SUN = 8 TRX
            expect(result.fees[0]).toStrictEqual({
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                amount: '8',
                fungible: true,
              },
            });
          },
        );
      });

      it('user pays 100% when consume_user_resource_percent is missing', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(0);
            const availableBandwidth = BigNumber(2000000);

            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 80000,
              result: { result: true },
              constant_result: [],
              transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
            });

            tronHttpClient.getContract.mockResolvedValue({
              // No consume_user_resource_percent
              origin_energy_limit: 100000,
            });

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // User pays 100% (default when consume_user_resource_percent is missing)
            expect(result.fees[0]).toStrictEqual({
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                amount: '8',
                fungible: true,
              },
            });
          },
        );
      });

      it('user pays 100% when origin_energy_limit is missing', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(0);
            const availableBandwidth = BigNumber(2000000);

            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 80000,
              result: { result: true },
              constant_result: [],
              transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
            });

            tronHttpClient.getContract.mockResolvedValue({
              consume_user_resource_percent: 50,
              // No origin_energy_limit
            });

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // User pays 100% (no subsidy when origin_energy_limit is 0/missing)
            expect(result.fees[0]).toStrictEqual({
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                amount: '8',
                fungible: true,
              },
            });
          },
        );
      });

      it('user pays 100% when getContract throws error', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(0);
            const availableBandwidth = BigNumber(2000000);

            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 80000,
              result: { result: true },
              constant_result: [],
              transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
            });

            tronHttpClient.getContract.mockRejectedValue(
              new Error('Network error'),
            );

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // User pays 100% (fallback on error)
            expect(result.fees[0]).toStrictEqual({
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                amount: '8',
                fungible: true,
              },
            });
          },
        );
      });

      it('user pays 0 energy when consume_user_resource_percent = 0', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(0);
            const availableBandwidth = BigNumber(2000000);

            // Deployer pays all energy (up to origin_energy_limit)
            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 80000,
              result: { result: true },
              constant_result: [],
              transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
            });

            tronHttpClient.getContract.mockResolvedValue({
              origin_address: 'TDeployerAddress123456789012345',
              consume_user_resource_percent: 0,
              origin_energy_limit: 100000,
            });

            tronHttpClient.getAccountResources.mockResolvedValue({
              EnergyLimit: 100000,
              EnergyUsed: 0,
            });

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // User pays 0 energy, only bandwidth
            expect(result.fees[0]).toStrictEqual({
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                amount: '0',
                fungible: true,
              },
            });
          },
        );
      });

      it('user pays 100% when consume_user_resource_percent = 100', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(0);
            const availableBandwidth = BigNumber(2000000);

            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 80000,
              result: { result: true },
              constant_result: [],
              transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
            });

            tronHttpClient.getContract.mockResolvedValue({
              consume_user_resource_percent: 100,
              origin_energy_limit: 50000, // origin_energy_limit is irrelevant when user pays 100%
            });

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // User pays 100%
            expect(result.fees[0]).toStrictEqual({
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                amount: '8',
                fungible: true,
              },
            });
          },
        );
      });

      it('applies energy sharing before deducting available staked energy', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(30000); // User has 30000 staked
            const availableBandwidth = BigNumber(2000000);

            // Total: 100000, user pays 50% = 50000
            // User has 30000 staked energy
            // User burns TRX for remaining 20000
            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 100000,
              result: { result: true },
              constant_result: [],
              transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
            });

            tronHttpClient.getContract.mockResolvedValue({
              origin_address: 'TDeployerAddress123456789012345',
              consume_user_resource_percent: 50,
              origin_energy_limit: 100000,
            });

            tronHttpClient.getAccountResources.mockResolvedValue({
              EnergyLimit: 100000,
              EnergyUsed: 0,
            });

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // User needs 50000 (after 50% sharing)
            // User has 30000 staked, burns TRX for 20000
            // TRX cost: 20000 * 100 SUN = 2,000,000 SUN = 2 TRX
            expect(result.fees[0]).toStrictEqual({
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                amount: '2',
                fungible: true,
              },
            });

            // Energy consumed from staking
            expect(result.resources.energy).toBe('50000');
          },
        );
      });

      describe('deployer available energy constraint', () => {
        it('caps deployer subsidy at deployer available energy when lower than origin_energy_limit', async () => {
          await withFeeCalculatorService(
            async ({ feeCalculatorService, tronHttpClient }) => {
              const transaction = getTransactionExample('trc20');
              const availableEnergy = BigNumber(0);
              const availableBandwidth = BigNumber(2000000);

              // Total: 100000, user 10%, deployer theoretical 90% = 90000
              // origin_energy_limit: 100000 (not the limiting factor)
              // deployer available energy: 30000 (this is the limiting factor)
              // User pays: 100000 - 30000 = 70000
              tronHttpClient.triggerConstantContract.mockResolvedValue({
                energy_used: 100000,
                result: { result: true },
                constant_result: [],
                transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
              });

              tronHttpClient.getContract.mockResolvedValue({
                origin_address: 'TDeployerAddress123456789012345',
                consume_user_resource_percent: 10,
                origin_energy_limit: 100000,
              });

              tronHttpClient.getAccountResources.mockResolvedValue({
                EnergyLimit: 50000,
                EnergyUsed: 20000, // Available = 30000
              });

              const result = await feeCalculatorService.computeFee({
                scope: Network.Mainnet,
                transaction,
                availableEnergy,
                availableBandwidth,
              });

              // User pays 70000 energy (100000 - 30000 deployer available)
              // TRX cost: 70000 * 100 SUN = 7,000,000 SUN = 7 TRX
              expect(result.fees[0]).toStrictEqual({
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '7',
                  fungible: true,
                },
              });
            },
          );
        });

        it('uses origin_energy_limit when deployer has more available energy', async () => {
          await withFeeCalculatorService(
            async ({ feeCalculatorService, tronHttpClient }) => {
              const transaction = getTransactionExample('trc20');
              const availableEnergy = BigNumber(0);
              const availableBandwidth = BigNumber(2000000);

              // Total: 100000, user 10%, deployer theoretical 90% = 90000
              // origin_energy_limit: 50000 (this is the limiting factor)
              // deployer available energy: 200000 (not the limiting factor)
              // User pays: 100000 - 50000 = 50000
              tronHttpClient.triggerConstantContract.mockResolvedValue({
                energy_used: 100000,
                result: { result: true },
                constant_result: [],
                transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
              });

              tronHttpClient.getContract.mockResolvedValue({
                origin_address: 'TDeployerAddress123456789012345',
                consume_user_resource_percent: 10,
                origin_energy_limit: 50000,
              });

              tronHttpClient.getAccountResources.mockResolvedValue({
                EnergyLimit: 200000,
                EnergyUsed: 0, // Available = 200000
              });

              const result = await feeCalculatorService.computeFee({
                scope: Network.Mainnet,
                transaction,
                availableEnergy,
                availableBandwidth,
              });

              // User pays 50000 energy (capped by origin_energy_limit, not deployer available)
              // TRX cost: 50000 * 100 SUN = 5,000,000 SUN = 5 TRX
              expect(result.fees[0]).toStrictEqual({
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '5',
                  fungible: true,
                },
              });
            },
          );
        });

        it('user pays 100% when origin_address is missing', async () => {
          await withFeeCalculatorService(
            async ({ feeCalculatorService, tronHttpClient }) => {
              const transaction = getTransactionExample('trc20');
              const availableEnergy = BigNumber(0);
              const availableBandwidth = BigNumber(2000000);

              // Contract info without origin_address
              tronHttpClient.triggerConstantContract.mockResolvedValue({
                energy_used: 80000,
                result: { result: true },
                constant_result: [],
                transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
              });

              tronHttpClient.getContract.mockResolvedValue({
                // No origin_address
                consume_user_resource_percent: 50,
                origin_energy_limit: 100000,
              });

              const result = await feeCalculatorService.computeFee({
                scope: Network.Mainnet,
                transaction,
                availableEnergy,
                availableBandwidth,
              });

              // Can't verify deployer energy, so user pays 100%
              // TRX cost: 80000 * 100 SUN = 8,000,000 SUN = 8 TRX
              expect(result.fees[0]).toStrictEqual({
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '8',
                  fungible: true,
                },
              });

              // Verify getAccountResources was not called
              expect(tronHttpClient.getAccountResources).not.toHaveBeenCalled();
            },
          );
        });

        it('user pays 100% when deployer account fetch fails', async () => {
          await withFeeCalculatorService(
            async ({ feeCalculatorService, tronHttpClient }) => {
              const transaction = getTransactionExample('trc20');
              const availableEnergy = BigNumber(0);
              const availableBandwidth = BigNumber(2000000);

              tronHttpClient.triggerConstantContract.mockResolvedValue({
                energy_used: 80000,
                result: { result: true },
                constant_result: [],
                transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
              });

              tronHttpClient.getContract.mockResolvedValue({
                origin_address: 'TDeployerAddress123456789012345',
                consume_user_resource_percent: 50,
                origin_energy_limit: 100000,
              });

              // Deployer account fetch fails
              tronHttpClient.getAccountResources.mockRejectedValue(
                new Error('Network error'),
              );

              const result = await feeCalculatorService.computeFee({
                scope: Network.Mainnet,
                transaction,
                availableEnergy,
                availableBandwidth,
              });

              // Can't verify deployer energy, so user pays 100%
              // TRX cost: 80000 * 100 SUN = 8,000,000 SUN = 8 TRX
              expect(result.fees[0]).toStrictEqual({
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '8',
                  fungible: true,
                },
              });
            },
          );
        });

        it('tracks the error when deployer account fetch fails', async () => {
          await withFeeCalculatorService(
            async ({ feeCalculatorService, tronHttpClient, snapClient }) => {
              const error = new Error('Network error');
              const transaction = getTransactionExample('trc20');

              tronHttpClient.triggerConstantContract.mockResolvedValue({
                energy_used: 80000,
                result: { result: true },
                constant_result: [],
                transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
              });

              tronHttpClient.getContract.mockResolvedValue({
                origin_address: 'TDeployerAddress123456789012345',
                consume_user_resource_percent: 50,
                origin_energy_limit: 100000,
              });

              tronHttpClient.getAccountResources.mockRejectedValue(error);

              await feeCalculatorService.computeFee({
                scope: Network.Mainnet,
                transaction,
                availableEnergy: BigNumber(0),
                availableBandwidth: BigNumber(2000000),
              });

              expect(snapClient.trackError).toHaveBeenCalledWith(error);
            },
          );
        });

        it('handles deployer with zero available energy', async () => {
          await withFeeCalculatorService(
            async ({ feeCalculatorService, tronHttpClient }) => {
              const transaction = getTransactionExample('trc20');
              const availableEnergy = BigNumber(0);
              const availableBandwidth = BigNumber(2000000);

              // Deployer has exhausted all their energy
              tronHttpClient.triggerConstantContract.mockResolvedValue({
                energy_used: 80000,
                result: { result: true },
                constant_result: [],
                transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
              });

              tronHttpClient.getContract.mockResolvedValue({
                origin_address: 'TDeployerAddress123456789012345',
                consume_user_resource_percent: 0, // Deployer claims to pay all
                origin_energy_limit: 100000,
              });

              tronHttpClient.getAccountResources.mockResolvedValue({
                EnergyLimit: 10000,
                EnergyUsed: 10000, // Available = 0
              });

              const result = await feeCalculatorService.computeFee({
                scope: Network.Mainnet,
                transaction,
                availableEnergy,
                availableBandwidth,
              });

              // Deployer claims 100% but has 0 energy, so user pays 100%
              // TRX cost: 80000 * 100 SUN = 8,000,000 SUN = 8 TRX
              expect(result.fees[0]).toStrictEqual({
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '8',
                  fungible: true,
                },
              });
            },
          );
        });

        it('handles deployer account with empty resources response', async () => {
          await withFeeCalculatorService(
            async ({ feeCalculatorService, tronHttpClient }) => {
              const transaction = getTransactionExample('trc20');
              const availableEnergy = BigNumber(0);
              const availableBandwidth = BigNumber(2000000);

              tronHttpClient.triggerConstantContract.mockResolvedValue({
                energy_used: 80000,
                result: { result: true },
                constant_result: [],
                transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
              });

              tronHttpClient.getContract.mockResolvedValue({
                origin_address: 'TDeployerAddress123456789012345',
                consume_user_resource_percent: 50,
                origin_energy_limit: 100000,
              });

              // Account doesn't exist (returns empty/partial data)
              tronHttpClient.getAccountResources.mockResolvedValue({});

              const result = await feeCalculatorService.computeFee({
                scope: Network.Mainnet,
                transaction,
                availableEnergy,
                availableBandwidth,
              });

              // Deployer has 0 available energy (no EnergyLimit field)
              // User pays 80000 - 0 = 80000 (all of it)
              expect(result.fees[0]).toStrictEqual({
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '8',
                  fungible: true,
                },
              });
            },
          );
        });
      });
    });

    describe('WitnessCreateContract account upgrade fee scenarios', () => {
      const createWitnessCreateTransaction = (): Transaction => {
        const base = getTransactionExample('native');
        return {
          ...base,
          raw_data: {
            ...base.raw_data,
            contract: [
              {
                parameter: {
                  value: {
                    owner_address: '41a7d8a35b260395c14aa456297662092ba3b76fc0',
                    url: '68747470733a2f2f6578616d706c652e636f6d',
                  },
                  type_url:
                    'type.googleapis.com/protocol.WitnessCreateContract',
                },
                type: TronwebTypes.ContractType.WitnessCreateContract,
              },
            ],
          },
        };
      };

      it('adds 9999 TRX account upgrade fee for WitnessCreateContract when chain param is present', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, trongridApiClient }) => {
            trongridApiClient.getChainParameters.mockResolvedValue([
              { key: 'getTransactionFee', value: 1000 },
              { key: 'getEnergyFee', value: 100 },
              { key: 'getAccountUpgradeCost', value: 9_999_000_000 },
            ]);

            const transaction = createWitnessCreateTransaction();
            const availableEnergy = ZERO;
            const availableBandwidth = BigNumber(1000000);

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '9999',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '0', bandwidth: '266' },
            });
          },
        );
      });

      it('falls back to 9999 TRX when getAccountUpgradeCost is missing from chain parameters', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, trongridApiClient }) => {
            trongridApiClient.getChainParameters.mockResolvedValue([
              { key: 'getTransactionFee', value: 1000 },
              { key: 'getEnergyFee', value: 100 },
            ]);

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction: createWitnessCreateTransaction(),
              availableEnergy: ZERO,
              availableBandwidth: BigNumber(1000000),
            });

            expect(result.fees[0]).toStrictEqual({
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                amount: '9999',
                fungible: true,
              },
            });
          },
        );
      });

      it('adds account upgrade fee on top of bandwidth TRX cost', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, trongridApiClient }) => {
            trongridApiClient.getChainParameters.mockResolvedValue([
              { key: 'getTransactionFee', value: 1000 },
              { key: 'getEnergyFee', value: 100 },
              { key: 'getAccountUpgradeCost', value: 9_999_000_000 },
            ]);

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction: createWitnessCreateTransaction(),
              availableEnergy: ZERO,
              availableBandwidth: ZERO,
            });

            // Bandwidth: 266 * 1000 SUN = 0.266 TRX + 9999 TRX upgrade = 9999.266 TRX
            expect(result.fees[0]).toStrictEqual({
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                amount: '9999.266',
                fungible: true,
              },
            });
          },
        );
      });

      it('uses the on-chain getAccountUpgradeCost value when it differs from the default', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, trongridApiClient }) => {
            trongridApiClient.getChainParameters.mockResolvedValue([
              { key: 'getTransactionFee', value: 1000 },
              { key: 'getEnergyFee', value: 100 },
              { key: 'getAccountUpgradeCost', value: 5_000_000_000 }, // 5000 TRX
            ]);

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction: createWitnessCreateTransaction(),
              availableEnergy: ZERO,
              availableBandwidth: BigNumber(1000000),
            });

            expect(result.fees[0]?.asset.amount).toBe('5000');
          },
        );
      });

      it('does not add account upgrade fee for non-WitnessCreate contracts', async () => {
        await withFeeCalculatorService(async ({ feeCalculatorService }) => {
          const result = await feeCalculatorService.computeFee({
            scope: Network.Mainnet,
            transaction: getTransactionExample('native'),
            availableEnergy: ZERO,
            availableBandwidth: BigNumber(1000000),
          });

          expect(result.fees[0]?.asset.amount).toBe('0');
        });
      });

      it('falls back to 9999 TRX when chain parameters are unavailable', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, trongridApiClient }) => {
            trongridApiClient.getChainParameters.mockRejectedValue(
              new Error('TronGrid unavailable'),
            );
            trongridApiClient.peekCachedChainParameters.mockResolvedValue(
              undefined,
            );

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction: createWitnessCreateTransaction(),
              availableEnergy: ZERO,
              availableBandwidth: BigNumber(1000000),
            });

            // Enough bandwidth so we never need getTransactionFee; upgrade fee
            // still discloses the default burn via fallback.
            expect(result.fees[0]?.asset.amount).toBe('9999');
          },
        );
      });
    });

    describe('Memo fee scenarios', () => {
      // Helper to add a memo (raw_data.data) to a transaction
      const addMemoToTransaction = (
        transaction: Transaction,
        memoHex: string,
      ): Transaction => ({
        ...transaction,
        raw_data: {
          ...transaction.raw_data,
          data: memoHex,
        },
      });

      it('adds 1 TRX memo fee when transaction has a memo and enough bandwidth', async () => {
        await withFeeCalculatorService(async ({ feeCalculatorService }) => {
          const transaction = addMemoToTransaction(
            getTransactionExample('native'),
            '48656c6c6f', // "Hello" in hex
          );
          const availableEnergy = ZERO;
          const availableBandwidth = BigNumber(1000000);

          const result = await feeCalculatorService.computeFee({
            scope: Network.Mainnet,
            transaction,
            availableEnergy,
            availableBandwidth,
          });

          // TRX: 1 (memo fee), bandwidth consumed
          expect(result).toStrictEqual({
            fees: [
              {
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '1',
                  fungible: true,
                },
              },
            ],
            resources: { energy: '0', bandwidth: '266' },
          });
        });
      });

      it('adds 1 TRX memo fee on top of bandwidth cost when not enough bandwidth', async () => {
        await withFeeCalculatorService(async ({ feeCalculatorService }) => {
          const transaction = addMemoToTransaction(
            getTransactionExample('native'),
            '48656c6c6f',
          );
          const availableEnergy = ZERO;
          const availableBandwidth = ZERO;

          const result = await feeCalculatorService.computeFee({
            scope: Network.Mainnet,
            transaction,
            availableEnergy,
            availableBandwidth,
          });

          // Bandwidth cost: 266 * 1000 SUN = 0.266 TRX + 1 TRX memo = 1.266 TRX
          expect(result).toStrictEqual({
            fees: [
              {
                type: FeeType.Base,
                asset: {
                  unit: 'TRX',
                  type: 'tron:728126428/slip44:195',
                  amount: '1.266',
                  fungible: true,
                },
              },
            ],
            resources: { energy: '0', bandwidth: '266' },
          });
        });
      });

      it('adds memo fee combined with account activation fee', async () => {
        await withFeeCalculatorService(
          async ({
            feeCalculatorService,
            trongridApiClient,
            tronHttpClient,
          }) => {
            trongridApiClient.getAccountInfoByAddress.mockRejectedValue(
              new TrongridAccountNotFoundError(),
            );
            mockStakedBandwidth(tronHttpClient, 1000);

            const transaction = addMemoToTransaction(
              getTransactionExample('native'),
              '48656c6c6f',
            );
            const availableEnergy = ZERO;
            const availableBandwidth = BigNumber(1000000);

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // 1 TRX activation + 1 TRX memo = 2 TRX, 100 create-account Bandwidth
            expect(result).toStrictEqual({
              fees: [
                {
                  type: FeeType.Base,
                  asset: {
                    unit: 'TRX',
                    type: 'tron:728126428/slip44:195',
                    amount: '2',
                    fungible: true,
                  },
                },
              ],
              resources: { energy: '0', bandwidth: '100' },
            });
          },
        );
      });

      it('does not add memo fee when data field is absent', async () => {
        await withFeeCalculatorService(async ({ feeCalculatorService }) => {
          const transaction = getTransactionExample('native');
          const availableEnergy = ZERO;
          const availableBandwidth = BigNumber(1000000);

          const result = await feeCalculatorService.computeFee({
            scope: Network.Mainnet,
            transaction,
            availableEnergy,
            availableBandwidth,
          });

          // No memo fee, TRX should be 0
          expect(result.fees[0]?.asset.amount).toBe('0');
        });
      });

      it('does not add memo fee when data field is empty string', async () => {
        await withFeeCalculatorService(async ({ feeCalculatorService }) => {
          const transaction = addMemoToTransaction(
            getTransactionExample('native'),
            '',
          );
          const availableEnergy = ZERO;
          const availableBandwidth = BigNumber(1000000);

          const result = await feeCalculatorService.computeFee({
            scope: Network.Mainnet,
            transaction,
            availableEnergy,
            availableBandwidth,
          });

          // No memo fee, TRX should be 0
          expect(result.fees[0]?.asset.amount).toBe('0');
        });
      });

      it('adds memo fee on TRC20 transaction with memo', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, tronHttpClient }) => {
            const transaction = addMemoToTransaction(
              getTransactionExample('trc20'),
              '48656c6c6f',
            );

            tronHttpClient.triggerConstantContract.mockResolvedValue({
              energy_used: 130000,
              result: { result: true },
              constant_result: [],
              transaction: { ...transaction, ret: [{ ret: 'SUCCESS' }] },
            });

            const availableEnergy = BigNumber(130000); // Enough energy
            const availableBandwidth = BigNumber(2000000);

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // 1 TRX memo fee on top of energy (fully covered by staked)
            expect(result.fees[0]).toStrictEqual({
              type: FeeType.Base,
              asset: {
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                amount: '1',
                fungible: true,
              },
            });
          },
        );
      });
    });

    describe('Graceful failure when TronGrid is unavailable', () => {
      // Native transfer with insufficient bandwidth so a TRX fee is owed and
      // the chain-params conversion path is exercised.
      const buildNativeTxWithBandwidthOverage = (): {
        transaction: Transaction;
        availableEnergy: BigNumber;
        availableBandwidth: BigNumber;
      } => ({
        transaction: getTransactionExample('native'),
        availableEnergy: ZERO,
        availableBandwidth: BigNumber(100), // < 266 bytes needed
      });

      it('throws FeeUnavailableError when getChainParameters throws and no cache exists', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, trongridApiClient, snapClient }) => {
            trongridApiClient.getChainParameters.mockRejectedValue(
              new TrongridRateLimitError(),
            );
            trongridApiClient.peekCachedChainParameters.mockResolvedValue(
              undefined,
            );

            const { transaction, availableEnergy, availableBandwidth } =
              buildNativeTxWithBandwidthOverage();

            await expect(
              feeCalculatorService.computeFee({
                scope: Network.Mainnet,
                transaction,
                availableEnergy,
                availableBandwidth,
              }),
            ).rejects.toThrow(FeeUnavailableError);
            expect(snapClient.trackError).toHaveBeenCalledTimes(1);
          },
        );
      });

      it('uses last-known cached chain parameters when live fetch fails', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, trongridApiClient, snapClient }) => {
            trongridApiClient.getChainParameters.mockRejectedValue(
              new Error('HTTP error! status: 503'),
            );
            // Cached params carry a higher getTransactionFee than the static floor
            // so we can assert the cached value (not the static 1000) was used.
            trongridApiClient.peekCachedChainParameters.mockResolvedValue([
              { key: 'getTransactionFee', value: 2000 },
              { key: 'getEnergyFee', value: 100 },
            ]);

            const { transaction, availableEnergy, availableBandwidth } =
              buildNativeTxWithBandwidthOverage();

            const result = await feeCalculatorService.computeFee({
              scope: Network.Mainnet,
              transaction,
              availableEnergy,
              availableBandwidth,
            });

            // Cached floor: 266 bytes * 2000 SUN / 1e6 = 0.532 TRX
            expect(result.fees[0]?.asset.amount).toBe('0.532');
            expect(
              trongridApiClient.peekCachedChainParameters,
            ).toHaveBeenCalledWith(Network.Mainnet);
            expect(snapClient.trackError).toHaveBeenCalledTimes(1);
          },
        );
      });

      it('throws FeeUnavailableError when both live fetch and cache fail', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, trongridApiClient, snapClient }) => {
            trongridApiClient.getChainParameters.mockRejectedValue(
              new Error('HTTP error! status: 500'),
            );
            trongridApiClient.peekCachedChainParameters.mockResolvedValue(
              undefined,
            );

            const { transaction, availableEnergy, availableBandwidth } =
              buildNativeTxWithBandwidthOverage();

            await expect(
              feeCalculatorService.computeFee({
                scope: Network.Mainnet,
                transaction,
                availableEnergy,
                availableBandwidth,
              }),
            ).rejects.toThrow(FeeUnavailableError);
            expect(snapClient.trackError).toHaveBeenCalledTimes(1);
          },
        );
      });

      it('throws FeeUnavailableError when live fetch fails and cache read throws', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, trongridApiClient, snapClient }) => {
            trongridApiClient.getChainParameters.mockRejectedValue(
              new Error('HTTP error! status: 500'),
            );
            trongridApiClient.peekCachedChainParameters.mockRejectedValue(
              new Error('Cache read failed'),
            );

            const { transaction, availableEnergy, availableBandwidth } =
              buildNativeTxWithBandwidthOverage();

            await expect(
              feeCalculatorService.computeFee({
                scope: Network.Mainnet,
                transaction,
                availableEnergy,
                availableBandwidth,
              }),
            ).rejects.toThrow(FeeUnavailableError);
            expect(snapClient.trackError).toHaveBeenCalledTimes(1);
          },
        );
      });

      it('throws FeeUnavailableError when cached chain parameters are empty', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, trongridApiClient }) => {
            trongridApiClient.getChainParameters.mockRejectedValue(
              new Error('HTTP error! status: 500'),
            );
            trongridApiClient.peekCachedChainParameters.mockResolvedValue([]);

            const { transaction, availableEnergy, availableBandwidth } =
              buildNativeTxWithBandwidthOverage();

            await expect(
              feeCalculatorService.computeFee({
                scope: Network.Mainnet,
                transaction,
                availableEnergy,
                availableBandwidth,
              }),
            ).rejects.toThrow(FeeUnavailableError);
          },
        );
      });

      it('preserves 429 status in trackError and throws FeeUnavailableError when TronGrid returns 429', async () => {
        await withFeeCalculatorService(
          async ({ feeCalculatorService, trongridApiClient, snapClient }) => {
            const rateLimitError = new TrongridRateLimitError();
            trongridApiClient.getChainParameters.mockRejectedValue(
              rateLimitError,
            );
            trongridApiClient.peekCachedChainParameters.mockResolvedValue(
              undefined,
            );

            const { transaction, availableEnergy, availableBandwidth } =
              buildNativeTxWithBandwidthOverage();

            await expect(
              feeCalculatorService.computeFee({
                scope: Network.Mainnet,
                transaction,
                availableEnergy,
                availableBandwidth,
              }),
            ).rejects.toThrow(FeeUnavailableError);

            expect(snapClient.trackError).toHaveBeenCalledWith(
              expect.objectContaining({
                name: 'TrongridRateLimitError',
                status: 429,
              }),
            );
          },
        );
      });

      it('throws FeeUnavailableError when fallback energy calculation also hits a TronGrid failure', async () => {
        await withFeeCalculatorService(
          async ({
            feeCalculatorService,
            trongridApiClient,
            tronHttpClient,
            snapClient,
          }) => {
            // SC energy simulation fails AND chain-params fetch fails AND no cache.
            // computeFee must fail gracefully instead of returning a feeLimit-derived fee.
            tronHttpClient.triggerConstantContract.mockRejectedValue(
              new Error('Simulation failed'),
            );
            trongridApiClient.getChainParameters.mockRejectedValue(
              new Error('HTTP error! status: 429'),
            );
            trongridApiClient.peekCachedChainParameters.mockResolvedValue(
              undefined,
            );

            const transaction = getTransactionExample('trc20');
            const availableEnergy = BigNumber(0);
            const availableBandwidth = BigNumber(2000000); // enough bandwidth
            const feeLimit = 4_200_000;

            await expect(
              feeCalculatorService.computeFee({
                scope: Network.Mainnet,
                transaction,
                availableEnergy,
                availableBandwidth,
                feeLimit,
              }),
            ).rejects.toThrow(FeeUnavailableError);
            expect(snapClient.trackError).toHaveBeenCalled();
          },
        );
      });
    });
  });

  describe('coverage edge cases', () => {
    it('includes actual signature bytes for signed transactions', async () => {
      await withFeeCalculatorService(async ({ feeCalculatorService }) => {
        const transaction = {
          ...getTransactionExample('native'),
          signature: ['ab'.repeat(65), 'cd'.repeat(65)],
        } as Transaction;

        const result = await feeCalculatorService.computeFee({
          scope: Network.Mainnet,
          transaction,
          availableEnergy: ZERO,
          availableBandwidth: BigNumber(1_000_000),
        });

        // 132 raw bytes + 130 signature bytes + 64 + 5 protobuf overhead.
        expect(result.resources.bandwidth).toBe('331');
      });
    });

    it('warns and uses a conservative estimate for unknown contract types', async () => {
      await withFeeCalculatorService(async ({ feeCalculatorService }) => {
        const base = getTransactionExample('native');
        const transaction = {
          ...base,
          raw_data: {
            ...base.raw_data,
            contract: [
              {
                type: 'MysteryContract',
                parameter: {
                  value: { owner_address: `41${'a'.repeat(40)}` },
                },
              },
            ],
          },
        } as unknown as Transaction;

        const result = await feeCalculatorService.computeFee({
          scope: Network.Mainnet,
          transaction,
          availableEnergy: ZERO,
          availableBandwidth: BigNumber(1_000_000),
        });

        expect(mockLogger.warn).toHaveBeenCalledWith(
          '[💸 FeeCalculatorService]',
          'Unknown contract type: MysteryContract, using conservative estimate',
        );
        expect(result.resources.energy).toBe('130000');
      });
    });

    it('falls back to a conservative estimate when the contract has no data', async () => {
      await withFeeCalculatorService(async ({ feeCalculatorService }) => {
        const base = getTransactionExample('trc20');
        const transaction = {
          ...base,
          raw_data: {
            ...base.raw_data,
            contract: [
              {
                type: 'TriggerSmartContract',
                parameter: {
                  value: {
                    owner_address: `41${'a'.repeat(40)}`,
                    contract_address: `41${'b'.repeat(40)}`,
                  },
                },
              },
            ],
          },
        } as unknown as Transaction;

        const result = await feeCalculatorService.computeFee({
          scope: Network.Mainnet,
          transaction,
          availableEnergy: ZERO,
          availableBandwidth: BigNumber(1_000_000),
        });

        expect(mockLogger.warn).toHaveBeenCalledWith(
          '[💸 FeeCalculatorService]',
          'No data field found in contract, using fallback',
        );
        expect(result.resources.energy).toBe('130000');
      });
    });

    it('returns the activation burn when the sender address is unknown', async () => {
      await withFeeCalculatorService(
        async ({ feeCalculatorService, tronHttpClient }) => {
          const result = await feeCalculatorService.getAccountActivationFee({
            scope: Network.Mainnet,
            toAddress: undefined,
            senderAddress: undefined,
          });

          expect(tronHttpClient.getAccountResources).not.toHaveBeenCalled();
          expect(result.trxFee.toString()).toBe('1.1');
        },
      );
    });

    it('keeps an unconvertible sender address for the resource lookup', async () => {
      await withFeeCalculatorService(
        async ({ feeCalculatorService, tronHttpClient }) => {
          const result = await feeCalculatorService.getAccountActivationFee({
            scope: Network.Mainnet,
            toAddress: undefined,
            senderAddress: 'not-hex',
          });

          expect(tronHttpClient.getAccountResources).toHaveBeenCalledWith(
            Network.Mainnet,
            'not-hex',
          );
          expect(result.trxFee.toString()).toBe('1.1');
        },
      );
    });
  });
});
