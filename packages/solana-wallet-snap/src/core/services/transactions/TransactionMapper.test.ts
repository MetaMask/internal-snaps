import type { AssetMetadata } from '@metamask/assets-controller';
import { assert } from '@metamask/utils';
import { COMPUTE_BUDGET_PROGRAM_ADDRESS } from '@solana-program/compute-budget';
import { SYSTEM_PROGRAM_ADDRESS } from '@solana-program/system';
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { TOKEN_2022_PROGRAM_ADDRESS } from '@solana-program/token-2022';
import { address as asAddress, lamports } from '@solana/kit';
import type { Base58EncodedBytes } from '@solana/kit';
import bs58 from 'bs58';
import type { Mocked } from 'vitest';

import { KnownCaip19Id, Network, Networks } from '../../constants/solana';
import { MOCK_SOLANA_KEYRING_ACCOUNT_0 } from '../../test/mocks/solana-keyring-accounts';
import { EXPECTED_FAILED_SWAP_DATA } from '../../test/mocks/transactions-data/failed-swap';
import { EXPECTED_NATIVE_SOL_TRANSFER_DATA } from '../../test/mocks/transactions-data/native-sol-transfer';
import { EXPECTED_NATIVE_SOL_TRANSFER_TO_SELF_DATA } from '../../test/mocks/transactions-data/native-sol-transfer-to-self';
import { EXPECTED_SEND_JUP_TRANSFER_CHECKED_DATA } from '../../test/mocks/transactions-data/send-jup-transfer-checked-to-self';
import { SEND_PLONK_TO_SELF } from '../../test/mocks/transactions-data/send-plonk-to-self';
import { EXPECTED_SEND_SPL_TOKEN_AND_CREATE_TOKEN_ACCOUNT_DATA } from '../../test/mocks/transactions-data/send-spl-token-and-create-token-account';
import { EXPECTED_SEND_USDC_TRANSFER_DATA } from '../../test/mocks/transactions-data/send-usdc-transfer';
import { EXPECTED_SEND_USDC_TRANSFER_TO_SELF_DATA } from '../../test/mocks/transactions-data/send-usdc-transfer-to-self';
import { EXPECTED_SEND_USDC_TRANSFER_TO_SELF_2_DATA } from '../../test/mocks/transactions-data/send-usdc-transfer-to-self-2';
import { EXPECTED_SWAP_A16Z_USDT_SOL_DATA } from '../../test/mocks/transactions-data/swap-a16z-usdt-sol';
import { EXPECTED_SWAP_SOL_TO_OBRIC_DATA } from '../../test/mocks/transactions-data/swap-sol-to-obric';
import { EXPECTED_SWAP_SOL_TO_SAHUR_DATA } from '../../test/mocks/transactions-data/swap-sol-to-sahur';
import { EXPECTED_SWAP_SOL_TO_USDC_DATA } from '../../test/mocks/transactions-data/swap-sol-to-usdc';
import { EXPECTED_SWAP_TRUMP_TO_JUP_DATA } from '../../test/mocks/transactions-data/swap-trump-to-jup';
import { EXPECTED_SWAP_USDC_TO_COBIE_DATA } from '../../test/mocks/transactions-data/swap-usdc-to-cobie';
import { EXPECTED_SWAP_USDC_TO_JUP_DATA } from '../../test/mocks/transactions-data/swap-usdc-to-jup';
import type { SolanaTransaction } from '../../types/solana';
import * as Errors from '../../utils/errors';
import { trackError } from '../../utils/errors';
import logger from '../../utils/logger';
import { tokenAddressToCaip19 } from '../../utils/tokenAddressToCaip19';
import type { AssetsService, TokenHelper } from '../assets';
import { TransactionMapper } from './TransactionMapper';
import { isSpam } from './utils/isSpam';

type WithTransactionMapperCallback<ReturnValue> = (payload: {
  transactionMapper: TransactionMapper;
  mockTokenHelper: Mocked<Pick<TokenHelper, 'amountToUiAmountForMint'>>;
  mockAssetsService: Mocked<Pick<AssetsService, 'getAssetsMetadata'>>;
}) => Promise<ReturnValue> | ReturnValue;

/**
 * Wraps tests by creating a fresh TransactionMapper and fresh mocks.
 *
 * @param testFunction - The test body receiving the TransactionMapper and relevant mocks.
 * @returns The return value of the callback.
 */
async function withTransactionMapper<ReturnValue>(
  testFunction: WithTransactionMapperCallback<ReturnValue>,
): Promise<ReturnValue> {
  const mockTokenHelper: Mocked<Pick<TokenHelper, 'amountToUiAmountForMint'>> =
    {
      amountToUiAmountForMint: vi.fn().mockResolvedValue('1'),
    };

  const mockAssetsService: Mocked<Pick<AssetsService, 'getAssetsMetadata'>> = {
    getAssetsMetadata: vi.fn().mockResolvedValue({}),
  };

  const transactionMapper = new TransactionMapper(
    mockTokenHelper as unknown as TokenHelper,
    mockAssetsService as unknown as AssetsService,
    logger,
  );

  return await testFunction({
    transactionMapper,
    mockTokenHelper,
    mockAssetsService,
  });
}

