import { AccountCreationType } from '@metamask/keyring-api';
import type { Transaction } from '@metamask/keyring-api';
import * as KeyringSnapSdkV2 from '@metamask/keyring-snap-sdk/v2';
import { handleKeyringRequest } from '@metamask/keyring-snap-sdk/v2';
import {
  DEFAULT_METAMASK_ORIGIN,
  asStrictKeyringAccount,
} from '@metamask/snap-networks-utils';
import * as SnapNetworksUtils from '@metamask/snap-networks-utils';
import { InvalidParamsError } from '@metamask/snaps-sdk';
import type { JsonRpcRequest } from '@metamask/snaps-sdk';
import { create } from '@metamask/superstruct';
import type { Mock, MockedFunction } from 'vitest';
import { encode } from 'xrpl';

import { KnownCaip2ChainId } from '../../api';
import type { KnownCaip19IouAssetId, KnownCaip19MptAssetId } from '../../api';
import { AppConfig } from '../../config';
import {
  IOU_DECIMAL_PLACES,
  KEYRING_ACCOUNT_TYPE,
  NATIVE_ASSET_SYMBOL,
  PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL,
} from '../../constants';
import { AccountService } from '../../services/account';
import type { XrplKeyringAccount } from '../../services/account';
import {
  generateMockXrplKeyringAccounts,
  generateXrplKeyringAccount,
} from '../../services/account/__mocks__/account.fixtures';
import { AccountsRepository } from '../../services/account/AccountsRepository';
import {
  AccountNotFoundException,
  DerivedAccountAddressMismatchException,
} from '../../services/account/exceptions';
import type { AssetMetadataService } from '../../services/asset-metadata';
import type { AssetsService } from '../../services/assets';
import { AccountNotActivatedException } from '../../services/network/exceptions';
import type { NetworkService } from '../../services/network/NetworkService';
import {
  OnChainAssetType,
  SerializableIouSpendableBalanceStruct,
  SerializableMptSpendableBalanceStruct,
} from '../../services/on-chain-account';
import { OnChainAccount } from '../../services/on-chain-account/OnChainAccount';
import { OnChainAccountService } from '../../services/on-chain-account/OnChainAccountService';
import type { Wallet } from '../../services/wallet';
import { getDerivationPath, WalletService } from '../../services/wallet';
import { createTestWallet } from '../../services/wallet/__mocks__/wallet.fixtures';
import { getSlip44AssetId } from '../../utils';
import { logger } from '../../utils/logger';
import { MultichainMethod, SignTransactionResponseStruct } from './api';
import type { IKeyringRequestHandler } from './base';
import { ExportAccountException } from './exceptions';
import { KeyringHandler } from './keyring';

const accountId = '11111111-1111-4111-8111-111111111111';
const unknownAccountId = '00000000-0000-4000-8000-000000000000';
const address = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const issuer = 'rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY';
const iouAssetId = `xrpl:0/token:USD.${issuer}` as KnownCaip19IouAssetId;
const removedIouAssetId = `xrpl:0/token:EUR.${issuer}` as KnownCaip19IouAssetId;
const issuanceId = '05FAA0DF561E39FA605779B829BB5974E82B40AF173D6AF3';
const mptAssetId = `xrpl:0/xls33:${issuanceId}` as KnownCaip19MptAssetId;
const scope = KnownCaip2ChainId.Mainnet;
const entropySourceId = 'entropy-source-1';
const transactionHash =
  'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855';
const transaction = encode({
  TransactionType: 'Payment',
  Account: address,
  Destination: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe',
  Amount: '1000000',
  Fee: '12',
  Sequence: 1,
});

function keyringAccount(
  overrides: Partial<XrplKeyringAccount> = {},
): XrplKeyringAccount {
  return {
    id: accountId,
    address,
    type: KEYRING_ACCOUNT_TYPE,
    options: {
      entropy: {
        type: 'mnemonic',
        id: entropySourceId,
        derivationPath: getDerivationPath(0),
        groupIndex: 0,
      },
      exportable: true,
    },
    methods: Object.values(MultichainMethod),
    scopes: [scope],
    entropySource: entropySourceId,
    derivationPath: getDerivationPath(0),
    index: 0,
    ...overrides,
  };
}

function fundedAccount(): OnChainAccount {
  return OnChainAccount.fromSerializable({
    accountId: address,
    sequenceNumber: '1',
    scope,
    meta: {
      ownerCount: 0,
      sponsoringAccountCount: 0,
      sponsoringOwnerCount: 0,
      sponsoredOwnerCount: 0,
      paysOwnBaseReserve: true,
    },
    balances: [
      SerializableIouSpendableBalanceStruct.create({
        type: OnChainAssetType.Iou,
        assetId: iouAssetId,
        balance: '1.5',
        decimals: IOU_DECIMAL_PLACES,
        limit: '10',
        qualityIn: 0,
        qualityOut: 0,
      }),
      SerializableIouSpendableBalanceStruct.create({
        type: OnChainAssetType.Iou,
        assetId: removedIouAssetId,
        balance: '0',
        decimals: IOU_DECIMAL_PLACES,
        limit: '0',
        qualityIn: 0,
        qualityOut: 0,
      }),
      SerializableMptSpendableBalanceStruct.create({
        type: OnChainAssetType.Mpt,
        assetId: mptAssetId,
        mptAmount: '1500000',
        lockedAmount: '0',
        balance: '1500000',
        decimals: 6,
      }),
    ],
    rawNativeBalance: '2000000',
  });
}

