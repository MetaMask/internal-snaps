/* eslint-disable @typescript-eslint/no-non-null-assertion, @typescript-eslint/naming-convention */
import { TransactionType, TransactionStatus } from '@metamask/keyring-api';
import type { ExtendedKeyringAccount } from '@metamask/snap-networks-utils';

import type { TRC10TokenMetadata } from '../../clients/tron-http/types';
import type {
  TransactionInfo,
  ContractTransactionInfo,
} from '../../clients/trongrid/types';
import { Network } from '../../constants';
import swapTransactionInfoMock from './mocks/tron-http/gettransactioninfobyid/swap-transaction.json';
import failedTransactionMock from './mocks/trongrid/account-transactions/failed-transaction.json';
import nativeTransferMock from './mocks/trongrid/account-transactions/native-transfer.json';
import swapAccountTransactionMock from './mocks/trongrid/account-transactions/swap-transaction.json';
import trc10TransferMock from './mocks/trongrid/account-transactions/trc10-transfer.json';
import trc20TransferMock from './mocks/trongrid/account-transactions/trc20-transfer.json';
import contractInfoMock from './mocks/trongrid/account-trc20-transactions/contract-info.json';
import swapContractInfoMock from './mocks/trongrid/account-trc20-transactions/swap-contract-info.json';
import { TransactionMapper } from './TransactionsMapper';