describe('TransactionMapper', () => {
  let transactionMapper: TransactionMapper;
  let mockTokenHelper: TokenHelper;
  let mockAssetsService: AssetsService;
  const mockAccount = MOCK_SOLANA_KEYRING_ACCOUNT_0;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(Errors, 'trackError').mockResolvedValue('tracked-error-id');

    mockTokenHelper = {
      amountToUiAmountForMint: vi.fn().mockResolvedValue('1'),
    } as unknown as TokenHelper;

    mockAssetsService = {
      getAssetsMetadata: vi.fn().mockResolvedValue({}),
    } as unknown as AssetsService;

    transactionMapper = new TransactionMapper(
      mockTokenHelper,
      mockAssetsService,
      logger,
    );
  });

  describe('mapRpcTransaction', () => {
    it.each([
      ['SOL to OBRIC', EXPECTED_SWAP_SOL_TO_OBRIC_DATA],
      ['TRUMP to JUP', EXPECTED_SWAP_TRUMP_TO_JUP_DATA],
      ['USDC to COBIE', EXPECTED_SWAP_USDC_TO_COBIE_DATA],
    ])(
      'maps a %s swap with lookup accounts without reporting parsing errors',
      async (_, transaction) => {
        const [feePayer] = transaction.transaction.message.accountKeys;
        assert(feePayer);
        const result = await transactionMapper.mapRpcTransaction(
          transaction,
          { ...mockAccount, address: feePayer },
          Network.Mainnet,
        );

        expect(result).not.toBeNull();
        expect(trackError).not.toHaveBeenCalled();
      },
    );

    it('maps native SOL transfers - as a sender', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_NATIVE_SOL_TRANSFER_DATA,
        mockAccount,
        Network.Mainnet,
      );

      expect(result).toStrictEqual({
        id: '2qfNzGs15dt999rt1AUJ7D1oPQaukMPPmHR2u5ZmDo4cVtr1Pr2Dax4Jo7ryTpM8jxjtXLi5NHy4uyr68MVh5my6',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1736500242,
        chain: Network.Mainnet,
        status: 'confirmed',
        type: 'send',
        from: [
          {
            address: 'BLw3RweJmfbTapJRgnPRvd962YDjFYAnVGd1p5hmZ5tP',
            asset: {
              fungible: true,
              type: Networks[Network.Mainnet].nativeToken.caip19Id,
              unit: Networks[Network.Mainnet].nativeToken.symbol,
              amount: '0.1',
            },
          },
        ],
        to: [
          {
            address: 'FDUGdV6bjhvw5gbirXCvqbTSWK9999kcrZcrHoCQzXJK',
            asset: {
              fungible: true,
              type: Networks[Network.Mainnet].nativeToken.caip19Id,
              unit: Networks[Network.Mainnet].nativeToken.symbol,
              amount: '0.1',
            },
          },
        ],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: Networks[Network.Mainnet].nativeToken.caip19Id,
              unit: Networks[Network.Mainnet].nativeToken.symbol,
              amount: '0.000005',
            },
          },
        ],
        events: [
          {
            status: 'confirmed',
            timestamp: 1736500242,
          },
        ],
      });
    });

    it('maps native SOL transfers - as a sender to self', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_NATIVE_SOL_TRANSFER_TO_SELF_DATA,
        mockAccount,
        Network.Mainnet,
      );

      expect(result).toStrictEqual({
        id: '4Ccb8PaSob6JjsyDnoFJfUpJZDJHTwcjnK7MxiyVeMtPSsBGKuaMHEVL1VsXTKWS4w26tAhbc3T78aNELjfN8Zwb',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1741791493,
        chain: Network.Mainnet,
        status: 'confirmed',
        type: 'send',
        from: [
          {
            address: 'BLw3RweJmfbTapJRgnPRvd962YDjFYAnVGd1p5hmZ5tP',
            asset: {
              fungible: true,
              type: Networks[Network.Mainnet].nativeToken.caip19Id,
              unit: Networks[Network.Mainnet].nativeToken.symbol,
              amount: '0.1',
            },
          },
        ],
        to: [
          {
            address: 'BLw3RweJmfbTapJRgnPRvd962YDjFYAnVGd1p5hmZ5tP',
            asset: {
              fungible: true,
              type: Networks[Network.Mainnet].nativeToken.caip19Id,
              unit: Networks[Network.Mainnet].nativeToken.symbol,
              amount: '0.1',
            },
          },
        ],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: Networks[Network.Mainnet].nativeToken.caip19Id,
              unit: Networks[Network.Mainnet].nativeToken.symbol,
              amount: '0.000005',
            },
          },
        ],
        events: [
          {
            status: 'confirmed',
            timestamp: 1741791493,
          },
        ],
      });
    });

    it('maps native SOL transfers - as a receiver', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_NATIVE_SOL_TRANSFER_DATA,
        {
          ...mockAccount,
          address: asAddress('FDUGdV6bjhvw5gbirXCvqbTSWK9999kcrZcrHoCQzXJK'),
        },
        Network.Mainnet,
      );

      expect(result).toStrictEqual({
        id: '2qfNzGs15dt999rt1AUJ7D1oPQaukMPPmHR2u5ZmDo4cVtr1Pr2Dax4Jo7ryTpM8jxjtXLi5NHy4uyr68MVh5my6',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1736500242,
        chain: Network.Mainnet,
        status: 'confirmed',
        type: 'receive',
        from: [
          {
            address: 'BLw3RweJmfbTapJRgnPRvd962YDjFYAnVGd1p5hmZ5tP',
            asset: {
              fungible: true,
              type: Networks[Network.Mainnet].nativeToken.caip19Id,
              unit: Networks[Network.Mainnet].nativeToken.symbol,
              amount: '0.1',
            },
          },
        ],
        to: [
          {
            address: 'FDUGdV6bjhvw5gbirXCvqbTSWK9999kcrZcrHoCQzXJK',
            asset: {
              fungible: true,
              type: Networks[Network.Mainnet].nativeToken.caip19Id,
              unit: Networks[Network.Mainnet].nativeToken.symbol,
              amount: '0.1',
            },
          },
        ],
        fees: [],
        events: [
          {
            status: 'confirmed',
            timestamp: 1736500242,
          },
        ],
      });
    });

    it.each([
      {
        description: 'less than',
        receivedLamports: 1n,
        expectedAmount: '0.000000001',
      },
      {
        description: 'equal to',
        receivedLamports: 5000n,
        expectedAmount: '0.000005',
      },
      {
        description: 'greater than',
        receivedLamports: 10000n,
        expectedAmount: '0.00001',
      },
    ])(
      'maps incoming native SOL for the fee payer when the received amount is $description the transaction fee',
      async ({ receivedLamports, expectedAmount }) => {
        await withTransactionMapper(
          async ({ transactionMapper: freshTransactionMapper }) => {
            const feeLamports = 5000n;
            const feePayerPreBalance = 1000000n;
            const counterpartyPreBalance = receivedLamports;
            const [feePayerAddress, counterpartyAddress] =
              EXPECTED_NATIVE_SOL_TRANSFER_DATA.transaction.message.accountKeys;

            const result = await freshTransactionMapper.mapRpcTransaction(
              {
                ...EXPECTED_NATIVE_SOL_TRANSFER_DATA,
                meta: {
                  ...EXPECTED_NATIVE_SOL_TRANSFER_DATA.meta,
                  // eslint-disable-next-line id-denylist
                  err: null,
                  fee: lamports(feeLamports),
                  preBalances: [
                    lamports(feePayerPreBalance),
                    lamports(counterpartyPreBalance),
                    lamports(1n),
                  ],
                  postBalances: [
                    lamports(
                      feePayerPreBalance - feeLamports + receivedLamports,
                    ),
                    lamports(0n),
                    lamports(1n),
                  ],
                },
                transaction: {
                  ...EXPECTED_NATIVE_SOL_TRANSFER_DATA.transaction,
                  message: {
                    ...EXPECTED_NATIVE_SOL_TRANSFER_DATA.transaction.message,
                    instructions: [],
                  },
                },
              },
              mockAccount,
              Network.Mainnet,
            );

            expect(result).toMatchObject({
              type: 'receive',
              from: [
                {
                  address: counterpartyAddress,
                  asset: {
                    amount: expectedAmount,
                    fungible: true,
                    type: Networks[Network.Mainnet].nativeToken.caip19Id,
                    unit: Networks[Network.Mainnet].nativeToken.symbol,
                  },
                },
              ],
              to: [
                {
                  address: feePayerAddress,
                  asset: {
                    amount: expectedAmount,
                    fungible: true,
                    type: Networks[Network.Mainnet].nativeToken.caip19Id,
                    unit: Networks[Network.Mainnet].nativeToken.symbol,
                  },
                },
              ],
            });
          },
        );
      },
    );

    it('does not treat a transaction-fee-only SOL balance decrease as a native SOL transfer', async () => {
      await withTransactionMapper(
        async ({ transactionMapper: freshTransactionMapper }) => {
          const feeLamports = 5000n;
          const feePayerPreBalance = 1000000n;

          const result = await freshTransactionMapper.mapRpcTransaction(
            {
              ...EXPECTED_NATIVE_SOL_TRANSFER_DATA,
              meta: {
                ...EXPECTED_NATIVE_SOL_TRANSFER_DATA.meta,
                // eslint-disable-next-line id-denylist
                err: null,
                fee: lamports(feeLamports),
                preBalances: [
                  lamports(feePayerPreBalance),
                  lamports(0n),
                  lamports(1n),
                ],
                postBalances: [
                  lamports(feePayerPreBalance - feeLamports),
                  lamports(0n),
                  lamports(1n),
                ],
              },
              transaction: {
                ...EXPECTED_NATIVE_SOL_TRANSFER_DATA.transaction,
                message: {
                  ...EXPECTED_NATIVE_SOL_TRANSFER_DATA.transaction.message,
                  instructions: [],
                },
              },
            },
            mockAccount,
            Network.Mainnet,
          );

          expect(result).toMatchObject({
            type: 'unknown',
            from: [],
            to: [],
          });
        },
      );
    });

    it('maps native SOL transfers - failure', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        {
          ...EXPECTED_NATIVE_SOL_TRANSFER_DATA,
          meta: {
            ...EXPECTED_NATIVE_SOL_TRANSFER_DATA.meta,
            // eslint-disable-next-line id-denylist
            err: {
              DuplicateInstruction: 1,
            },
            status: {
              Err: {
                DuplicateInstruction: 1,
              },
            },
          },
        },
        mockAccount,
        Network.Mainnet,
      );

      expect(result).toStrictEqual({
        id: '2qfNzGs15dt999rt1AUJ7D1oPQaukMPPmHR2u5ZmDo4cVtr1Pr2Dax4Jo7ryTpM8jxjtXLi5NHy4uyr68MVh5my6',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1736500242,
        chain: Network.Mainnet,
        status: 'failed',
        type: 'unknown',
        from: [
          {
            address: 'BLw3RweJmfbTapJRgnPRvd962YDjFYAnVGd1p5hmZ5tP',
            asset: {
              amount: '0.1',
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
            },
          },
        ],
        to: [
          {
            address: 'FDUGdV6bjhvw5gbirXCvqbTSWK9999kcrZcrHoCQzXJK',
            asset: {
              amount: '0.1',
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
            },
          },
        ],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: Networks[Network.Mainnet].nativeToken.caip19Id,
              unit: Networks[Network.Mainnet].nativeToken.symbol,
              amount: '0.000005',
            },
          },
        ],
        events: [
          {
            status: 'failed',
            timestamp: 1736500242,
          },
        ],
      });
    });

    it('tracks mapping errors', async () => {
      const invalidTransaction = {
        ...EXPECTED_NATIVE_SOL_TRANSFER_DATA,
        transaction: {
          ...EXPECTED_NATIVE_SOL_TRANSFER_DATA.transaction,
          signatures: [],
        },
      } as unknown as SolanaTransaction;

      expect(
        await transactionMapper.mapRpcTransaction(
          invalidTransaction,
          mockAccount,
          Network.Mainnet,
        ),
      ).toBeNull();

      expect(trackError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Transaction ID is required',
        }),
      );
    });

    it('maps SPL token transfers - as a sender', async () => {
      vi.spyOn(mockTokenHelper, 'amountToUiAmountForMint').mockResolvedValue(
        '0.01',
      );

      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SEND_USDC_TRANSFER_DATA,
        mockAccount,
        Network.Devnet,
      );

      expect(result).toStrictEqual({
        id: '3Zj5XkvE1Uec1frjue6SK2ND2cqhKPvPkZ1ZFPwo2v9iL4NX4b4WWG1wPNEQdnJJU8sVx7MMHjSH1HxoR21vEjoV',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1736502537,
        chain: Network.Devnet,
        status: 'confirmed',
        type: 'send',
        from: [
          {
            address: 'BLw3RweJmfbTapJRgnPRvd962YDjFYAnVGd1p5hmZ5tP',
            asset: {
              fungible: true,
              type: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/token:4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
              unit: '',
              amount: '0.01',
            },
          },
        ],
        to: [
          {
            address: 'BXT1K8kzYXWMi6ihg7m9UqiHW4iJbJ69zumELHE9oBLe',
            asset: {
              fungible: true,
              type: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/token:4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
              unit: '',
              amount: '0.01',
            },
          },
        ],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: Networks[Network.Devnet].nativeToken.caip19Id,
              unit: Networks[Network.Devnet].nativeToken.symbol,
              amount: '0.000005',
            },
          },
        ],
        events: [
          {
            status: 'confirmed',
            timestamp: 1736502537,
          },
        ],
      });
    });

    it.each([
      {
        description: 'less than',
        receivedLamports: 1n,
        expectedAmount: '0.000000001',
      },
      {
        description: 'equal to',
        receivedLamports: 5000n,
        expectedAmount: '0.000005',
      },
      {
        description: 'greater than',
        receivedLamports: 10000n,
        expectedAmount: '0.00001',
      },
    ])(
      'classifies an SPL token to native SOL transaction as a swap when incoming SOL is $description the transaction fee',
      async ({ receivedLamports, expectedAmount }) => {
        await withTransactionMapper(
          async ({
            mockTokenHelper: freshMockTokenHelper,
            transactionMapper: freshTransactionMapper,
          }) => {
            freshMockTokenHelper.amountToUiAmountForMint.mockResolvedValue(
              '0.01',
            );

            const feeLamports = 5000n;
            const feePayerPreBalance = 1000000n;
            const counterpartyPreBalance = 2039280n;
            const [feePayerAddress] =
              EXPECTED_SEND_USDC_TRANSFER_DATA.transaction.message.accountKeys;

            const result = await freshTransactionMapper.mapRpcTransaction(
              {
                ...EXPECTED_SEND_USDC_TRANSFER_DATA,
                meta: {
                  ...EXPECTED_SEND_USDC_TRANSFER_DATA.meta,
                  // eslint-disable-next-line id-denylist
                  err: null,
                  fee: lamports(feeLamports),
                  preBalances: [
                    lamports(feePayerPreBalance),
                    lamports(counterpartyPreBalance),
                    lamports(2039280n),
                    lamports(934087680n),
                  ],
                  postBalances: [
                    lamports(
                      feePayerPreBalance - feeLamports + receivedLamports,
                    ),
                    lamports(counterpartyPreBalance - receivedLamports),
                    lamports(2039280n),
                    lamports(934087680n),
                  ],
                },
              },
              mockAccount,
              Network.Devnet,
            );

            expect(result).toMatchObject({
              type: 'swap',
              from: [
                {
                  address: feePayerAddress,
                  asset: {
                    amount: '0.01',
                    fungible: true,
                    type: `${Network.Devnet}/token:4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`,
                    unit: '',
                  },
                },
              ],
              to: [
                {
                  address: feePayerAddress,
                  asset: {
                    amount: expectedAmount,
                    fungible: true,
                    type: Networks[Network.Devnet].nativeToken.caip19Id,
                    unit: Networks[Network.Devnet].nativeToken.symbol,
                  },
                },
              ],
            });
          },
        );
      },
    );

    it('maps SPL token transfers - as a sender to self', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SEND_USDC_TRANSFER_TO_SELF_DATA,
        mockAccount,
        Network.Devnet,
      );

      expect(result).toStrictEqual({
        id: 'fFSAjDzu7CdhzVUUC7DMKf7xuuVn8cZ8njPnpjkTBMHo4Y43SZto2GDuy123yKDoTieihPfDHvBpysE7Eh9aPmH',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1741796354,
        chain: Network.Devnet,
        status: 'confirmed',
        type: 'send',
        from: [
          {
            address: 'BLw3RweJmfbTapJRgnPRvd962YDjFYAnVGd1p5hmZ5tP',
            asset: {
              fungible: true,
              type: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/token:4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
              unit: '',
              amount: '1',
            },
          },
        ],
        to: [
          {
            address: 'BLw3RweJmfbTapJRgnPRvd962YDjFYAnVGd1p5hmZ5tP',
            asset: {
              fungible: true,
              type: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/token:4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
              unit: '',
              amount: '1',
            },
          },
        ],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: Networks[Network.Devnet].nativeToken.caip19Id,
              unit: Networks[Network.Devnet].nativeToken.symbol,
              amount: '0.000005',
            },
          },
        ],
        events: [
          {
            status: 'confirmed',
            timestamp: 1741796354,
          },
        ],
      });
    });

    it('maps SPL token transfers - as a sender to self II', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SEND_USDC_TRANSFER_TO_SELF_2_DATA,
        {
          ...mockAccount,
          address: asAddress('FQT9SSwEZ6UUQxsmTzgt5JzjrS4M5zm13M1QiYF8TEo6'),
        },
        Network.Devnet,
      );

      expect(result).toStrictEqual({
        id: 'LPaVYsnhx2q9yTeU7bf5vLESBdm6BYatMSdZqt6CYy8wcX5YFm6rNKZLXJqRA7jyq2w3nbEqfB4qgCFSGS1L6GT',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1747059490,
        chain: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
        status: 'confirmed',
        type: 'send',
        from: [
          {
            address: 'FQT9SSwEZ6UUQxsmTzgt5JzjrS4M5zm13M1QiYF8TEo6',
            asset: {
              fungible: true,
              type: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
              unit: '',
              amount: '1',
            },
          },
          {
            address: 'FQT9SSwEZ6UUQxsmTzgt5JzjrS4M5zm13M1QiYF8TEo6',
            asset: {
              amount: '0.00203928',
              fungible: true,
              type: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/slip44:501',
              unit: 'SOL',
            },
          },
        ],
        to: [
          {
            address: '9fE6zKgca6K2EEa3yjbcq7zGMusUNqSQeWQNL2YDZ2Yi',
            asset: {
              fungible: true,
              type: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
              unit: '',
              amount: '1',
            },
          },
          {
            address: 'FrbudWWrsiv5deKG483U91njmeFPV45s3DQUfjhDD2BZ',
            asset: {
              amount: '0.00203928',
              fungible: true,
              type: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/slip44:501',
              unit: 'SOL',
            },
          },
        ],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/slip44:501',
              unit: 'SOL',
              amount: '0.000005',
            },
          },
          {
            type: 'priority',
            asset: {
              fungible: true,
              type: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/slip44:501',
              unit: 'SOL',
              amount: '0.00000027',
            },
          },
        ],
        events: [{ status: 'confirmed', timestamp: 1747059490 }],
      });
    });

    it('maps SPL token transfers - as a receiver', async () => {
      vi.spyOn(mockTokenHelper, 'amountToUiAmountForMint').mockResolvedValue(
        '0.01',
      );

      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SEND_USDC_TRANSFER_DATA,
        {
          ...mockAccount,
          address: asAddress('BXT1K8kzYXWMi6ihg7m9UqiHW4iJbJ69zumELHE9oBLe'),
        },
        Network.Devnet,
      );

      expect(result).toStrictEqual({
        id: '3Zj5XkvE1Uec1frjue6SK2ND2cqhKPvPkZ1ZFPwo2v9iL4NX4b4WWG1wPNEQdnJJU8sVx7MMHjSH1HxoR21vEjoV',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1736502537,
        chain: Network.Devnet,
        status: 'confirmed',
        type: 'receive',
        from: [
          {
            address: 'BLw3RweJmfbTapJRgnPRvd962YDjFYAnVGd1p5hmZ5tP',
            asset: {
              fungible: true,
              type: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/token:4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
              unit: '',
              amount: '0.01',
            },
          },
        ],
        to: [
          {
            address: 'BXT1K8kzYXWMi6ihg7m9UqiHW4iJbJ69zumELHE9oBLe',
            asset: {
              fungible: true,
              type: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/token:4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
              unit: '',
              amount: '0.01',
            },
          },
        ],
        fees: [],
        events: [
          {
            status: 'confirmed',
            timestamp: 1736502537,
          },
        ],
      });
    });

    it('maps SPL token transfers - using TransferChecked', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SEND_JUP_TRANSFER_CHECKED_DATA,
        {
          ...mockAccount,
          address: asAddress('DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa'),
        },
        Network.Mainnet,
      );

      expect(result).toStrictEqual({
        id: '4zvFGpqjihSXgHdw6ymHA8hVfyHURNPwASz4FS4c9wADCMSooojx8k42EUuhoDiGGM73SixUcNXafgnuM5dnKHfH',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1742387710,
        chain: Network.Mainnet,
        status: 'confirmed',
        type: 'send',
        from: [
          {
            address: 'DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
              unit: '',
              amount: '1',
            },
          },
        ],
        to: [
          {
            address: 'DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
              unit: '',
              amount: '1',
            },
          },
        ],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000005',
            },
          },
          {
            type: 'priority',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000075001',
            },
          },
        ],
        events: [{ status: 'confirmed', timestamp: 1742387710 }],
      });
    });

    it('maps SPL token transfers - where sender has his token account created', async () => {
      vi.spyOn(mockTokenHelper, 'amountToUiAmountForMint').mockResolvedValue(
        '0.01',
      );

      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SEND_SPL_TOKEN_AND_CREATE_TOKEN_ACCOUNT_DATA,
        {
          ...mockAccount,
          address: asAddress('BYh4CfuGDvFMKaZp3RPmkw9y6qg3sWukA2TiGJDeLKZi'),
        },
        Network.Mainnet,
      );

      expect(result).toStrictEqual({
        id: '4G24SgaZ3gU92HAB8xwSVg6WXS7NcGtUpHMnQ5RTwBw9bG5x8y6co5TzqqPXbExovY2NAuPjE9393TCHFZVhS8K9',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1745927033,
        chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        status: 'confirmed',
        type: 'receive',
        from: [
          {
            address: 'EMmTjuHsYCYX7vgPcQ2QVbNwYAwcvGoSMCEaHKc19DdE',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:HeLp6NuQkmYB4pYWo2zYs22mESHXPQYzXbB8n4V98jwC',
              unit: '',
              amount: '0.01',
            },
          },
          {
            address: 'EMmTjuHsYCYX7vgPcQ2QVbNwYAwcvGoSMCEaHKc19DdE',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.00207408',
            },
          },
        ],
        to: [
          {
            address: 'BYh4CfuGDvFMKaZp3RPmkw9y6qg3sWukA2TiGJDeLKZi',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:HeLp6NuQkmYB4pYWo2zYs22mESHXPQYzXbB8n4V98jwC',
              unit: '',
              amount: '0.01',
            },
          },
        ],
        fees: [],
        events: [{ status: 'confirmed', timestamp: 1745927033 }],
      });
    });

    it.todo('maps SPL token transfers - failure');

    it('maps swaps - #1 USDC -> Cobie', async () => {
      vi.spyOn(mockTokenHelper, 'amountToUiAmountForMint')
        .mockResolvedValueOnce('0.01')
        .mockResolvedValueOnce('12345') // any value, it's not used
        .mockResolvedValueOnce('2583.728601');

      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SWAP_USDC_TO_COBIE_DATA,
        {
          ...mockAccount,
          address: asAddress('DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa'),
        },
        Network.Mainnet,
      );

      /**
       * Mainnet - Swap
       * Transaction: 2pfnv4drhnitfzCFKxiRoJMzFQpG7wZ9mpRQVk7xm5TQ27g6FZH95HVF6KgwQBS872yGtyhuq57jXXS1y29ub11
       *
       * Fee Payer:
       * DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa pays 0.000074798 SOL
       *
       * Senders:
       * DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa sends 0.01 USDC
       *
       * Receivers:
       * DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa gets 2583.728601 Cobie
       */
      expect(result).toStrictEqual({
        id: '2pfnv4drhnitfzCFKxiRoJMzFQpG7wZ9mpRQVk7xm5TQ27g6FZH95HVF6KgwQBS872yGtyhuq57jXXS1y29ub11',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1740480781,
        chain: Network.Mainnet,
        status: 'confirmed',
        type: 'swap',
        from: [
          {
            address: 'DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa',
            asset: {
              fungible: true,
              type: `${Network.Mainnet}/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`,
              unit: '',
              amount: '0.01',
            },
          },
        ],
        to: [
          {
            address: 'DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa',
            asset: {
              fungible: true,
              type: `${Network.Mainnet}/token:HaMv3cdfDW6357yjpDur6kb6w52BUPJrMJpR76tjpump`,
              unit: '',
              amount: '2583.728601',
            },
          },
          {
            address: 'DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa',
            asset: {
              amount: '0.000000008',
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
            },
          },
        ],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: Networks[Network.Mainnet].nativeToken.caip19Id,
              unit: Networks[Network.Mainnet].nativeToken.symbol,
              amount: '0.000005',
            },
          },
          {
            type: 'priority',
            asset: {
              fungible: true,
              type: Networks[Network.Mainnet].nativeToken.caip19Id,
              unit: Networks[Network.Mainnet].nativeToken.symbol,
              amount: '0.000069798',
            },
          },
        ],
        events: [{ status: 'confirmed', timestamp: 1740480781 }],
      });
    });

    it('maps swaps - #2 USDC -> JUP', async () => {
      vi.spyOn(mockTokenHelper, 'amountToUiAmountForMint')
        .mockResolvedValueOnce('1.1')
        .mockResolvedValueOnce('2.143812');

      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SWAP_USDC_TO_JUP_DATA,
        {
          ...mockAccount,
          address: asAddress('DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa'),
        },
        Network.Mainnet,
      );

      /**
       * Mainnet - Swap
       * Transaction: 5LuTa5k9UvgM2eJknVUD9MjfcmcTP7nvFrCedU8d7ZLXCHbrrwqhXDQYTSfncm1wTSNFPZj3Y4cRkWC8CLG6Zcvh
       *
       * Fee Payer:
       * DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa pays 0.00008 SOL
       *
       * Senders:
       * DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa sends 1.1 USDC
       *
       * Receivers:
       * DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa gets 2.143812 JUP
       */
      expect(result).toStrictEqual({
        id: '5LuTa5k9UvgM2eJknVUD9MjfcmcTP7nvFrCedU8d7ZLXCHbrrwqhXDQYTSfncm1wTSNFPZj3Y4cRkWC8CLG6Zcvh',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1742297902,
        chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        status: 'confirmed',
        type: 'swap',
        from: [
          {
            address: 'DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
              unit: '',
              amount: '1.1',
            },
          },
        ],
        to: [
          {
            address: 'DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
              unit: '',
              amount: '2.143812',
            },
          },
        ],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000005',
            },
          },
          {
            type: 'priority',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000075001',
            },
          },
        ],
        events: [{ status: 'confirmed', timestamp: 1742297902 }],
      });
    });

    it('maps swaps - #3 A16Z -> USDT -> SOL', async () => {
      vi.spyOn(mockTokenHelper, 'amountToUiAmountForMint')
        .mockResolvedValueOnce('1234') // any value, it's not used
        .mockResolvedValueOnce('1234') // any value, it's not used
        .mockResolvedValueOnce('1234') // any value, it's not used
        .mockResolvedValueOnce('0.000028168')
        .mockResolvedValueOnce('0.021898077');

      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SWAP_A16Z_USDT_SOL_DATA,
        {
          ...mockAccount,
          address: asAddress('FQT9SSwEZ6UUQxsmTzgt5JzjrS4M5zm13M1QiYF8TEo6'),
        },
        Network.Mainnet,
      );

      expect(result).toStrictEqual({
        id: 'JiqYGkWcYu8GxPZsMdXDnA8tkZvHnHVmNuKr4JYBErm4rgQWssdHCkbe8MzwwNGndyvyNYaaY5vvMhUMPNiQX9u',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1745425114,
        chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        status: 'confirmed',
        type: 'swap',
        from: [
          {
            address: 'FQT9SSwEZ6UUQxsmTzgt5JzjrS4M5zm13M1QiYF8TEo6',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:HeLp6NuQkmYB4pYWo2zYs22mESHXPQYzXbB8n4V98jwC',
              unit: '',
              amount: '0.021898077',
            },
          },
        ],
        to: [
          {
            address: 'FQT9SSwEZ6UUQxsmTzgt5JzjrS4M5zm13M1QiYF8TEo6',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000028168',
            },
          },
        ],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000005',
            },
          },
          {
            type: 'priority',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000017342',
            },
          },
        ],
        events: [{ status: 'confirmed', timestamp: 1745425114 }],
      });
    });

    it('maps swaps - #4 TRUMP -> USDC -> WSOL -> JUP', async () => {
      vi.spyOn(mockTokenHelper, 'amountToUiAmountForMint')
        .mockResolvedValueOnce('0.000437')
        .mockResolvedValueOnce('0.05')
        .mockResolvedValueOnce('1.265445')
        .mockResolvedValueOnce('0.003679489')
        .mockResolvedValueOnce('0.543506')
        .mockResolvedValueOnce('0.049563')
        .mockResolvedValueOnce('0.543506')
        .mockResolvedValueOnce('0.003679489')
        .mockResolvedValueOnce('1.265445');

      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SWAP_TRUMP_TO_JUP_DATA,
        {
          ...mockAccount,
          address: asAddress('8VCfQcnssNJznDqDoDDuzoKhdxgZWwwe5ikcKbAVWet5'),
        },
        Network.Mainnet,
      );

      expect(result).toStrictEqual({
        id: '4VhDRLUK5QDZ6kgN9PCeEoztUraCibwYA3XaLZUKhfwWxqeN96Qg7Ep4w2j5C1VtggbuU6dqkGczGC537byu9hG3',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1746657467,
        chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        status: 'confirmed',
        type: 'swap',
        from: [
          {
            address: '8VCfQcnssNJznDqDoDDuzoKhdxgZWwwe5ikcKbAVWet5',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN',
              unit: '',
              amount: '0.05',
            },
          },
          {
            address: '8VCfQcnssNJznDqDoDDuzoKhdxgZWwwe5ikcKbAVWet5',
            asset: {
              amount: '0.00203928',
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
            },
          },
        ],
        to: [
          {
            address: '8VCfQcnssNJznDqDoDDuzoKhdxgZWwwe5ikcKbAVWet5',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
              unit: '',
              amount: '1.265445',
            },
          },
        ],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000005',
            },
          },
          {
            type: 'priority',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000036876',
            },
          },
        ],
        events: [{ status: 'confirmed', timestamp: 1746657467 }],
      });
    });

    it('maps swaps - #5 SOL -> Sahur, uses swap balance to swap as well as create ATA', async () => {
      vi.spyOn(mockTokenHelper, 'amountToUiAmountForMint')
        .mockResolvedValueOnce('4036.960523')
        .mockResolvedValueOnce('0.01')
        .mockResolvedValueOnce('4036.960523')
        .mockResolvedValueOnce('4036.960523');

      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SWAP_SOL_TO_SAHUR_DATA,
        {
          ...mockAccount,
          address: asAddress('FQT9SSwEZ6UUQxsmTzgt5JzjrS4M5zm13M1QiYF8TEo6'),
        },
        Network.Mainnet,
      );

      expect(result).toStrictEqual({
        id: 'QfFVu1P4ji8EFTor4BcRYS84wipv2RJDhyzi3w3YQgv1D8mxz2RhF9cKxi4k6DZdtzDRPL6a346HboDUAsSUCfV',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1747062836,
        chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        status: 'confirmed',
        type: 'swap',
        from: [
          {
            address: 'FQT9SSwEZ6UUQxsmTzgt5JzjrS4M5zm13M1QiYF8TEo6',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.01203928',
            },
          },
        ],
        to: [
          {
            address: 'FQT9SSwEZ6UUQxsmTzgt5JzjrS4M5zm13M1QiYF8TEo6',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:DNrmDMs2czDaAwgzg2BmvM7Jn5ZqA6VN5huRqCrSpump',
              unit: '',
              amount: '4036.960523',
            },
          },
        ],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000005',
            },
          },
          {
            type: 'priority',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000006785',
            },
          },
        ],
        events: [{ status: 'confirmed', timestamp: 1747062836 }],
      });
    });

    // TODO: An interesting edge case that our current mapping logic doesn't handle well
    // We end this transaction with more of all assets than we started with meaning
    // we think it's a receive transaction but it's not, it's actually a Swap.
    // https://solscan.io/tx/2m8z8uPZyoZwQpissDbhSfW5XDTFmpc7cSFithc5e1w8iCwFcvVkxHeaVhgFSdgUPb5cebbKGjuu48JMLPjfEATr
    it.skip('maps swaps - #6 SOL -> USDC', async () => {
      vi.spyOn(mockTokenHelper, 'amountToUiAmountForMint')
        .mockResolvedValueOnce('0.167225')
        .mockResolvedValueOnce('0.00099125')
        .mockResolvedValueOnce('0.167225');

      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SWAP_SOL_TO_USDC_DATA,
        {
          ...mockAccount,
          address: asAddress('3xTPAZxmpwd8GrNEKApaTw6VH4jqJ31WFXUvQzgwhR7c'),
        },
        Network.Mainnet,
      );

      expect(result).toStrictEqual({
        id: '2X4vKsDS56avumw6jh6Z5wj28GNvK5UkMfY1Ta2Mtouic886EGAraa1gsCJ5rkXyHCeL9p2wHRty3QHAhjf352Dp',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1748539118,
        chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        status: 'confirmed',
        type: 'swap',
        from: [
          {
            address: '3xTPAZxmpwd8GrNEKApaTw6VH4jqJ31WFXUvQzgwhR7c',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.00099125',
            },
          },
        ],
        to: [
          {
            address: '3xTPAZxmpwd8GrNEKApaTw6VH4jqJ31WFXUvQzgwhR7c',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
              unit: '',
              amount: '0.167225',
            },
          },
        ],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000005',
            },
          },
          {
            type: 'priority',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000010072',
            },
          },
        ],
        events: [{ status: 'confirmed', timestamp: 1748539118 }],
      });
    });

    it.skip('maps swaps - #7 SOL -> OBRIC', async () => {
      vi.spyOn(mockTokenHelper, 'amountToUiAmountForMint')
        .mockResolvedValueOnce('4')
        .mockResolvedValueOnce('0.00875')
        .mockResolvedValueOnce('0.005903984')
        .mockResolvedValueOnce('0.99125');

      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SWAP_SOL_TO_OBRIC_DATA,
        {
          ...mockAccount,
          address: asAddress('3xTPAZxmpwd8GrNEKApaTw6VH4jqJ31WFXUvQzgwhR7c'),
        },
        Network.Mainnet,
      );

      expect(result).toStrictEqual({
        id: '28rWme56aMyaP8oX18unFeZg65iyDEhjLhvMBpxyFgKcn38P37ZRsssSZoHDCCr5xUfwfpqsVSSBoShLitHQLdrr',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1748545222,
        chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        status: 'confirmed',
        type: 'swap',
        from: [
          {
            address: '3xTPAZxmpwd8GrNEKApaTw6VH4jqJ31WFXUvQzgwhR7c',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
              unit: 'SOL',
              amount: '0.99125',
            },
          },
        ],
        to: [
          {
            address: '3xTPAZxmpwd8GrNEKApaTw6VH4jqJ31WFXUvQzgwhR7c',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: '',
              amount: '0.005903984',
            },
          },
        ],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000005',
            },
          },
          {
            type: 'priority',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.00001212',
            },
          },
        ],
        events: [{ status: 'confirmed', timestamp: 1748545222 }],
      });
    });

    it('maps swaps - failure', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_FAILED_SWAP_DATA,
        {
          ...mockAccount,
          address: asAddress('8VCfQcnssNJznDqDoDDuzoKhdxgZWwwe5ikcKbAVWet5'),
        },
        Network.Mainnet,
      );

      expect(result).toStrictEqual({
        id: '43VK3TtYjN21VG13f2EPvNJxmML38GB8QbTDVtFifzeDW3LQpmLtFdLjERAKwy3k4RUe4Hizmdrj4Nyjm5vYKDBx',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1747040326,
        chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        status: 'failed',
        type: 'unknown',
        from: [
          {
            address: '8A4AptCThfbuknsbteHgGKXczfJpfjuVA9SLTSGaaLGC',
            asset: {
              amount: '0.006',
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
            },
          },
        ],
        to: [
          {
            address: '34FKjAdVcTax2DHqV2XnbXa9J3zmyKcFuFKWbcmgxjgm',
            asset: {
              amount: '0',
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
            },
          },
          {
            address: '4cLUBQKZgCv2AqGXbh8ncGhrDRcicUe3WSDzjgPY2oTA',
            asset: {
              amount: '0.0000525',
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
            },
          },
          {
            address: '9QQjgi73MnaeeMvUYZr9LTaZj4dt3ktstUF8s25zfiJ1',
            asset: {
              amount: '0.0059475',
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
            },
          },
        ],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000005',
            },
          },
          {
            type: 'priority',
            asset: {
              fungible: true,
              type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              unit: 'SOL',
              amount: '0.000515451',
            },
          },
        ],
        events: [{ status: 'failed', timestamp: 1747040326 }],
      });
    });

    it('returns null if the transaction has no signatures', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        {
          ...EXPECTED_NATIVE_SOL_TRANSFER_DATA,
          transaction: {
            ...EXPECTED_NATIVE_SOL_TRANSFER_DATA.transaction,
            signatures: [],
          },
        },
        mockAccount,
        Network.Mainnet,
      );

      expect(result).toBeNull();
    });

    it('parses empty token balances', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        {
          ...EXPECTED_SEND_USDC_TRANSFER_DATA,
          meta: {
            ...EXPECTED_SEND_USDC_TRANSFER_DATA.meta,
            preTokenBalances: [],
            postTokenBalances: [],
          } as SolanaTransaction['meta'],
        },
        mockAccount,
        Network.Devnet,
      );

      expect(result).toStrictEqual({
        id: '3Zj5XkvE1Uec1frjue6SK2ND2cqhKPvPkZ1ZFPwo2v9iL4NX4b4WWG1wPNEQdnJJU8sVx7MMHjSH1HxoR21vEjoV',
        account: '4b445722-6766-4f99-ade5-c2c9295f21d0',
        timestamp: 1736502537,
        chain: Network.Devnet,
        status: 'confirmed',
        type: 'unknown',
        from: [],
        to: [],
        fees: [
          {
            type: 'base',
            asset: {
              fungible: true,
              type: Networks[Network.Devnet].nativeToken.caip19Id,
              unit: Networks[Network.Devnet].nativeToken.symbol,
              amount: '0.000005',
            },
          },
        ],
        events: [
          {
            status: 'confirmed',
            timestamp: 1736502537,
          },
        ],
      });
    });

    it('correctly parses a token send to self with Transfer instruction on token program', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SEND_USDC_TRANSFER_TO_SELF_DATA,
        mockAccount,
        Network.Devnet,
      );

      expect(result?.from).toStrictEqual([
        {
          address: 'BLw3RweJmfbTapJRgnPRvd962YDjFYAnVGd1p5hmZ5tP',
          asset: {
            amount: '1',
            fungible: true,
            type: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/token:4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
            unit: '',
          },
        },
      ]);

      expect(result?.to).toStrictEqual([
        {
          address: 'BLw3RweJmfbTapJRgnPRvd962YDjFYAnVGd1p5hmZ5tP',
          asset: {
            amount: '1',
            fungible: true,
            type: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/token:4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
            unit: '',
          },
        },
      ]);
    });

    it('correctly parses a token send to self with TransferChecked instruction on token2022 program', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        SEND_PLONK_TO_SELF,
        {
          ...mockAccount,
          address: asAddress('8A4AptCThfbuknsbteHgGKXczfJpfjuVA9SLTSGaaLGC'),
        },
        Network.Mainnet,
      );

      expect(result?.from).toStrictEqual([
        {
          address: '8A4AptCThfbuknsbteHgGKXczfJpfjuVA9SLTSGaaLGC',
          asset: {
            amount: '36',
            fungible: true,
            type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:HeqCcMjmuV5s25J49YiJyT6bD5qWLkP88YPajBySniaV',
            unit: '',
          },
        },
      ]);

      expect(result?.to).toStrictEqual([
        {
          address: '8A4AptCThfbuknsbteHgGKXczfJpfjuVA9SLTSGaaLGC',
          asset: {
            amount: '36',
            fungible: true,
            type: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:HeqCcMjmuV5s25J49YiJyT6bD5qWLkP88YPajBySniaV',
            unit: '',
          },
        },
      ]);
    });
  });

  describe('zero amount native transfers', () => {
    const SENDER = 'BLw3RweJmfbTapJRgnPRvd962YDjFYAnVGd1p5hmZ5tP';
    const RECIPIENT = 'FDUGdV6bjhvw5gbirXCvqbTSWK9999kcrZcrHoCQzXJK';

    const encodeInstructionData = (
      opcode: number,
      amount = 0n,
    ): Base58EncodedBytes => {
      const bytes = new Uint8Array(12);
      new DataView(bytes.buffer).setUint32(0, opcode, true);
      new DataView(bytes.buffer).setBigUint64(4, amount, true);
      return bs58.encode(bytes) as Base58EncodedBytes;
    };

    /**
     * Builds a transaction in which only the fee was deducted from the sender,
     * so balance diffs find no movements.
     *
     * @param overrides - Overrides for the instruction, account keys and meta.
     * @param overrides.instruction - The instruction to use.
     * @param overrides.accountKeys - The account keys to use.
     * @param overrides.loadedAddresses - The loaded addresses to use.
     * @returns The transaction.
     */
    const buildZeroTransfer = (
      overrides: {
        instruction?: Partial<
          SolanaTransaction['transaction']['message']['instructions'][number]
        >;
        accountKeys?: SolanaTransaction['transaction']['message']['accountKeys'];
        loadedAddresses?: NonNullable<
          SolanaTransaction['meta']
        >['loadedAddresses'];
      } = {},
    ): SolanaTransaction => ({
      ...EXPECTED_NATIVE_SOL_TRANSFER_DATA,
      meta: {
        ...EXPECTED_NATIVE_SOL_TRANSFER_DATA.meta,
        postBalances: [lamports(3383865040n), lamports(0n), lamports(1n)],
        loadedAddresses: overrides.loadedAddresses,
      } as SolanaTransaction['meta'],
      transaction: {
        ...EXPECTED_NATIVE_SOL_TRANSFER_DATA.transaction,
        message: {
          ...EXPECTED_NATIVE_SOL_TRANSFER_DATA.transaction.message,
          accountKeys:
            overrides.accountKeys ??
            EXPECTED_NATIVE_SOL_TRANSFER_DATA.transaction.message.accountKeys,
          instructions: [
            {
              accounts: [0, 1],
              data: encodeInstructionData(2),
              programIdIndex: 2,
              stackHeight: null,
              ...overrides.instruction,
            },
          ],
        },
      },
    });

    it('maps a 0 SOL transfer as a send', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        buildZeroTransfer(),
        mockAccount,
        Network.Mainnet,
      );

      expect(result?.type).toBe('send');
      expect(result?.from).toStrictEqual([
        {
          address: SENDER,
          asset: {
            fungible: true,
            type: Networks[Network.Mainnet].nativeToken.caip19Id,
            unit: Networks[Network.Mainnet].nativeToken.symbol,
            amount: '0',
          },
        },
      ]);
      expect(result?.to).toStrictEqual([
        {
          address: RECIPIENT,
          asset: {
            fungible: true,
            type: Networks[Network.Mainnet].nativeToken.caip19Id,
            unit: Networks[Network.Mainnet].nativeToken.symbol,
            amount: '0',
          },
        },
      ]);
    });

    it('maps a 0 SOL transfer as a send when the accounts are in loaded addresses', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        buildZeroTransfer({
          accountKeys: [asAddress(SENDER), asAddress(SYSTEM_PROGRAM_ADDRESS)],
          loadedAddresses: {
            writable: [asAddress(RECIPIENT)],
            readonly: [],
          },
          instruction: { accounts: [0, 2], programIdIndex: 1 },
        }),
        mockAccount,
        Network.Mainnet,
      );

      expect(result?.type).toBe('send');
      expect(result?.to).toStrictEqual([
        expect.objectContaining({ address: RECIPIENT }),
      ]);
    });

    it('maps a 0 SOL transfer to yourself as a send', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        buildZeroTransfer({ instruction: { accounts: [0, 0] } }),
        mockAccount,
        Network.Mainnet,
      );

      expect(result?.type).toBe('send');
      expect(result?.from).toStrictEqual([
        expect.objectContaining({
          address: SENDER,
          asset: expect.objectContaining({ amount: '0' }),
        }),
      ]);
      expect(result?.to).toStrictEqual([
        expect.objectContaining({
          address: SENDER,
          asset: expect.objectContaining({ amount: '0' }),
        }),
      ]);
    });

    it('maps a 0 SOL transfer received from another address as a receive', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        buildZeroTransfer(),
        { ...mockAccount, address: RECIPIENT },
        Network.Mainnet,
      );

      expect(result?.type).toBe('receive');
    });

    it.each([
      [
        'the program is not the system program',
        { programIdIndex: 1 },
        undefined,
      ],
      ['the instruction has no accounts', { accounts: [] }, undefined],
      ['the instruction has one account', { accounts: [0] }, undefined],
      ['an account index is out of range', { accounts: [0, 99] }, undefined],
      [
        'the instruction is not a transfer',
        { data: encodeInstructionData(0) },
        undefined,
      ],
      [
        'the instruction transfers a non-zero amount',
        { data: encodeInstructionData(2, 1n) },
        undefined,
      ],
      [
        'the source and destination addresses are the same',
        {},
        [
          EXPECTED_NATIVE_SOL_TRANSFER_DATA.transaction.message.accountKeys[0],
          EXPECTED_NATIVE_SOL_TRANSFER_DATA.transaction.message.accountKeys[0],
          EXPECTED_NATIVE_SOL_TRANSFER_DATA.transaction.message.accountKeys[2],
        ],
      ],
    ])('does not map a send when %s', async (_, instruction, accountKeys) => {
      const result = await transactionMapper.mapRpcTransaction(
        buildZeroTransfer({
          instruction,
          accountKeys:
            accountKeys as SolanaTransaction['transaction']['message']['accountKeys'],
        }),
        mockAccount,
        Network.Mainnet,
      );

      expect(result?.type).toBe('unknown');
      expect(result?.from).toStrictEqual([]);
      expect(result?.to).toStrictEqual([]);
    });

    describe('alongside SPL transfers', () => {
      const RECEIVER = 'BXT1K8kzYXWMi6ihg7m9UqiHW4iJbJ69zumELHE9oBLe';

      /**
       * Builds a USDC send from SENDER to RECEIVER, with an extra 0 SOL system
       * transfer between the two accounts.
       *
       * @param accounts - The [from, to] account indexes of the 0 SOL transfer.
       * @returns The transaction.
       */
      const buildUsdcWithZeroSol = (
        accounts: [number, number],
      ): SolanaTransaction => {
        const base = EXPECTED_SEND_USDC_TRANSFER_DATA;
        const { message } = base.transaction;

        return {
          ...base,
          transaction: {
            ...base.transaction,
            message: {
              ...message,
              accountKeys: [
                ...message.accountKeys,
                asAddress(RECEIVER),
                SYSTEM_PROGRAM_ADDRESS,
              ],
              instructions: [
                ...message.instructions,
                {
                  accounts,
                  data: encodeInstructionData(2),
                  programIdIndex: 5,
                  stackHeight: null,
                },
              ],
            },
          },
        };
      };

      it('keeps a token send as a send when the counterparty sends 0 SOL back', async () => {
        const result = await transactionMapper.mapRpcTransaction(
          buildUsdcWithZeroSol([4, 0]),
          { ...mockAccount, address: asAddress(SENDER) },
          Network.Devnet,
        );

        assert(result);
        expect(result.type).toBe('send');
        expect(result.from).toStrictEqual([
          expect.objectContaining({ address: SENDER }),
        ]);
        expect(result.to).toStrictEqual([
          expect.objectContaining({ address: RECEIVER }),
        ]);
      });

      it('does not flag a token receive as spam when the sender also sends 0 SOL', async () => {
        const account = { ...mockAccount, address: asAddress(RECEIVER) };
        const result = await transactionMapper.mapRpcTransaction(
          buildUsdcWithZeroSol([0, 4]),
          account,
          Network.Devnet,
        );

        assert(result);
        expect(result.type).toBe('receive');
        expect(isSpam(result, account)).toBe(false);
      });
    });

    describe('zero amount token transfers', () => {
      const RECEIVER = 'BXT1K8kzYXWMi6ihg7m9UqiHW4iJbJ69zumELHE9oBLe';
      const USDC_MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
      const usdcAsset = {
        fungible: true,
        type: tokenAddressToCaip19(Network.Devnet, USDC_MINT),
        unit: '',
        amount: '0',
      };

      /**
       * Encodes a Token program instruction: opcode, u64 amount (little endian),
       * and the decimals for `TransferChecked`.
       *
       * @param opcode - The Token program instruction opcode.
       * @param amount - The amount to encode.
       * @param decimals - The decimals to encode, for `TransferChecked`.
       * @returns The base58 encoded instruction data.
       */
      const encodeTokenInstruction = (
        opcode: number,
        amount = 0n,
        decimals?: number,
      ): Base58EncodedBytes => {
        const bytes = new Uint8Array(decimals === undefined ? 9 : 10);
        bytes[0] = opcode;
        new DataView(bytes.buffer).setBigUint64(1, amount, true);
        if (decimals !== undefined) {
          bytes[9] = decimals;
        }
        return bs58.encode(bytes) as Base58EncodedBytes;
      };

      /**
       * Builds a USDC transfer whose token balances did not change, so balance
       * diffs find no movement.
       *
       * @param overrides - Overrides for the instruction, account keys and token balances.
       * @param overrides.data - The instruction data.
       * @param overrides.accounts - The instruction account indexes.
       * @param overrides.programIdIndex - The index of the program.
       * @param overrides.accountKeys - The account keys.
       * @param overrides.tokenBalances - The token balances, used for both pre and post.
       * @returns The transaction.
       */
      const buildZeroTokenTransfer = (
        overrides: {
          data?: Base58EncodedBytes;
          accounts?: number[];
          programIdIndex?: number;
          accountKeys?: SolanaTransaction['transaction']['message']['accountKeys'];
          tokenBalances?: NonNullable<
            SolanaTransaction['meta']
          >['preTokenBalances'];
        } = {},
      ): SolanaTransaction => {
        const base = EXPECTED_SEND_USDC_TRANSFER_DATA;
        const tokenBalances =
          overrides.tokenBalances ?? base.meta?.preTokenBalances;

        return {
          ...base,
          meta: {
            ...base.meta,
            preTokenBalances: tokenBalances,
            postTokenBalances: tokenBalances,
          } as SolanaTransaction['meta'],
          transaction: {
            ...base.transaction,
            message: {
              ...base.transaction.message,
              accountKeys:
                overrides.accountKeys ?? base.transaction.message.accountKeys,
              instructions: [
                {
                  accounts: overrides.accounts ?? [2, 1, 0],
                  data: overrides.data ?? encodeTokenInstruction(3),
                  programIdIndex: overrides.programIdIndex ?? 3,
                  stackHeight: null,
                },
              ],
            },
          },
        };
      };

      /**
       * Returns the USDC token balances with the owner removed from the source token account.
       *
       * @returns The token balances.
       */
      const withoutSourceTokenOwner = (): NonNullable<
        SolanaTransaction['meta']
      >['preTokenBalances'] =>
        (EXPECTED_SEND_USDC_TRANSFER_DATA.meta?.preTokenBalances ?? []).map(
          (balance) => ({
            ...balance,
            owner: balance.accountIndex === 2 ? undefined : balance.owner,
          }),
        );

      it('maps a 0 token send as a send', async () => {
        const result = await transactionMapper.mapRpcTransaction(
          buildZeroTokenTransfer(),
          { ...mockAccount, address: asAddress(SENDER) },
          Network.Devnet,
        );

        expect(result?.type).toBe('send');
        expect(result?.from).toStrictEqual([
          { address: SENDER, asset: usdcAsset },
        ]);
        expect(result?.to).toStrictEqual([
          { address: RECEIVER, asset: usdcAsset },
        ]);
      });

      it('maps a 0 token transfer received as a receive', async () => {
        const result = await transactionMapper.mapRpcTransaction(
          buildZeroTokenTransfer(),
          { ...mockAccount, address: asAddress(RECEIVER) },
          Network.Devnet,
        );

        expect(result?.type).toBe('receive');
      });

      it('maps a 0 TransferChecked as a send', async () => {
        const result = await transactionMapper.mapRpcTransaction(
          buildZeroTokenTransfer({
            data: encodeTokenInstruction(12, 0n, 6),
            // TransferChecked is [source, mint, destination, authority]. The mint
            // account is not read, so the token program index stands in for it.
            accounts: [2, 3, 1, 0],
          }),
          { ...mockAccount, address: asAddress(SENDER) },
          Network.Devnet,
        );

        expect(result?.type).toBe('send');
        expect(result?.to).toStrictEqual([
          { address: RECEIVER, asset: usdcAsset },
        ]);
      });

      it('maps a 0 Token-2022 transfer as a send', async () => {
        const accountKeys = [
          ...EXPECTED_SEND_USDC_TRANSFER_DATA.transaction.message.accountKeys.slice(
            0,
            3,
          ),
          asAddress(TOKEN_2022_PROGRAM_ADDRESS),
        ];

        const result = await transactionMapper.mapRpcTransaction(
          buildZeroTokenTransfer({ accountKeys }),
          { ...mockAccount, address: asAddress(SENDER) },
          Network.Devnet,
        );

        expect(result?.type).toBe('send');
        expect(result?.from).toStrictEqual([
          { address: SENDER, asset: usdcAsset },
        ]);
      });

      it.each([
        ['the program is not a token program', { programIdIndex: 0 }],
        [
          'the instruction is not a transfer',
          { data: encodeTokenInstruction(7) },
        ],
        ['the amount is not zero', { data: encodeTokenInstruction(3, 1n) }],
        [
          'the instruction data is too short',
          { data: bs58.encode(new Uint8Array([3])) as Base58EncodedBytes },
        ],
        ['the destination account is missing', { accounts: [2] }],
        [
          'the source token account has no owner',
          { tokenBalances: withoutSourceTokenOwner() },
        ],
      ])('does not map a token send when %s', async (_, overrides) => {
        const result = await transactionMapper.mapRpcTransaction(
          buildZeroTokenTransfer(overrides),
          { ...mockAccount, address: asAddress(SENDER) },
          Network.Devnet,
        );

        expect(result?.type).toBe('unknown');
        expect(result?.from).toStrictEqual([]);
        expect(result?.to).toStrictEqual([]);
      });

      /**
       * Appends instructions to a transaction.
       *
       * @param transaction - The transaction to extend.
       * @param instructions - The instructions to append.
       * @returns The extended transaction.
       */
      const appendInstructions = (
        transaction: SolanaTransaction,
        instructions: SolanaTransaction['transaction']['message']['instructions'],
      ): SolanaTransaction => ({
        ...transaction,
        transaction: {
          ...transaction.transaction,
          message: {
            ...transaction.transaction.message,
            instructions: [
              ...transaction.transaction.message.instructions,
              ...instructions,
            ],
          },
        },
      });

      describe('combined with 0 SOL transfers', () => {
        const baseAccountKeys =
          EXPECTED_SEND_USDC_TRANSFER_DATA.transaction.message.accountKeys;

        /**
         * Builds a 0 token transfer from SENDER to RECEIVER, together with a 0 SOL
         * system transfer from SENDER to RECEIVER in the same transaction.
         *
         * @returns The transaction.
         */
        const buildZeroTokenAndSol = (): SolanaTransaction =>
          appendInstructions(
            buildZeroTokenTransfer({
              accountKeys: [
                ...baseAccountKeys,
                asAddress(RECEIVER),
                SYSTEM_PROGRAM_ADDRESS,
              ],
            }),
            [
              {
                accounts: [0, baseAccountKeys.length],
                data: encodeInstructionData(2),
                programIdIndex: baseAccountKeys.length + 1,
                stackHeight: null,
              },
            ],
          );

        it('maps a send of 0 tokens and 0 SOL as a send of both', async () => {
          const result = await transactionMapper.mapRpcTransaction(
            buildZeroTokenAndSol(),
            { ...mockAccount, address: asAddress(SENDER) },
            Network.Devnet,
          );

          // Movements follow the order of the instructions: the token transfer comes first.
          const solAsset = expect.objectContaining({
            type: Networks[Network.Devnet].nativeToken.caip19Id,
            amount: '0',
          });

          expect(result?.type).toBe('send');
          expect(result?.from).toStrictEqual([
            { address: SENDER, asset: usdcAsset },
            expect.objectContaining({ address: SENDER, asset: solAsset }),
          ]);
          expect(result?.to).toStrictEqual([
            { address: RECEIVER, asset: usdcAsset },
            expect.objectContaining({ address: RECEIVER, asset: solAsset }),
          ]);
        });

        it('maps a receive of 0 tokens and 0 SOL as a receive that is spam', async () => {
          const account = { ...mockAccount, address: asAddress(RECEIVER) };
          const result = await transactionMapper.mapRpcTransaction(
            buildZeroTokenAndSol(),
            account,
            Network.Devnet,
          );

          assert(result);
          expect(result.type).toBe('receive');
          expect(result.to).toHaveLength(2);
          expect(isSpam(result, account)).toBe(true);
        });
      });

      describe('with other instructions', () => {
        it.each([
          ['approves a delegate', 4],
          ['sets an authority', 6],
        ])(
          'does not map a 0 token send when the transaction %s',
          async (_, opcode) => {
            const result = await transactionMapper.mapRpcTransaction(
              appendInstructions(buildZeroTokenTransfer(), [
                {
                  accounts: [2, 0],
                  data: encodeTokenInstruction(opcode, 1000n),
                  programIdIndex: 3,
                  stackHeight: null,
                },
              ]),
              { ...mockAccount, address: asAddress(SENDER) },
              Network.Devnet,
            );

            expect(result?.type).toBe('unknown');
            expect(result?.from).toStrictEqual([]);
            expect(result?.to).toStrictEqual([]);
          },
        );

        /**
         * Builds a 0 token transfer together with an associated token account instruction.
         *
         * @param opcode - The associated token account instruction opcode.
         * @returns The transaction.
         */
        const buildWithAssociatedTokenInstruction = (
          opcode: number,
        ): SolanaTransaction => {
          const baseAccountKeys =
            EXPECTED_SEND_USDC_TRANSFER_DATA.transaction.message.accountKeys;

          return appendInstructions(
            buildZeroTokenTransfer({
              accountKeys: [
                ...baseAccountKeys,
                ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
              ],
            }),
            [
              {
                accounts: [0, 1],
                data: bs58.encode(
                  new Uint8Array([opcode]),
                ) as Base58EncodedBytes,
                programIdIndex: baseAccountKeys.length,
                stackHeight: null,
              },
            ],
          );
        };

        it('maps a 0 token send alongside an associated token account CreateIdempotent instruction as a send', async () => {
          const result = await transactionMapper.mapRpcTransaction(
            // CreateIdempotent is opcode 1.
            buildWithAssociatedTokenInstruction(1),
            { ...mockAccount, address: asAddress(SENDER) },
            Network.Devnet,
          );

          expect(result?.type).toBe('send');
          expect(result?.from).toStrictEqual([
            { address: SENDER, asset: usdcAsset },
          ]);
          expect(result?.to).toStrictEqual([
            { address: RECEIVER, asset: usdcAsset },
          ]);
        });

        /**
         * Builds a 0 token transfer whose `CreateIdempotent` also creates the recipient's
         * token account. The sender pays the rent for that account, so the balance diffs
         * show a SOL movement.
         *
         * @returns The transaction.
         */
        const buildZeroTokenTransferWithRent = (): SolanaTransaction => {
          const transaction = buildWithAssociatedTokenInstruction(1);
          const { meta } = transaction;
          assert(meta);

          const rent = lamports(2039280n);
          // The destination token account is account index 1 in the transfer.
          const preBalances = [...(meta.preBalances ?? [])];
          const postBalances = [...(meta.postBalances ?? [])];
          preBalances[1] = lamports(0n);
          postBalances[1] = rent;
          postBalances[0] = lamports((preBalances[0] as bigint) - rent);

          return {
            ...transaction,
            meta: { ...meta, preBalances, postBalances },
          };
        };

        it('maps a 0 token send that creates the recipient token account as a send', async () => {
          const result = await transactionMapper.mapRpcTransaction(
            buildZeroTokenTransferWithRent(),
            { ...mockAccount, address: asAddress(SENDER) },
            Network.Devnet,
          );

          expect(result?.type).toBe('send');
          expect(result?.from).toStrictEqual([
            { address: SENDER, asset: usdcAsset },
          ]);
          expect(result?.to).toStrictEqual([
            { address: RECEIVER, asset: usdcAsset },
          ]);
        });

        it('maps a 0 token transfer that creates the recipient token account as a receive without the rent', async () => {
          const result = await transactionMapper.mapRpcTransaction(
            buildZeroTokenTransferWithRent(),
            { ...mockAccount, address: asAddress(RECEIVER) },
            Network.Devnet,
          );

          expect(result?.type).toBe('receive');
          expect(result?.from).toStrictEqual([
            { address: SENDER, asset: usdcAsset },
          ]);
          expect(result?.to).toStrictEqual([
            { address: RECEIVER, asset: usdcAsset },
          ]);
        });

        it.each([
          ['Create', 0],
          ['RecoverNested', 2],
        ])(
          'does not map a 0 token send when the transaction has an associated token account %s instruction',
          async (_, opcode) => {
            const result = await transactionMapper.mapRpcTransaction(
              buildWithAssociatedTokenInstruction(opcode),
              { ...mockAccount, address: asAddress(SENDER) },
              Network.Devnet,
            );

            expect(result?.type).toBe('unknown');
            expect(result?.from).toStrictEqual([]);
            expect(result?.to).toStrictEqual([]);
          },
        );

        it.each([
          // SetComputeUnitLimit: opcode 2 followed by a u32 limit.
          ['SetComputeUnitLimit', new Uint8Array([2, 0x40, 0x0d, 0x03, 0x00])],
          // SetComputeUnitPrice: opcode 3 followed by a u64 price in micro-lamports.
          [
            'SetComputeUnitPrice',
            new Uint8Array([3, 0xa0, 0x86, 0x01, 0, 0, 0, 0, 0]),
          ],
        ])(
          'maps a 0 token send alongside a compute budget %s instruction as a send',
          async (_, data) => {
            const baseAccountKeys =
              EXPECTED_SEND_USDC_TRANSFER_DATA.transaction.message.accountKeys;
            const result = await transactionMapper.mapRpcTransaction(
              appendInstructions(
                buildZeroTokenTransfer({
                  accountKeys: [
                    ...baseAccountKeys,
                    COMPUTE_BUDGET_PROGRAM_ADDRESS,
                  ],
                }),
                [
                  {
                    accounts: [],
                    data: bs58.encode(data) as Base58EncodedBytes,
                    programIdIndex: baseAccountKeys.length,
                    stackHeight: null,
                  },
                ],
              ),
              { ...mockAccount, address: asAddress(SENDER) },
              Network.Devnet,
            );

            expect(result?.type).toBe('send');
            expect(result?.from).toStrictEqual([
              { address: SENDER, asset: usdcAsset },
            ]);
            expect(result?.to).toStrictEqual([
              { address: RECEIVER, asset: usdcAsset },
            ]);
          },
        );
      });
    });
  });

  describe('fee parsing', () => {
    it('parses transaction fees on native solana transfers', async () => {
      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_NATIVE_SOL_TRANSFER_DATA,
        mockAccount,
        Network.Localnet,
      );

      expect(result?.fees).toStrictEqual([
        {
          asset: {
            amount: '0.000005',
            fungible: true,
            type: KnownCaip19Id.SolLocalnet,
            unit: 'SOL',
          },
          type: 'base',
        },
      ]);
    });

    it('parses transaction fees on SPL transfers', async () => {
      vi.spyOn(mockTokenHelper, 'amountToUiAmountForMint').mockResolvedValue(
        '1',
      );

      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SEND_USDC_TRANSFER_DATA,
        mockAccount,
        Network.Localnet,
      );

      expect(result?.fees).toStrictEqual([
        {
          asset: {
            amount: '0.000005',
            fungible: true,
            type: KnownCaip19Id.SolLocalnet,
            unit: 'SOL',
          },
          type: 'base',
        },
      ]);
    });

    it('parses transaction fees on swap transactions', async () => {
      vi.spyOn(mockTokenHelper, 'amountToUiAmountForMint').mockResolvedValue(
        '1',
      );

      const result = await transactionMapper.mapRpcTransaction(
        EXPECTED_SWAP_USDC_TO_COBIE_DATA,
        {
          ...mockAccount,
          address: asAddress('DtMUkCoeyzs35B6EpQQxPyyog6TRwXxV1W1Acp8nWBNa'),
        },
        Network.Mainnet,
      );

      expect(result?.fees).toStrictEqual([
        {
          type: 'base',
          asset: {
            fungible: true,
            type: Networks[Network.Mainnet].nativeToken.caip19Id,
            unit: Networks[Network.Mainnet].nativeToken.symbol,
            amount: '0.000005',
          },
        },
        {
          type: 'priority',
          asset: {
            fungible: true,
            type: Networks[Network.Mainnet].nativeToken.caip19Id,
            unit: Networks[Network.Mainnet].nativeToken.symbol,
            amount: '0.000069798',
          },
        },
      ]);
    });
  });

  describe('enhancement with assets metadata', () => {
    describe('when assets metadata is provided as argument', () => {
      it('maps transactions with assets metadata', async () => {
        const assetsMetadata: Record<string, AssetMetadata | null> = {
          [KnownCaip19Id.UsdcDevnet]: {
            type: 'spl',
            decimals: 6,
            symbol: 'USDC',
            name: 'USDC',
          },
        };

        const result = await transactionMapper.mapRpcTransaction(
          EXPECTED_SEND_USDC_TRANSFER_DATA,
          mockAccount,
          Network.Devnet,
          assetsMetadata,
        );

        expect(result).toMatchObject({
          from: [
            {
              asset: {
                unit: 'USDC',
              },
            },
          ],
          to: [
            {
              asset: {
                unit: 'USDC',
              },
            },
          ],
        });
      });
    });

    describe('when assets metadata is not provided as argument', () => {
      it('maps transactions with assets metadata fetched from the assets service', async () => {
        vi.spyOn(mockAssetsService, 'getAssetsMetadata').mockResolvedValue({
          [KnownCaip19Id.UsdcDevnet]: {
            type: 'spl',
            decimals: 6,
            symbol: 'USDC',
            name: 'USDC',
          },
        });

        const result = await transactionMapper.mapRpcTransaction(
          EXPECTED_SEND_USDC_TRANSFER_DATA,
          mockAccount,
          Network.Devnet,
        );

        expect(result).toMatchObject({
          from: [
            {
              asset: {
                unit: 'USDC',
              },
            },
          ],
          to: [
            {
              asset: {
                unit: 'USDC',
              },
            },
          ],
        });
      });
    });
  });

  describe('createPendingTransaction', () => {
    it('creates a minimal unconfirmed transaction for the signature', () => {
      const before = Math.floor(Date.now() / 1000);

      const result = TransactionMapper.createPendingTransaction({
        signature: 'signature-1',
        account: MOCK_SOLANA_KEYRING_ACCOUNT_0,
        scope: Network.Mainnet,
      });

      const after = Math.floor(Date.now() / 1000);

      expect(result).toStrictEqual({
        id: 'signature-1',
        account: MOCK_SOLANA_KEYRING_ACCOUNT_0.id,
        chain: Network.Mainnet,
        status: 'unconfirmed',
        type: 'unknown',
        timestamp: expect.any(Number),
        from: [
          {
            address: MOCK_SOLANA_KEYRING_ACCOUNT_0.address,
            asset: {
              unit: 'SOL',
              type: KnownCaip19Id.SolMainnet,
              amount: '0',
              fungible: true,
            },
          },
        ],
        to: [],
        fees: [],
        events: [
          {
            status: 'unconfirmed',
            timestamp: expect.any(Number),
          },
        ],
      });

      expect(result.timestamp).toBeGreaterThanOrEqual(before);
      expect(result.timestamp).toBeLessThanOrEqual(after);
    });
  });
});