function transactions(ids: string[]): Transaction[] {
  return ids.map((id) => ({ id }) as Transaction);
}

describe('KeyringHandler', () => {
  const findByAccountId = vi.fn();
  let handler: KeyringHandler;
  let mockAccount: XrplKeyringAccount;
  let mockSignTransactionHandler: IKeyringRequestHandler;

  type AccountServiceSpies = {
    listAccountsSpy: Mock<AccountService['listAccounts']>;
    findByIdSpy: Mock<AccountService['findById']>;
    deleteSpy: Mock<AccountService['delete']>;
    resolveAccountSpy: Mock<AccountService['resolveAccount']>;
    batchCreateAccountSpy: Mock<AccountService['batchCreate']>;
    findByIdsSpy: Mock<AccountService['findByIds']>;
  };

  const getAccountServiceSpies = (): AccountServiceSpies => ({
    listAccountsSpy: vi.spyOn(AccountService.prototype, 'listAccounts'),
    findByIdSpy: vi.spyOn(AccountService.prototype, 'findById'),
    deleteSpy: vi.spyOn(AccountService.prototype, 'delete'),
    resolveAccountSpy: vi.spyOn(AccountService.prototype, 'resolveAccount'),
    batchCreateAccountSpy: vi.spyOn(AccountService.prototype, 'batchCreate'),
    findByIdsSpy: vi.spyOn(AccountService.prototype, 'findByIds'),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // Spies, not `vi.mock`: those modules are already loaded by other files
    // when workers share a module graph.
    vi.spyOn(KeyringSnapSdkV2, 'handleKeyringRequest').mockResolvedValue(
      undefined,
    );
    vi.spyOn(SnapNetworksUtils, 'validateOrigin').mockImplementation(
      () => undefined,
    );

    mockSignTransactionHandler = { handle: vi.fn() };
    findByAccountId.mockReset();

    handler = new KeyringHandler({
      logger,
      accountService: new AccountService({
        logger,
        accountsRepository: {} as AccountsRepository,
        walletService: new WalletService(),
      }),
      onChainAccountService: new OnChainAccountService({
        logger,
        networkService: {} as NetworkService,
        assetsService: {} as AssetsService,
        assetMetadataService: {} as AssetMetadataService,
      }),
      transactionService: {
        findByAccountId,
      } as unknown as ConstructorParameters<
        typeof KeyringHandler
      >[0]['transactionService'],
      walletService: new WalletService(),
      handlers: {
        [MultichainMethod.SignTransaction]: mockSignTransactionHandler,
      },
    });

    mockAccount = keyringAccount();
  });

  describe('handle', () => {
    const request = {
      method: 'keyring_getAccounts',
      id: '1',
      jsonrpc: '2.0',
    } as JsonRpcRequest;

    it('routes keyring methods to the v2 dispatcher', async () => {
      vi.mocked(handleKeyringRequest).mockResolvedValue([]);

      const result = await handler.handle(DEFAULT_METAMASK_ORIGIN, request);

      expect(handleKeyringRequest).toHaveBeenCalledWith(handler, request);
      expect(result).toStrictEqual([]);
    });

    it('returns null if the dispatcher returns null', async () => {
      vi.mocked(handleKeyringRequest).mockResolvedValue(null);

      const result = await handler.handle(DEFAULT_METAMASK_ORIGIN, request);

      expect(result).toBeNull();
    });

    it('does not log the keyring result (exportAccount returns a private key)', async () => {
      const privateKey =
        '0090802A50AA84EFB6CDB225F17C27616EA94048C179142FECF03F4712A07EA7A4';
      vi.mocked(handleKeyringRequest).mockResolvedValue({
        type: 'private-key',
        encoding: PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL,
        privateKey,
      });

      await handler.handle(DEFAULT_METAMASK_ORIGIN, {
        method: 'keyring_exportAccount',
        id: '1',
        jsonrpc: '2.0',
      });

      expect(JSON.stringify(vi.mocked(logger.debug).mock.calls)).not.toContain(
        privateKey,
      );
    });
  });

  describe('getAccount', () => {
    it('gets an account by its ID', async () => {
      const { findByIdSpy } = getAccountServiceSpies();
      findByIdSpy.mockResolvedValue(mockAccount);

      const result = await handler.getAccount(accountId);

      expect(findByIdSpy).toHaveBeenCalledWith(accountId);
      expect(result).toStrictEqual(asStrictKeyringAccount(mockAccount));
    });

    it('propagates errors when account retrieval fails', async () => {
      const { findByIdSpy } = getAccountServiceSpies();
      findByIdSpy.mockRejectedValue(new Error('Account retrieval failed'));

      await expect(handler.getAccount(accountId)).rejects.toThrow(
        'Account retrieval failed',
      );
    });

    it('throws an error if the account ID is not a valid account ID', async () => {
      await expect(handler.getAccount('not-uuid')).rejects.toThrow(
        InvalidParamsError,
      );
    });

    it('throws for an unknown account id', async () => {
      const { findByIdSpy } = getAccountServiceSpies();
      findByIdSpy.mockResolvedValue(undefined);

      await expect(handler.getAccount(unknownAccountId)).rejects.toThrow(
        AccountNotFoundException,
      );
    });
  });

  describe('getAccounts', () => {
    it('lists all accounts', async () => {
      const expectedAccounts = generateMockXrplKeyringAccounts(
        5,
        entropySourceId,
      );
      const { listAccountsSpy } = getAccountServiceSpies();
      listAccountsSpy.mockResolvedValue(expectedAccounts);

      const result = await handler.getAccounts();

      expect(result).toStrictEqual(
        expectedAccounts.map((account) => asStrictKeyringAccount(account)),
      );
    });

    it('propagates errors when account listing fails', async () => {
      const { listAccountsSpy } = getAccountServiceSpies();
      listAccountsSpy.mockRejectedValue(new Error('Account listing failed'));

      await expect(handler.getAccounts()).rejects.toThrow(
        'Account listing failed',
      );
    });
  });

  describe('createAccounts', () => {
    const accountsAt = (...indexes: number[]): XrplKeyringAccount[] =>
      indexes.map((index) =>
        generateXrplKeyringAccount(
          `id-${index}`,
          mockAccount.address,
          entropySourceId,
          index,
        ),
      );

    const mockGetWalletResolver = (): MockedFunction<
      (index: number) => Promise<Wallet>
    > => {
      const walletResolver = vi.fn(
        async (_index: number) => ({ address: mockAccount.address }) as Wallet,
      );
      vi.spyOn(WalletService.prototype, 'getWalletResolver').mockResolvedValue(
        walletResolver,
      );

      return walletResolver;
    };

    it('creates one account for bip44:derive-index', async () => {
      const { batchCreateAccountSpy } = getAccountServiceSpies();
      const walletResolver = mockGetWalletResolver();
      batchCreateAccountSpy.mockResolvedValue([mockAccount]);

      const result = await handler.createAccounts({
        type: AccountCreationType.Bip44DeriveIndex,
        entropySource: entropySourceId,
        groupIndex: 2,
      });

      expect(batchCreateAccountSpy).toHaveBeenCalledWith({
        entropySource: entropySourceId,
        fromIndex: 2,
        toIndex: 2,
        walletResolver: expect.any(Promise),
      });
      expect(
        await batchCreateAccountSpy.mock.calls[0]?.[0]?.walletResolver,
      ).toBe(walletResolver);
      expect(result).toStrictEqual([asStrictKeyringAccount(mockAccount)]);
    });

    it('creates accounts for each index in bip44:derive-index-range', async () => {
      const { batchCreateAccountSpy } = getAccountServiceSpies();
      const walletResolver = mockGetWalletResolver();
      batchCreateAccountSpy.mockResolvedValue(accountsAt(1, 2, 3));

      const result = await handler.createAccounts({
        type: AccountCreationType.Bip44DeriveIndexRange,
        entropySource: entropySourceId,
        range: { from: 1, to: 3 },
      });

      expect(batchCreateAccountSpy).toHaveBeenCalledWith({
        entropySource: entropySourceId,
        fromIndex: 1,
        toIndex: 3,
        walletResolver: expect.any(Promise),
      });
      expect(
        await batchCreateAccountSpy.mock.calls[0]?.[0]?.walletResolver,
      ).toBe(walletResolver);
      expect(result).toHaveLength(3);
      expect(result[0]?.options).toMatchObject({
        entropy: expect.objectContaining({ groupIndex: 1 }),
      });
      expect(result[2]?.options).toMatchObject({
        entropy: expect.objectContaining({ groupIndex: 3 }),
      });
    });

    it('propagates errors when account creation fails', async () => {
      const { batchCreateAccountSpy } = getAccountServiceSpies();
      mockGetWalletResolver();
      batchCreateAccountSpy.mockRejectedValue(new Error('Batch create failed'));

      await expect(
        handler.createAccounts({
          type: AccountCreationType.Bip44DeriveIndexRange,
          entropySource: entropySourceId,
          range: { from: 0, to: 2 },
        }),
      ).rejects.toThrow('Batch create failed');
    });

    it('creates the discovered account when it is activated on chain', async () => {
      const { batchCreateAccountSpy } = getAccountServiceSpies();
      const mockWalletResolver = vi
        .fn()
        .mockResolvedValue({ address: mockAccount.address });
      vi.spyOn(WalletService.prototype, 'getWalletResolver').mockResolvedValue(
        mockWalletResolver,
      );
      vi.spyOn(
        OnChainAccountService.prototype,
        'isAccountActivated',
      ).mockResolvedValue(true);
      batchCreateAccountSpy.mockResolvedValue([mockAccount]);

      const result = await handler.createAccounts({
        type: AccountCreationType.Bip44Discover,
        entropySource: entropySourceId,
        groupIndex: 0,
      });

      expect(batchCreateAccountSpy).toHaveBeenCalledWith({
        entropySource: entropySourceId,
        fromIndex: 0,
        toIndex: 0,
        walletResolver: mockWalletResolver,
      });
      expect(result).toStrictEqual([asStrictKeyringAccount(mockAccount)]);
    });

    it('creates no account when discovery finds no on-chain activity', async () => {
      const { batchCreateAccountSpy } = getAccountServiceSpies();
      const mockWalletResolver = vi
        .fn()
        .mockResolvedValue({ address: mockAccount.address });
      vi.spyOn(WalletService.prototype, 'getWalletResolver').mockResolvedValue(
        mockWalletResolver,
      );
      vi.spyOn(
        OnChainAccountService.prototype,
        'isAccountActivated',
      ).mockResolvedValue(false);

      const result = await handler.createAccounts({
        type: AccountCreationType.Bip44Discover,
        entropySource: entropySourceId,
        groupIndex: 0,
      });

      expect(result).toStrictEqual([]);
      expect(batchCreateAccountSpy).not.toHaveBeenCalled();
    });

    it('fetches entropy once via the coin-type path for bip44:discover regardless of on-chain activity', async () => {
      const { batchCreateAccountSpy } = getAccountServiceSpies();
      const getWalletResolverSpy = vi
        .spyOn(WalletService.prototype, 'getWalletResolver')
        .mockResolvedValue(
          vi.fn().mockResolvedValue({ address: mockAccount.address }),
        );

      // No activity — early return path
      vi.spyOn(
        OnChainAccountService.prototype,
        'isAccountActivated',
      ).mockResolvedValue(false);

      await handler.createAccounts({
        type: AccountCreationType.Bip44Discover,
        entropySource: entropySourceId,
        groupIndex: 0,
      });

      expect(getWalletResolverSpy).toHaveBeenCalledTimes(1);
      expect(getWalletResolverSpy).toHaveBeenCalledWith(entropySourceId);

      getWalletResolverSpy.mockClear();

      // With activity — account creation path
      vi.spyOn(
        OnChainAccountService.prototype,
        'isAccountActivated',
      ).mockResolvedValue(true);
      batchCreateAccountSpy.mockResolvedValue([mockAccount]);

      await handler.createAccounts({
        type: AccountCreationType.Bip44Discover,
        entropySource: entropySourceId,
        groupIndex: 0,
      });

      expect(getWalletResolverSpy).toHaveBeenCalledTimes(1);
    });

    it('throws when create account option type is not supported', async () => {
      await expect(
        handler.createAccounts({
          type: AccountCreationType.Bip44DerivePath,
          entropySource: entropySourceId,
          derivationPath: getDerivationPath(0),
        }),
      ).rejects.toThrow('Unsupported create account option type');
    });
  });

  describe('getAccountAssets', () => {
    it('returns visible on-chain asset ids and caches the account', async () => {
      const account = fundedAccount();
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({
        account: mockAccount,
      });
      const fetchAccountWithAllAssetsBalancesSpy = vi
        .spyOn(
          OnChainAccountService.prototype,
          'fetchAccountWithAllAssetsBalances',
        )
        .mockResolvedValue(account);

      const result = await handler.getAccountAssets(accountId);

      expect(fetchAccountWithAllAssetsBalancesSpy).toHaveBeenCalledWith(
        address,
        scope,
      );
      expect(result).toStrictEqual(account.assetIds);
      expect(result).not.toContain(removedIouAssetId);
    });

    it('returns the native asset id when the account is not activated', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({
        account: mockAccount,
      });
      vi.spyOn(
        OnChainAccountService.prototype,
        'fetchAccountWithAllAssetsBalances',
      ).mockRejectedValue(new AccountNotActivatedException(address, scope));

      const result = await handler.getAccountAssets(accountId);

      expect(result).toStrictEqual([getSlip44AssetId(scope)]);
    });

    it('propagates errors when listing assets fails for another reason', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({
        account: mockAccount,
      });
      vi.spyOn(
        OnChainAccountService.prototype,
        'fetchAccountWithAllAssetsBalances',
      ).mockRejectedValue(new Error('Ledger unavailable'));

      await expect(handler.getAccountAssets(accountId)).rejects.toThrow(
        'Ledger unavailable',
      );
    });

    it('rejects an invalid account id', async () => {
      await expect(handler.getAccountAssets('not-uuid')).rejects.toThrow(
        InvalidParamsError,
      );
    });
  });

  describe('getAccountTransactions', () => {
    const transactionIds = [
      '1111111111111111111111111111111111111111111111111111111111111111',
      '2222222222222222222222222222222222222222222222222222222222222222',
      '3333333333333333333333333333333333333333333333333333333333333333',
      '4444444444444444444444444444444444444444444444444444444444444444',
      '5555555555555555555555555555555555555555555555555555555555555555',
    ];
    const unknownTransactionId =
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

    it('lists the account transactions', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({
        account: mockAccount,
      });
      const listed = transactions(transactionIds);
      findByAccountId.mockResolvedValue(listed);

      const result = await handler.getAccountTransactions(accountId, {
        limit: 10,
      });

      expect(result).toStrictEqual({
        data: listed,
        next: null,
      });
    });

    it('lists the account transactions with pagination', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({
        account: mockAccount,
      });
      const listed = transactions(transactionIds);
      findByAccountId.mockResolvedValue(listed);

      const result = await handler.getAccountTransactions(accountId, {
        limit: 2,
        next: transactionIds[1],
      });

      expect(result).toStrictEqual({
        data: listed.slice(1, 3),
        next: transactionIds[3],
      });
    });

    it('throws when the pagination cursor does not match any transaction', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({
        account: mockAccount,
      });
      findByAccountId.mockResolvedValue(transactions(transactionIds));

      await expect(
        handler.getAccountTransactions(accountId, {
          limit: 2,
          next: unknownTransactionId,
        }),
      ).rejects.toThrow(InvalidParamsError);
    });
  });

  describe('getAccountBalances', () => {
    const slipId = getSlip44AssetId(scope);

    it('returns native, IOU, and MPT balances and skips a removed trust line', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({
        account: mockAccount,
      });
      vi.spyOn(
        OnChainAccountService.prototype,
        'fetchAccountWithAllAssetsBalances',
      ).mockResolvedValue(fundedAccount());

      const result = await handler.getAccountBalances(accountId, [
        slipId,
        iouAssetId,
        removedIouAssetId,
        mptAssetId,
      ]);

      expect(result).toStrictEqual({
        [slipId]: {
          unit: NATIVE_ASSET_SYMBOL,
          amount: '2',
          metadata: {
            spendableBalance: '1000000',
            minimumReserveBalance: '1000000',
          },
        },
        [iouAssetId]: {
          unit: 'USD',
          amount: '1.5',
          metadata: {
            limit: '10',
          },
        },
        [mptAssetId]: {
          unit: issuanceId,
          amount: '1.5',
          metadata: {
            status: 1, // MptHolderStatus.HolderOptedIn
          },
        },
      });
    });

    it('reuses the account cached by getAccountAssets', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({
        account: mockAccount,
      });
      const fetchAccountWithAllAssetsBalancesSpy = vi
        .spyOn(
          OnChainAccountService.prototype,
          'fetchAccountWithAllAssetsBalances',
        )
        .mockResolvedValue(fundedAccount());

      await handler.getAccountAssets(accountId);
      fetchAccountWithAllAssetsBalancesSpy.mockClear();

      const result = await handler.getAccountBalances(accountId, [slipId]);

      expect(fetchAccountWithAllAssetsBalancesSpy).not.toHaveBeenCalled();
      expect(result[slipId]?.amount).toBe('2');
    });

    it('loads the ledger again when the cached account has expired', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({
        account: mockAccount,
      });
      const fetchAccountWithAllAssetsBalancesSpy = vi
        .spyOn(
          OnChainAccountService.prototype,
          'fetchAccountWithAllAssetsBalances',
        )
        .mockResolvedValue(fundedAccount());
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000);

      await handler.getAccountAssets(accountId);
      nowSpy.mockReturnValue(
        1_000 + AppConfig.cache.ttlMilliseconds.fetchOnChainAccount + 1,
      );
      fetchAccountWithAllAssetsBalancesSpy.mockClear();

      await handler.getAccountBalances(accountId, [slipId]);

      expect(fetchAccountWithAllAssetsBalancesSpy).toHaveBeenCalledTimes(1);
      nowSpy.mockRestore();
    });

    it('returns a zero native balance when the account is not activated', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({
        account: mockAccount,
      });
      const fetchAccountWithAllAssetsBalancesSpy = vi
        .spyOn(
          OnChainAccountService.prototype,
          'fetchAccountWithAllAssetsBalances',
        )
        .mockRejectedValue(new AccountNotActivatedException(address, scope));

      await handler.getAccountAssets(accountId);
      fetchAccountWithAllAssetsBalancesSpy.mockClear();

      const result = await handler.getAccountBalances(accountId, [slipId]);

      expect(fetchAccountWithAllAssetsBalancesSpy).not.toHaveBeenCalled();
      expect(result).toStrictEqual({
        [slipId]: {
          unit: NATIVE_ASSET_SYMBOL,
          amount: '0',
          metadata: {
            spendableBalance: '0',
            minimumReserveBalance: '0',
          },
        },
      });
    });

    it('loads the ledger when a previous asset read failed and was not cached', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({
        account: mockAccount,
      });
      const fetchAccountWithAllAssetsBalancesSpy = vi
        .spyOn(
          OnChainAccountService.prototype,
          'fetchAccountWithAllAssetsBalances',
        )
        .mockRejectedValueOnce(new Error('Ledger unavailable'))
        .mockResolvedValue(fundedAccount());

      await expect(handler.getAccountAssets(accountId)).rejects.toThrow(
        'Ledger unavailable',
      );

      const result = await handler.getAccountBalances(accountId, [slipId]);

      expect(fetchAccountWithAllAssetsBalancesSpy).toHaveBeenCalledTimes(2);
      expect(result[slipId]?.amount).toBe('2');
    });

    it('propagates errors when balance resolution fails for another reason', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({
        account: mockAccount,
      });
      vi.spyOn(
        OnChainAccountService.prototype,
        'fetchAccountWithAllAssetsBalances',
      ).mockRejectedValue(new Error('Ledger unavailable'));

      await expect(
        handler.getAccountBalances(accountId, [slipId]),
      ).rejects.toThrow('Ledger unavailable');
    });
  });

  describe('resolveAccountAddress', () => {
    it('resolves an account address from opts.address', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({
        account: mockAccount,
      });

      const result = await handler.resolveAccountAddress(
        KnownCaip2ChainId.Mainnet,
        {
          method: MultichainMethod.SignTransaction,
          id: '1',
          jsonrpc: '2.0',
          params: {
            opts: { address: mockAccount.address },
          },
        },
      );

      expect(resolveAccountSpy).toHaveBeenCalledWith({
        scope: KnownCaip2ChainId.Mainnet,
        accountAddress: mockAccount.address,
      });
      expect(result).toStrictEqual({
        address: `${KnownCaip2ChainId.Mainnet}:${mockAccount.address}`,
      });
    });

    it('returns null when the account is not in this snap (AccountNotFoundException)', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockRejectedValue(
        new AccountNotFoundException(mockAccount.address),
      );

      const result = await handler.resolveAccountAddress(
        KnownCaip2ChainId.Mainnet,
        {
          method: MultichainMethod.SignTransaction,
          id: '1',
          jsonrpc: '2.0',
          params: { opts: { address: mockAccount.address } },
        },
      );

      expect(result).toBeNull();
    });

    it('propagates errors when account address resolution fails for other reasons', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockRejectedValue(
        new Error('Account address resolution failed'),
      );

      await expect(
        handler.resolveAccountAddress(KnownCaip2ChainId.Mainnet, {
          method: MultichainMethod.SignTransaction,
          id: '1',
          jsonrpc: '2.0',
          params: { opts: { address: mockAccount.address } },
        }),
      ).rejects.toThrow('Account address resolution failed');
    });

    it('throws an error if the account address resolution request is invalid', async () => {
      await expect(
        handler.resolveAccountAddress(KnownCaip2ChainId.Mainnet, {
          method: 'invalid:method',
          id: '1',
          jsonrpc: '2.0',
          params: {
            opts: { address: mockAccount.address },
          },
        }),
      ).rejects.toThrow(InvalidParamsError);
    });
  });

  describe('exportAccount', () => {
    const walletMatchingAccount = (): {
      account: XrplKeyringAccount;
      wallet: Wallet;
    } => {
      const wallet = createTestWallet(0);
      const account = keyringAccount({
        address: wallet.address,
        index: 0,
        derivationPath: getDerivationPath(0),
        options: {
          entropy: {
            type: 'mnemonic',
            id: entropySourceId,
            derivationPath: getDerivationPath(0),
            groupIndex: 0,
          },
          exportable: true,
        },
      });
      return { account, wallet };
    };

    it('exports the account private key as hexadecimal', async () => {
      const { account, wallet } = walletMatchingAccount();
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({ account });
      vi.spyOn(WalletService.prototype, 'resolveWallet').mockResolvedValue(
        wallet,
      );

      const result = await handler.exportAccount(accountId, {
        type: 'private-key',
        encoding: PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL,
      });

      expect(result).toStrictEqual({
        type: 'private-key',
        encoding: PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL,
        privateKey: wallet.secret,
      });
    });

    it('defaults encoding to hexadecimal when options omit encoding', async () => {
      const { account, wallet } = walletMatchingAccount();
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({ account });
      vi.spyOn(WalletService.prototype, 'resolveWallet').mockResolvedValue(
        wallet,
      );

      const result = await handler.exportAccount(accountId, {
        type: 'private-key',
      } as Parameters<KeyringHandler['exportAccount']>[1]);
      expect(result.encoding).toBe(PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL);
    });

    it('defaults to hexadecimal encoding when options are omitted', async () => {
      const { account, wallet } = walletMatchingAccount();
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({ account });
      vi.spyOn(WalletService.prototype, 'resolveWallet').mockResolvedValue(
        wallet,
      );

      const result = await handler.exportAccount(accountId);

      expect(result).toStrictEqual({
        type: 'private-key',
        encoding: PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL,
        privateKey: wallet.secret,
      });
    });

    it('throws if the account id is not a uuid', async () => {
      await expect(
        handler.exportAccount('not-a-uuid', {
          type: 'private-key',
          encoding: PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL,
        }),
      ).rejects.toThrow(InvalidParamsError);
    });

    it('throws if the account is not found', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockRejectedValue(
        new AccountNotFoundException(unknownAccountId),
      );

      await expect(
        handler.exportAccount(unknownAccountId, {
          type: 'private-key',
          encoding: PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL,
        }),
      ).rejects.toThrow(AccountNotFoundException);
    });

    it('rejects an unsupported encoding', async () => {
      await expect(
        handler.exportAccount(accountId, {
          type: 'private-key',
          encoding: 'utf-8' as unknown as 'hexadecimal',
        }),
      ).rejects.toThrow(/Expected/u);
    });

    it('rejects base32 export encoding', async () => {
      await expect(
        handler.exportAccount(accountId, {
          type: 'private-key',
          encoding: 'base32',
        }),
      ).rejects.toThrow(InvalidParamsError);
    });

    it('rejects base58 export encoding', async () => {
      await expect(
        handler.exportAccount(accountId, {
          type: 'private-key',
          encoding: 'base58',
        }),
      ).rejects.toThrow(InvalidParamsError);
    });

    it('rejects an unsupported export type', async () => {
      await expect(
        handler.exportAccount(accountId, {
          type: 'mnemonic' as unknown as 'private-key',
          encoding: PRIVATE_KEY_EXPORT_ENCODING_HEXADECIMAL,
        }),
      ).rejects.toThrow(/Expected/u);
    });

    it('propagates wallet resolution errors', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({ account: mockAccount });
      vi.spyOn(WalletService.prototype, 'resolveWallet').mockRejectedValue(
        new Error('derivation failed'),
      );

      await expect(handler.exportAccount(accountId)).rejects.toThrow(
        'derivation failed',
      );
    });

    it('throws DerivedAccountAddressMismatchException when derivation does not match stored address', async () => {
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({ account: mockAccount });
      vi.spyOn(WalletService.prototype, 'resolveWallet').mockResolvedValue({
        address: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe',
        secret:
          '0090802A50AA84EFB6CDB225F17C27616EA94048C179142FECF03F4712A07EA7A4',
      } as Wallet);

      await expect(handler.exportAccount(accountId)).rejects.toThrow(
        DerivedAccountAddressMismatchException,
      );
    });

    it('throws ExportAccountException when the derived secret fails validation', async () => {
      const { account, wallet } = walletMatchingAccount();
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({ account });
      vi.spyOn(wallet, 'secret', 'get').mockReturnValue('not-a-secret');
      vi.spyOn(WalletService.prototype, 'resolveWallet').mockResolvedValue(
        wallet,
      );

      await expect(handler.exportAccount(accountId)).rejects.toThrow(
        ExportAccountException,
      );
    });

    it('throws a generic ExportAccountException when reading the secret fails', async () => {
      const { account, wallet } = walletMatchingAccount();
      const { resolveAccountSpy } = getAccountServiceSpies();
      resolveAccountSpy.mockResolvedValue({ account });
      vi.spyOn(wallet, 'secret', 'get').mockImplementation(() => {
        throw new Error('secret() exploded');
      });
      vi.spyOn(WalletService.prototype, 'resolveWallet').mockResolvedValue(
        wallet,
      );

      await expect(handler.exportAccount(accountId)).rejects.toThrow(
        'Error exporting account',
      );
    });
  });

  describe('deleteAccount', () => {
    it('deletes an account', async () => {
      const { deleteSpy } = getAccountServiceSpies();
      deleteSpy.mockResolvedValue(undefined);

      await handler.deleteAccount(accountId);

      expect(deleteSpy).toHaveBeenCalledWith(accountId);
    });

    it('propagates errors when account deletion fails', async () => {
      const { deleteSpy } = getAccountServiceSpies();
      deleteSpy.mockRejectedValue(new Error('Account deletion failed'));

      await expect(handler.deleteAccount(accountId)).rejects.toThrow(
        'Account deletion failed',
      );
    });

    it('deletes idempotently when the account does not exist', async () => {
      const { deleteSpy } = getAccountServiceSpies();
      deleteSpy.mockResolvedValue(undefined);

      expect(await handler.deleteAccount(unknownAccountId)).toBeUndefined();

      expect(deleteSpy).toHaveBeenCalledWith(unknownAccountId);
    });

    it('throws an error if the account deletion request is invalid', async () => {
      await expect(handler.deleteAccount('not-uuid')).rejects.toThrow(
        InvalidParamsError,
      );
    });
  });

  describe('submitRequest', () => {
    const keyringRequestId = '22222222-2222-4222-8222-222222222222';

    it('submits a sign transaction request', async () => {
      const expectedResult = {
        tx_blob: transaction,
        hash: transactionHash,
      };

      vi.mocked(mockSignTransactionHandler.handle).mockResolvedValue(
        expectedResult,
      );

      const signTransactionPayload = {
        id: keyringRequestId,
        origin: DEFAULT_METAMASK_ORIGIN,
        request: {
          method: MultichainMethod.SignTransaction,
          params: { transaction },
        },
        scope: KnownCaip2ChainId.Mainnet,
        account: accountId,
      };

      const result = await handler.submitRequest(signTransactionPayload);

      expect(mockSignTransactionHandler.handle).toHaveBeenCalledTimes(1);
      expect(mockSignTransactionHandler.handle).toHaveBeenCalledWith(
        signTransactionPayload,
      );
      expect(result).toStrictEqual(expectedResult);
    });

    it('throws an error if the request is invalid', async () => {
      await expect(
        handler.submitRequest({
          id: keyringRequestId,
          origin: DEFAULT_METAMASK_ORIGIN,
          request: {
            method: 'invalid:method',
            params: { transaction },
          },
          scope: KnownCaip2ChainId.Mainnet,
          account: accountId,
        }),
      ).rejects.toThrow(InvalidParamsError);

      expect(mockSignTransactionHandler.handle).not.toHaveBeenCalled();
    });

    it('exposes a sign-tx submitRequest result that satisfies the response struct', async () => {
      const expectedResult = {
        tx_blob: transaction,
        hash: transactionHash,
      };
      vi.mocked(mockSignTransactionHandler.handle).mockResolvedValue(
        expectedResult,
      );

      const signTransactionPayload = {
        id: keyringRequestId,
        origin: DEFAULT_METAMASK_ORIGIN,
        request: {
          method: MultichainMethod.SignTransaction,
          params: { transaction },
        },
        scope: KnownCaip2ChainId.Mainnet,
        account: accountId,
      };

      const response = await handler.submitRequest(signTransactionPayload);
      expect(() =>
        create(response, SignTransactionResponseStruct),
      ).not.toThrow();
    });
  });

  describe('setSelectedAccounts', () => {
    it('validates selected accounts against the keyring', async () => {
      const { findByIdsSpy } = getAccountServiceSpies();
      findByIdsSpy.mockResolvedValue([mockAccount]);

      await handler.setSelectedAccounts([accountId]);

      expect(findByIdsSpy).toHaveBeenCalledWith([accountId]);
    });

    it('dedupes duplicate ids before lookup', async () => {
      const { findByIdsSpy } = getAccountServiceSpies();
      findByIdsSpy.mockResolvedValue([mockAccount]);

      await handler.setSelectedAccounts([accountId, accountId]);

      expect(findByIdsSpy).toHaveBeenCalledWith([accountId]);
    });

    it('accepts multiple known accounts', async () => {
      const { findByIdsSpy } = getAccountServiceSpies();
      const secondAccount = generateMockXrplKeyringAccounts(
        1,
        entropySourceId,
      )[0] as XrplKeyringAccount;
      findByIdsSpy.mockResolvedValue([mockAccount, secondAccount]);

      await handler.setSelectedAccounts([accountId, secondAccount.id]);

      expect(findByIdsSpy).toHaveBeenCalledWith([accountId, secondAccount.id]);
    });

    it('validates empty selection against the repo', async () => {
      const { findByIdsSpy } = getAccountServiceSpies();
      findByIdsSpy.mockResolvedValue([]);

      await handler.setSelectedAccounts([]);

      expect(findByIdsSpy).toHaveBeenCalledWith([]);
    });

    it('throws InvalidParamsError when structured params are invalid', async () => {
      const { findByIdsSpy } = getAccountServiceSpies();
      await expect(
        handler.setSelectedAccounts('not-an-array' as unknown as string[]),
      ).rejects.toThrow(InvalidParamsError);

      await expect(
        handler.setSelectedAccounts(['invalid:account:id']),
      ).rejects.toThrow(InvalidParamsError);

      expect(findByIdsSpy).not.toHaveBeenCalled();
    });

    it('throws InvalidParamsError when a valid-looking id does not belong to this keyring', async () => {
      const { findByIdsSpy } = getAccountServiceSpies();
      const unknownId = globalThis.crypto.randomUUID();
      findByIdsSpy.mockResolvedValue([]);

      await expect(handler.setSelectedAccounts([unknownId])).rejects.toThrow(
        InvalidParamsError,
      );

      expect(findByIdsSpy).toHaveBeenCalledWith([unknownId]);
    });

    it('throws InvalidParamsError when only a subset of the ids exist', async () => {
      const { findByIdsSpy } = getAccountServiceSpies();
      const unknownId = globalThis.crypto.randomUUID();
      findByIdsSpy.mockResolvedValue([mockAccount]);

      await expect(
        handler.setSelectedAccounts([accountId, unknownId]),
      ).rejects.toThrow(InvalidParamsError);

      expect(findByIdsSpy).toHaveBeenCalledWith([accountId, unknownId]);
    });
  });
});