describe('TransactionMapper', () => {
  const mockAccount: ExtendedKeyringAccount = {
    id: 'test-account-id',
    address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx', // From native and TRC20 transfers
    type: 'eip155:eoa',
    options: {},
    methods: [],
    scopes: ['tron:728126428'],
    entropySource: 'test-entropy',
    derivationPath: 'm/0/0',
    index: 0,
  };

  const swapTransactionMock = {
    ...(swapAccountTransactionMock as unknown as TransactionInfo),
    internal_transactions:
      (
        swapTransactionInfoMock as {
          internal_transactions?: TransactionInfo['internal_transactions'];
        }
      ).internal_transactions ?? [],
  };

  describe('mapTransaction', () => {
    describe('TransferContract (Native TRX transfers)', () => {
      it('should map a native TRX send transaction correctly', () => {
        const rawTransaction = nativeTransferMock as TransactionInfo;

        const result = TransactionMapper.mapTransaction({
          scope: Network.Mainnet,
          account: mockAccount,
          trongridTransaction: rawTransaction,
        });

        const expectedTransaction = {
          account: 'test-account-id',
          type: TransactionType.Send,
          id: '8145535b24f71bc592b8ab2d94e91a30d12f74ab33fa4aab2ff2a27b767fc49b',
          from: [
            {
              address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
              asset: {
                amount: '0.01',
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                fungible: true,
              },
            },
          ],
          to: [
            {
              address: 'TEFik7dGm6r5Y1Af9mGwnELuJLa1jXDDUB',
              asset: {
                amount: '0.01',
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                fungible: true,
              },
            },
          ],
          chain: 'tron:728126428',
          status: TransactionStatus.Confirmed,
          timestamp: 1756914747,
          events: [
            {
              status: TransactionStatus.Confirmed,
              timestamp: 1756914747,
            },
          ],
          fees: [
            {
              asset: {
                amount: '0.266',
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                fungible: true,
              },
              type: 'base',
            },
          ],
        };

        expect(result).toStrictEqual(expectedTransaction);
      });
    });

    describe('TransferAssetContract (TRC10 transfers)', () => {
      // Use the actual address from the TRC10 transaction mock
      const trc10Account: ExtendedKeyringAccount = {
        ...mockAccount,
        id: 'test-trc10-account',
        address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
      };

      it('maps TRC10 receive transaction with default 6 decimals when no metadata provided', () => {
        const rawTransaction = trc10TransferMock as TransactionInfo;

        const result = TransactionMapper.mapTransaction({
          scope: Network.Mainnet,
          account: trc10Account,
          trongridTransaction: rawTransaction,
        });

        const expectedTransaction = {
          account: 'test-trc10-account',
          type: TransactionType.Receive,
          id: '24bc250718147fedde9ead0be7f17f50cfcfaf64d668ea834d5d1c69e5bf3bba',
          from: [
            {
              address: 'TEkrCfpcY8qGzRdSackqNWd5G5MUvAT1cX',
              asset: {
                // 88888888 / 10^6 = 88.888888 (default 6 decimals)
                amount: '88.888888',
                unit: 'UNKNOWN',
                type: 'tron:728126428/trc10:1005119',
                fungible: true,
              },
            },
          ],
          to: [
            {
              address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
              asset: {
                amount: '88.888888',
                unit: 'UNKNOWN',
                type: 'tron:728126428/trc10:1005119',
                fungible: true,
              },
            },
          ],
          chain: 'tron:728126428',
          status: TransactionStatus.Confirmed,
          timestamp: 1769119311,
          events: [
            {
              status: TransactionStatus.Confirmed,
              timestamp: 1769119311,
            },
          ],
          fees: [
            {
              asset: {
                amount: '282',
                unit: 'BANDWIDTH',
                type: 'tron:728126428/slip44:bandwidth',
                fungible: true,
              },
              type: 'base',
            },
          ],
        };

        expect(result).toStrictEqual(expectedTransaction);
      });

      it('maps TRC10 send transaction using metadata (decimals and symbol)', () => {
        const rawTransaction = trc10TransferMock as TransactionInfo;

        const trc10TokenMetadata = new Map<string, TRC10TokenMetadata>([
          [
            '1005119',
            {
              name: 'BestAdsCoin',
              symbol: 'TRC20AdsCOM',
              decimals: 3,
            },
          ],
        ]);

        const result = TransactionMapper.mapTransaction({
          scope: Network.Mainnet,
          account: trc10Account,
          trongridTransaction: rawTransaction,
          trc10TokenMetadata,
        });

        // 88888888 / 10^3 = 88888.888 (using 3 decimals)
        const fromAsset = result!.from[0]!.asset as {
          amount: string;
          unit: string;
        };
        const toAsset = result!.to[0]!.asset as {
          amount: string;
          unit: string;
        };
        expect(fromAsset.amount).toBe('88888.888');
        expect(fromAsset.unit).toBe('TRC20AdsCOM');
        expect(toAsset.amount).toBe('88888.888');
        expect(toAsset.unit).toBe('TRC20AdsCOM');
      });

      it('maps TRC10 send transaction using 0 decimals from token metadata', () => {
        const rawTransaction = trc10TransferMock as TransactionInfo;

        const trc10TokenMetadata = new Map<string, TRC10TokenMetadata>([
          [
            '1005119',
            {
              name: 'WholeToken',
              symbol: 'WHL',
              decimals: 0,
            },
          ],
        ]);

        const result = TransactionMapper.mapTransaction({
          scope: Network.Mainnet,
          account: trc10Account,
          trongridTransaction: rawTransaction,
          trc10TokenMetadata,
        });

        // 88888888 / 10^0 = 88888888 (using 0 decimals)
        const fromAsset = result!.from[0]!.asset as {
          amount: string;
          unit: string;
        };
        const toAsset = result!.to[0]!.asset as {
          amount: string;
          unit: string;
        };
        expect(fromAsset.amount).toBe('88888888');
        expect(fromAsset.unit).toBe('WHL');
        expect(toAsset.amount).toBe('88888888');
        expect(toAsset.unit).toBe('WHL');
      });

      it('handles decimal asset_name values when mapping TRC10 transactions', () => {
        const rawTransaction = trc10TransferMock as TransactionInfo;

        const trc10TokenMetadata = new Map<string, TRC10TokenMetadata>([
          [
            '1005119',
            {
              name: 'BestAdsCoin',
              symbol: 'TRC20AdsCOM',
              decimals: 6,
            },
          ],
        ]);

        const result = TransactionMapper.mapTransaction({
          scope: Network.Mainnet,
          account: trc10Account,
          trongridTransaction: rawTransaction,
          trc10TokenMetadata,
        });

        expect(result).not.toBeNull();
        const fromAsset = result!.from[0]!.asset as {
          type: string;
          unit: string;
        };
        expect(fromAsset.type).toBe('tron:728126428/trc10:1005119');
        expect(fromAsset.unit).toBe('TRC20AdsCOM');
      });
    });

    describe('TriggerSmartContract (TRC20 transfers)', () => {
      it('should map a TRC20 send transaction with assistance data correctly', () => {
        const rawTransaction = trc20TransferMock as TransactionInfo;
        const trc20Transfers = [
          contractInfoMock.data[0] as ContractTransactionInfo,
        ];

        const result = TransactionMapper.mapTransaction({
          scope: Network.Mainnet,
          account: mockAccount,
          trongridTransaction: rawTransaction,
          trc20Transfers,
        });

        const expectedTransaction = {
          account: 'test-account-id',
          type: TransactionType.Send,
          id: '35f3dcfede12f943827809ddc18b891f78c38337e2b80912f50bd52a054497aa',
          from: [
            {
              address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
              asset: {
                amount: '0.01',
                unit: 'USDT',
                type: 'tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
                fungible: true,
              },
            },
          ],
          to: [
            {
              address: 'TEFik7dGm6r5Y1Af9mGwnELuJLa1jXDDUB',
              asset: {
                amount: '0.01',
                unit: 'USDT',
                type: 'tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
                fungible: true,
              },
            },
          ],
          chain: 'tron:728126428',
          status: TransactionStatus.Confirmed,
          timestamp: 1757590707,
          events: [
            {
              status: TransactionStatus.Confirmed,
              timestamp: 1757590707,
            },
          ],
          fees: [
            {
              asset: {
                amount: '12.9878',
                unit: 'TRX',
                type: 'tron:728126428/slip44:195',
                fungible: true,
              },
              type: 'base',
            },
            {
              asset: {
                amount: '345',
                unit: 'BANDWIDTH',
                type: 'tron:728126428/slip44:bandwidth',
                fungible: true,
              },
              type: 'base',
            },
            {
              asset: {
                amount: '407',
                unit: 'ENERGY',
                type: 'tron:728126428/slip44:energy',
                fungible: true,
              },
              type: 'base',
            },
          ],
        };

        expect(result).toStrictEqual(expectedTransaction);
      });

      it('should return null for TriggerSmartContract without assistance data and no call_value', () => {
        const rawTransaction = trc20TransferMock as TransactionInfo;

        const result = TransactionMapper.mapTransaction({
          scope: Network.Mainnet,
          account: mockAccount,
          trongridTransaction: rawTransaction,
          // No trc20Transfers provided and no call_value
        });

        expect(result).toBeNull();
      });

      it('maps a TRC20 approval transaction as TokenApprove type', () => {
        const rawTransaction = trc20TransferMock as TransactionInfo;
        const approvalTransfer: ContractTransactionInfo = {
          ...contractInfoMock.data[0],
          type: 'Approval', // TRC20 approve operation
        } as ContractTransactionInfo;

        const result = TransactionMapper.mapTransaction({
          scope: Network.Mainnet,
          account: mockAccount,
          trongridTransaction: rawTransaction,
          trc20Transfers: [approvalTransfer],
        });

        expect(result).not.toBeNull();
        expect(result?.type).toBe(TransactionType.TokenApprove);
        expect(result?.id).toBe(approvalTransfer.transaction_id);
      });

      it('should map a TRC20 transfer transaction as Send/Receive type', () => {
        const rawTransaction = trc20TransferMock as TransactionInfo;
        const transferTransfer: ContractTransactionInfo = {
          ...contractInfoMock.data[0],
          type: 'Transfer', // Explicit Transfer type
        } as ContractTransactionInfo;

        const result = TransactionMapper.mapTransaction({
          scope: Network.Mainnet,
          account: mockAccount,
          trongridTransaction: rawTransaction,
          trc20Transfers: [transferTransfer],
        });

        expect(result).not.toBeNull();
        // Since account is the sender, it should be mapped as Send
        expect(result?.type).toBe(TransactionType.Send);
      });
    });

    describe('TRC20-only transactions', () => {
      it('maps a TRC20-only approval as TokenApprove type', () => {
        const approvalTrc20: ContractTransactionInfo = {
          transaction_id: 'approval-tx-id-123',
          token_info: {
            symbol: 'USDT',
            address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            decimals: 6,
            name: 'Tether USD',
          },
          block_timestamp: 1757590707000,
          from: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
          to: 'TSomeSpenderAddress123456789012',
          type: 'Approval',
          value: '1000000000',
        };

        const result = TransactionMapper.mapTransactions({
          scope: Network.Mainnet,
          account: mockAccount,
          rawTransactions: [],
          trc20Transactions: [approvalTrc20],
        });

        expect(result).toHaveLength(1);
        expect(result[0]?.type).toBe(TransactionType.TokenApprove);
        expect(result[0]?.id).toBe('approval-tx-id-123');
      });

      it('should map a TRC20-only transfer as Send/Receive type', () => {
        const transferTrc20: ContractTransactionInfo = {
          transaction_id: 'transfer-tx-id-456',
          token_info: {
            symbol: 'USDT',
            address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            decimals: 6,
            name: 'Tether USD',
          },
          block_timestamp: 1757590707000,
          from: 'TSomeOtherAddress123456789012',
          to: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx', // Account receives
          type: 'Transfer',
          value: '1000000',
        };

        const result = TransactionMapper.mapTransactions({
          scope: Network.Mainnet,
          account: mockAccount,
          rawTransactions: [],
          trc20Transactions: [transferTrc20],
        });

        expect(result).toHaveLength(1);
        // Account is the receiver
        expect(result[0]?.type).toBe(TransactionType.Receive);
      });
    });

    describe('Fee calculation', () => {
      it('should calculate TRX fees for native transfers', () => {
        const rawTransaction = nativeTransferMock as TransactionInfo;

        const result = TransactionMapper.mapTransaction({
          scope: Network.Mainnet,
          account: mockAccount,
          trongridTransaction: rawTransaction,
        });

        const expectedFees = [
          {
            asset: {
              amount: '0.266',
              unit: 'TRX',
              type: 'tron:728126428/slip44:195',
              fungible: true,
            },
            type: 'base',
          },
        ];

        expect(result?.fees).toStrictEqual(expectedFees);
      });

      it('should calculate comprehensive fees for TRC20 transfers', () => {
        const rawTransaction = trc20TransferMock as TransactionInfo;
        const trc20Transfers = [
          contractInfoMock.data[0] as ContractTransactionInfo,
        ];

        const result = TransactionMapper.mapTransaction({
          scope: Network.Mainnet,
          account: mockAccount,
          trongridTransaction: rawTransaction,
          trc20Transfers,
        });

        const expectedFees = [
          {
            asset: {
              amount: '12.9878',
              unit: 'TRX',
              type: 'tron:728126428/slip44:195',
              fungible: true,
            },
            type: 'base',
          },
          {
            asset: {
              amount: '345',
              unit: 'BANDWIDTH',
              type: 'tron:728126428/slip44:bandwidth',
              fungible: true,
            },
            type: 'base',
          },
          {
            asset: {
              amount: '407',
              unit: 'ENERGY',
              type: 'tron:728126428/slip44:energy',
              fungible: true,
            },
            type: 'base',
          },
        ];

        expect(result?.fees).toStrictEqual(expectedFees);
      });
    });
  });

  describe('Staking (Freeze/Unfreeze)', () => {
    it('should map FreezeBalanceV2Contract (stake) as send with staked asset', () => {
      const native = nativeTransferMock as TransactionInfo;
      const ownerHex =
        native.raw_data.contract?.[0]?.parameter?.value?.owner_address;

      const freezeTx = {
        ret: [{ contractRet: 'SUCCESS', fee: 200000 }], // 0.2 TRX
        signature: [],
        txID: 'freeze-stake-txid',
        net_usage: 100,
        raw_data_hex: '0x',
        net_fee: 0,
        energy_usage: 0,
        blockNumber: 1,
        block_timestamp: native.block_timestamp,
        energy_fee: 0,
        energy_usage_total: 0,
        raw_data: {
          contract: [
            {
              type: 'FreezeBalanceV2Contract',
              parameter: {
                value: {
                  owner_address: ownerHex,
                  frozen_balance: 1_000_000, // 1 TRX
                  resource: 'BANDWIDTH',
                },
                type_url:
                  'type.googleapis.com/protocol.FreezeBalanceV2Contract',
              },
            },
          ],
          ref_block_bytes: '0x00',
          ref_block_hash: '0x00',
          expiration: Date.now() + 60_000,
          timestamp: native.block_timestamp,
        },
        internal_transactions: [],
      } as unknown as TransactionInfo;

      const result = TransactionMapper.mapTransaction({
        scope: Network.Mainnet,
        account: mockAccount,
        trongridTransaction: freezeTx,
      });

      expect(result).toBeDefined();
      const tx = result!;
      expect(tx.type).toBe(TransactionType.StakeDeposit);
      expect(tx.account).toBe(mockAccount.id);
      expect(tx.chain).toBe(Network.Mainnet);
      // From native TRX, to staked asset
      const fromAsset = tx.from[0]!.asset as {
        unit: string;
        type: string;
        amount: string;
        fungible: true;
      };
      const toAsset = tx.to[0]!.asset as {
        unit: string;
        type: string;
        amount: string;
        fungible: true;
      };
      expect(fromAsset.type).toBe('tron:728126428/slip44:195');
      expect(fromAsset.amount).toBe('1');
      expect(toAsset.type).toBe(
        'tron:728126428/slip44:195-staked-for-bandwidth',
      );
      expect(toAsset.amount).toBe('1');
    });

    it('should map UnfreezeBalanceV2Contract (unstake) as receive with staked asset', () => {
      const native = nativeTransferMock as TransactionInfo;
      const ownerHex =
        native.raw_data.contract?.[0]?.parameter?.value?.owner_address;

      const unfreezeTx = {
        ret: [{ contractRet: 'SUCCESS', fee: 150000 }], // 0.15 TRX
        signature: [],
        txID: 'unfreeze-unstake-txid',
        net_usage: 80,
        raw_data_hex: '0x',
        net_fee: 0,
        energy_usage: 0,
        blockNumber: 2,
        block_timestamp: native.block_timestamp,
        energy_fee: 0,
        energy_usage_total: 0,
        raw_data: {
          contract: [
            {
              type: 'UnfreezeBalanceV2Contract',
              parameter: {
                value: {
                  owner_address: ownerHex,
                  unfreeze_balance: 2_000_000, // 2 TRX
                  resource: 'ENERGY',
                },
                type_url:
                  'type.googleapis.com/protocol.UnfreezeBalanceV2Contract',
              },
            },
          ],
          ref_block_bytes: '0x00',
          ref_block_hash: '0x00',
          expiration: Date.now() + 60_000,
          timestamp: native.block_timestamp,
        },
        internal_transactions: [],
      } as unknown as TransactionInfo;

      const result = TransactionMapper.mapTransaction({
        scope: Network.Mainnet,
        account: mockAccount,
        trongridTransaction: unfreezeTx,
      });

      expect(result).toBeDefined();
      const tx2 = result!;
      expect(tx2.type).toBe(TransactionType.StakeWithdraw);
      expect(tx2.account).toBe(mockAccount.id);
      expect(tx2.chain).toBe(Network.Mainnet);
      // From staked asset, to native TRX
      const fromAsset2 = tx2.from[0]!.asset as {
        unit: string;
        type: string;
        amount: string;
        fungible: true;
      };
      const toAsset2 = tx2.to[0]!.asset as {
        unit: string;
        type: string;
        amount: string;
        fungible: true;
      };
      expect(fromAsset2.type).toBe(
        'tron:728126428/slip44:195-staked-for-energy',
      );
      expect(fromAsset2.amount).toBe('2');
      expect(toAsset2.type).toBe('tron:728126428/slip44:195');
      expect(toAsset2.amount).toBe('2');
    });
  });
  describe('mapTransactions', () => {
    it('should map multiple different transaction types correctly', () => {
      const rawTransactions = [
        nativeTransferMock,
        trc10TransferMock,
        trc20TransferMock,
      ] as TransactionInfo[];
      const trc20AssistanceData =
        contractInfoMock.data as ContractTransactionInfo[];

      const result = TransactionMapper.mapTransactions({
        scope: Network.Mainnet,
        account: mockAccount,
        rawTransactions,
        trc20Transactions: trc20AssistanceData,
      });

      expect(result).toBeDefined();
      expect(Array.isArray(result)).toBe(true);
      // All transactions map successfully:
      // 3 raw transactions (native TRX + TRC10 + TRC20 send)
      // + 2 TRC20-only transactions (USDDOLD receive + USDT receive)
      expect(result.filter((tx) => tx !== null)).toHaveLength(5);
    });

    it('should handle empty input arrays', () => {
      const result = TransactionMapper.mapTransactions({
        scope: Network.Mainnet,
        account: mockAccount,
        rawTransactions: [],
        trc20Transactions: [],
      });

      expect(result).toStrictEqual([]);
    });
  });

  describe('Edge cases', () => {
    it('should handle transaction with missing contract data', () => {
      const malformedTransaction = {
        txID: 'test-tx-id',
        raw_data: {
          contract: undefined,
        },
      } as unknown as TransactionInfo;

      const result = TransactionMapper.mapTransaction({
        scope: Network.Mainnet,
        account: mockAccount,
        trongridTransaction: malformedTransaction,
      });

      expect(result).toBeNull();
    });

    it('should return null for unsupported contract types', () => {
      const mockRawData = nativeTransferMock?.raw_data;
      const rawTransaction = {
        ...nativeTransferMock,
        raw_data: {
          ...mockRawData,
          contract: [
            {
              type: 'UnsupportedContract',
              parameter: {},
            },
          ],
        },
      } as unknown as TransactionInfo;

      const result = TransactionMapper.mapTransaction({
        scope: Network.Mainnet,
        account: mockAccount,
        trongridTransaction: rawTransaction,
      });

      expect(result).toBeNull();
    });
  });

  describe('Network-specific behavior', () => {
    it('should work with different networks (Shasta)', () => {
      const rawTransaction = nativeTransferMock as TransactionInfo;

      const result = TransactionMapper.mapTransaction({
        scope: Network.Shasta, // Use Shasta instead of Mainnet
        account: mockAccount,
        trongridTransaction: rawTransaction,
      });

      const expectedTransaction = {
        account: 'test-account-id',
        type: 'send',
        id: '8145535b24f71bc592b8ab2d94e91a30d12f74ab33fa4aab2ff2a27b767fc49b',
        from: [
          {
            address: 'TGJn1wnUYHJbvN88cynZbsAz2EMeZq73yx',
            asset: {
              amount: '0.01',
              unit: 'TRX',
              type: 'tron:2494104990/slip44:195',
              fungible: true,
            },
          },
        ],
        to: [
          {
            address: 'TEFik7dGm6r5Y1Af9mGwnELuJLa1jXDDUB',
            asset: {
              amount: '0.01',
              unit: 'TRX',
              type: 'tron:2494104990/slip44:195',
              fungible: true,
            },
          },
        ],
        chain: 'tron:2494104990',
        status: TransactionStatus.Confirmed,
        timestamp: 1756914747,
        events: [
          {
            status: TransactionStatus.Confirmed,
            timestamp: 1756914747,
          },
        ],
        fees: [
          {
            asset: {
              amount: '0.266',
              unit: 'TRX',
              type: 'tron:2494104990/slip44:195',
              fungible: true,
            },
            type: 'base',
          },
        ],
      };

      expect(result).toStrictEqual(expectedTransaction);
    });
  });

  describe('Failed Transactions', () => {
    it('maps a failed TriggerSmartContract transaction (OUT_OF_ENERGY) without TRC20 data', () => {
      const failedTx = failedTransactionMock as unknown as TransactionInfo;

      const result = TransactionMapper.mapTransaction({
        scope: Network.Mainnet,
        account: mockAccount,
        trongridTransaction: failedTx,
        trc20Transfers: [],
      });

      expect(result).not.toBeNull();
      expect(result?.status).toStrictEqual(TransactionStatus.Failed);
      expect(result?.type).toStrictEqual(TransactionType.Unknown);
      expect(result?.from).toStrictEqual([]);
      expect(result?.to).toStrictEqual([]);
      expect(result?.fees).toBeDefined();
    });
  });

  describe('Swap Transactions', () => {
    it('maps a TRX → TRC20 swap transaction correctly', () => {
      const swapTx = swapTransactionMock;
      const trc20Transfers =
        swapContractInfoMock.data as unknown as ContractTransactionInfo[];

      const result = TransactionMapper.mapTransaction({
        scope: Network.Mainnet,
        account: mockAccount,
        trongridTransaction: swapTx,
        trc20Transfers,
      });

      expect(result).not.toBeNull();
      expect(result?.type).toStrictEqual(TransactionType.Swap);
      expect(result?.status).toStrictEqual(TransactionStatus.Confirmed);

      // Check TRX → USDT swap
      expect(result?.from[0]?.asset).toHaveProperty('unit', 'TRX');
      expect(result?.from[0]?.asset).toHaveProperty('amount', '19.9125');
      expect(result?.to[0]?.asset).toHaveProperty('unit', 'USDT');
    });

    it('maps a TRC20 ↔ TRC20 swap transaction correctly', () => {
      const mockTrc20Swap = {
        ...swapTransactionMock,
      };

      const trc20Transfers: ContractTransactionInfo[] = [
        {
          transaction_id: mockTrc20Swap.txID,
          token_info: {
            symbol: 'USDT',
            address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            decimals: 6,
            name: 'Tether USD',
          },
          block_timestamp: 1632825600000,
          from: mockAccount.address,
          to: 'TContractAddress',
          type: 'Transfer',
          value: '100000000',
        },
        {
          transaction_id: mockTrc20Swap.txID,
          token_info: {
            symbol: 'USDC',
            address: 'TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8',
            decimals: 6,
            name: 'USD Coin',
          },
          block_timestamp: 1632825600000,
          from: 'TContractAddress',
          to: mockAccount.address,
          type: 'Transfer',
          value: '99500000',
        },
      ];

      const result = TransactionMapper.mapTransaction({
        scope: Network.Mainnet,
        account: mockAccount,
        trongridTransaction: mockTrc20Swap,
        trc20Transfers,
      });

      expect(result).not.toBeNull();
      expect(result?.type).toStrictEqual(TransactionType.Swap);
      expect(result?.from[0]?.asset).toHaveProperty('unit', 'USDT');
      expect(result?.from[0]?.asset).toHaveProperty('amount', '100');
      expect(result?.to[0]?.asset).toHaveProperty('unit', 'USDC');
      expect(result?.to[0]?.asset).toHaveProperty('amount', '99.5');
    });

    it('ignores approval events when mapping TRC20 swap transfers', () => {
      const mockTrc20Swap = {
        ...swapTransactionMock,
      };

      const trc20Transfers: ContractTransactionInfo[] = [
        {
          transaction_id: mockTrc20Swap.txID,
          token_info: {
            symbol: 'USDT',
            address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            decimals: 6,
            name: 'Tether USD',
          },
          block_timestamp: 1632825600000,
          from: 'TContractAddress',
          to: mockAccount.address,
          type: 'Transfer',
          value: '4891342',
        },
        {
          transaction_id: mockTrc20Swap.txID,
          token_info: {
            symbol: 'SUN',
            address: 'TSSMHYeV2uE9qYH95DqyoCuNCzEL1NvU3S',
            decimals: 18,
            name: 'SUN',
          },
          block_timestamp: 1632825600000,
          from: mockAccount.address,
          to: 'TContractAddress',
          type: 'Approval',
          value: '0',
        },
        {
          transaction_id: mockTrc20Swap.txID,
          token_info: {
            symbol: 'SUN',
            address: 'TSSMHYeV2uE9qYH95DqyoCuNCzEL1NvU3S',
            decimals: 18,
            name: 'SUN',
          },
          block_timestamp: 1632825600000,
          from: mockAccount.address,
          to: 'TContractAddress',
          type: 'Transfer',
          value: '276791363098075785381',
        },
      ];

      const result = TransactionMapper.mapTransaction({
        scope: Network.Mainnet,
        account: mockAccount,
        trongridTransaction: mockTrc20Swap,
        trc20Transfers,
      });

      expect(result).not.toBeNull();
      expect(result?.type).toStrictEqual(TransactionType.Swap);
      expect(result?.from[0]?.asset).toMatchObject({
        unit: 'SUN',
        amount: '276.791363098075785381',
      });
      expect(result?.to[0]?.asset).toMatchObject({
        unit: 'USDT',
        amount: '4.891342',
      });
    });
  });

  describe('Non-Swap Scenarios', () => {
    it('does not detect a swap when only receiving TRC20 (no TRX movement)', () => {
      const mockTx = {
        ...swapTransactionMock,
        internal_transactions: [],
      } as unknown as TransactionInfo;

      const trc20Transfers: ContractTransactionInfo[] = [
        {
          transaction_id: mockTx.txID,
          token_info: {
            symbol: 'USDT',
            address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            decimals: 6,
            name: 'Tether USD',
          },
          block_timestamp: 1632825600000,
          from: 'TSomeOtherAddress',
          to: mockAccount.address,
          type: 'Transfer',
          value: '50000000',
        },
      ];

      const result = TransactionMapper.mapTransaction({
        scope: Network.Mainnet,
        account: mockAccount,
        trongridTransaction: mockTx,
        trc20Transfers,
      });

      expect(result).not.toBeNull();
      expect(result?.type).toStrictEqual(TransactionType.Receive);
    });

    it('does not detect a swap when only sending TRC20', () => {
      const mockTx = {
        ...swapTransactionMock,
        internal_transactions: [],
      } as unknown as TransactionInfo;

      const trc20Transfers: ContractTransactionInfo[] = [
        {
          transaction_id: mockTx.txID,
          token_info: {
            symbol: 'USDT',
            address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            decimals: 6,
            name: 'Tether USD',
          },
          block_timestamp: 1632825600000,
          from: mockAccount.address,
          to: 'TSomeOtherAddress',
          type: 'Transfer',
          value: '50000000',
        },
      ];

      const result = TransactionMapper.mapTransaction({
        scope: Network.Mainnet,
        account: mockAccount,
        trongridTransaction: mockTx,
        trc20Transfers,
      });

      expect(result).not.toBeNull();
      expect(result?.type).toStrictEqual(TransactionType.Send);
    });

    it('does not detect a swap when sending and receiving the same token (send to self)', () => {
      const mockTx = {
        ...swapTransactionMock,
      };

      const trc20Transfers: ContractTransactionInfo[] = [
        {
          transaction_id: mockTx.txID,
          token_info: {
            symbol: 'USDT',
            address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            decimals: 6,
            name: 'Tether USD',
          },
          block_timestamp: 1632825600000,
          from: mockAccount.address,
          to: 'TContract',
          type: 'Transfer',
          value: '100000000',
        },
        {
          transaction_id: mockTx.txID,
          token_info: {
            symbol: 'USDT',
            address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            decimals: 6,
            name: 'Tether USD',
          },
          block_timestamp: 1632825600000,
          from: 'TContract',
          to: mockAccount.address,
          type: 'Transfer',
          value: '100000000',
        },
      ];

      const result = TransactionMapper.mapTransaction({
        scope: Network.Mainnet,
        account: mockAccount,
        trongridTransaction: mockTx,
        trc20Transfers,
      });

      expect(result).not.toBeNull();
      expect(result?.type).not.toStrictEqual(TransactionType.Swap);
    });

    it('does not detect TRX swap when there are no internal transactions', () => {
      const mockTx = {
        ...swapTransactionMock,
        internal_transactions: [],
      } as unknown as TransactionInfo;

      const trc20Transfers: ContractTransactionInfo[] = [
        {
          transaction_id: mockTx.txID,
          token_info: {
            symbol: 'USDT',
            address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            decimals: 6,
            name: 'Tether USD',
          },
          block_timestamp: 1632825600000,
          from: 'TContract',
          to: mockAccount.address,
          type: 'Transfer',
          value: '50000000',
        },
      ];

      const result = TransactionMapper.mapTransaction({
        scope: Network.Mainnet,
        account: mockAccount,
        trongridTransaction: mockTx,
        trc20Transfers,
      });

      expect(result).not.toBeNull();
      expect(result?.type).toStrictEqual(TransactionType.Receive);
    });

    it('handles TRX movements with zero callValue correctly', () => {
      const mockTx = {
        ...swapTransactionMock,
        internal_transactions: [
          {
            from_address: mockAccount.address.toLowerCase(),
            to_address: 'TContractAddress',
            data: {
              call_value: { _: 0 },
              note: '',
              rejected: false,
            },
            internal_tx_id: 'internal-0',
          },
        ],
      } as unknown as TransactionInfo;

      const trc20Transfers: ContractTransactionInfo[] = [
        {
          transaction_id: mockTx.txID,
          token_info: {
            symbol: 'USDT',
            address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            decimals: 6,
            name: 'Tether USD',
          },
          block_timestamp: 1632825600000,
          from: 'TContract',
          to: mockAccount.address,
          type: 'Transfer',
          value: '50000000',
        },
      ];

      const result = TransactionMapper.mapTransaction({
        scope: Network.Mainnet,
        account: mockAccount,
        trongridTransaction: mockTx,
        trc20Transfers,
      });

      expect(result).not.toBeNull();
      expect(result?.type).toStrictEqual(TransactionType.Receive);
    });
  });

  describe('TRC20-Only Transactions', () => {
    it('maps TRC20-only transactions in mapTransactions', () => {
      const rawTransactions: TransactionInfo[] = [
        nativeTransferMock,
        trc10TransferMock,
        trc20TransferMock,
      ] as TransactionInfo[];

      const trc20Transactions = [
        ...contractInfoMock.data,
        {
          transaction_id: 'trc20-only-tx-id',
          token_info: {
            symbol: 'AIRDROP',
            address: 'TAirdropTokenAddress',
            decimals: 18,
            name: 'Airdrop Token',
          },
          block_timestamp: 1632825600000,
          from: 'TSomeContract',
          to: mockAccount.address,
          type: 'Transfer',
          value: '1000000000000000000',
        },
      ] as ContractTransactionInfo[];

      const result = TransactionMapper.mapTransactions({
        scope: Network.Mainnet,
        account: mockAccount,
        rawTransactions,
        trc20Transactions,
      });

      // 3 raw transactions (native TRX + TRC10 + TRC20 send)
      // + 3 TRC20-only (USDDOLD receive + USDT receive + airdrop)
      expect(result).toHaveLength(6);
      const airdropTx = result.find((tx) => tx.id === 'trc20-only-tx-id');
      expect(airdropTx).toBeDefined();
      expect(airdropTx?.type).toStrictEqual(TransactionType.Receive);
      expect(airdropTx?.from[0]?.asset).toHaveProperty('unit', 'AIRDROP');
      expect(airdropTx?.from[0]?.asset).toHaveProperty('amount', '1');
    });
  });

  describe('TRX-Only Contract Interactions', () => {
    it('maps a TriggerSmartContract with TRX call_value but no TRC20 data', () => {
      const mockTrxOnlyContract = {
        ...trc20TransferMock,
        raw_data: {
          ...trc20TransferMock.raw_data,
          contract: [
            {
              ...trc20TransferMock.raw_data.contract[0],
              parameter: {
                ...trc20TransferMock.raw_data.contract[0]?.parameter,
                value: {
                  owner_address: '41bace09b0c75ff01da2cb86cf05bc0d6d1af21f5d',
                  contract_address:
                    '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
                  call_value: 50000000, // 50 TRX
                  data: '0x',
                },
              },
            },
          ],
        },
      } as unknown as TransactionInfo;

      const result = TransactionMapper.mapTransaction({
        scope: Network.Mainnet,
        account: mockAccount,
        trongridTransaction: mockTrxOnlyContract,
        trc20Transfers: [],
      });

      expect(result).not.toBeNull();
      expect(result?.type).toStrictEqual(TransactionType.Send);
      expect(result?.from[0]?.asset).toBeDefined();
      expect(result?.from[0]?.asset).toHaveProperty('unit', 'TRX');
      expect(result?.from[0]?.asset).toHaveProperty('amount', '50');
      expect(result?.to[0]?.asset).toBeDefined();
      expect(result?.to[0]?.asset).toHaveProperty('unit', 'TRX');
    });
  });

  describe('Defensive mapping gaps', () => {
    const baseTransaction = nativeTransferMock as TransactionInfo;

    const buildStakingTransaction = (
      type: string,
      value: unknown,
      parameter: { value?: unknown } = { value },
    ): TransactionInfo =>
      ({
        ...baseTransaction,
        txID: `${type}-gap`,
        raw_data: {
          ...baseTransaction.raw_data,
          contract: [
            {
              type,
              parameter: {
                ...parameter,
                type_url: `type.googleapis.com/protocol.${type}`,
              },
            },
          ],
        },
      }) as TransactionInfo;

    it('maps a self TRC20 transfer as a swap', () => {
      const transaction = trc20TransferMock as TransactionInfo;
      const transfer: ContractTransactionInfo = {
        transaction_id: transaction.txID,
        token_info: {
          symbol: 'USDT',
          address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
          decimals: 6,
          name: 'Tether USD',
        },
        block_timestamp: trc20TransferMock.block_timestamp,
        from: mockAccount.address,
        to: mockAccount.address,
        type: 'Transfer',
        value: '1000000',
      };

      const result = TransactionMapper.mapTransaction({
        scope: Network.Mainnet,
        account: mockAccount,
        trongridTransaction: transaction,
        trc20Transfers: [transfer],
      });

      expect(result?.type).toStrictEqual(TransactionType.Swap);
    });

    it('returns null for a failed contract call without an owner address', () => {
      const transaction = {
        ...(failedTransactionMock as TransactionInfo),
        raw_data: {
          ...(failedTransactionMock as TransactionInfo).raw_data,
          contract: [
            {
              type: 'TriggerSmartContract',
              parameter: {
                type_url: 'type.googleapis.com/protocol.TriggerSmartContract',
                value: {},
              },
            },
          ],
        },
      } as TransactionInfo;

      expect(
        TransactionMapper.mapTransaction({
          scope: Network.Mainnet,
          account: mockAccount,
          trongridTransaction: transaction,
          trc20Transfers: [],
        }),
      ).toBeNull();
    });

    it('returns null for a TRX-only contract call without a contract address', () => {
      const transaction = buildStakingTransaction('TriggerSmartContract', {
        owner_address: '41bace09b0c75ff01da2cb86cf05bc0d6d1af21f5d',
        call_value: 1_000_000,
      });

      expect(
        TransactionMapper.mapTransaction({
          scope: Network.Mainnet,
          account: mockAccount,
          trongridTransaction: transaction,
          trc20Transfers: [],
        }),
      ).toBeNull();
    });

    it('returns null for freeze transactions with unsupported values', () => {
      const transactions = [
        buildStakingTransaction('FreezeBalanceV2Contract', undefined, {}),
        buildStakingTransaction('FreezeBalanceV2Contract', {}),
        buildStakingTransaction('FreezeBalanceV2Contract', {
          owner_address: '41bace09b0c75ff01da2cb86cf05bc0d6d1af21f5d',
          frozen_balance: 1_000_000,
        }),
      ];

      for (const transaction of transactions) {
        expect(
          TransactionMapper.mapTransaction({
            scope: Network.Mainnet,
            account: mockAccount,
            trongridTransaction: transaction,
          }),
        ).toBeNull();
      }
    });

    it('returns null for unfreeze transactions with unsupported values', () => {
      const transactions = [
        buildStakingTransaction('UnfreezeBalanceV2Contract', undefined, {}),
        buildStakingTransaction('UnfreezeBalanceV2Contract', {}),
        buildStakingTransaction('UnfreezeBalanceV2Contract', {
          owner_address: '41bace09b0c75ff01da2cb86cf05bc0d6d1af21f5d',
          unfreeze_balance: 1_000_000,
        }),
      ];

      for (const transaction of transactions) {
        expect(
          TransactionMapper.mapTransaction({
            scope: Network.Mainnet,
            account: mockAccount,
            trongridTransaction: transaction,
          }),
        ).toBeNull();
      }
    });
  });
});
