import type { Transaction } from '@metamask/keyring-api';
import { asStrictKeyringAccount } from '@metamask/snap-networks-utils';
import { InvalidParamsError } from '@metamask/snaps-sdk';

import { KnownCaip2ChainId } from '../../api';
import type { KnownCaip19IouAssetId, KnownCaip19MptAssetId } from '../../api';
import { AppConfig } from '../../config';
import {
  IOU_DECIMAL_PLACES,
  KEYRING_ACCOUNT_TYPE,
  NATIVE_ASSET_SYMBOL,
} from '../../constants';
import { AccountService } from '../../services/account';
import type { XrplKeyringAccount } from '../../services/account';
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
import { getSlip44AssetId } from '../../utils';
import { noOpLogger } from '../../utils/logger';
import { MultichainMethod } from './api';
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

function keyringAccount(): XrplKeyringAccount {
  return {
    id: accountId,
    address,
    type: KEYRING_ACCOUNT_TYPE,
    options: {
      entropy: {
        type: 'mnemonic',
        id: 'entropy-source-1',
        derivationPath: getDerivationPath(0),
        groupIndex: 0,
      },
      exportable: true,
    },
    methods: Object.values(MultichainMethod),
    scopes: [scope],
    entropySource: 'entropy-source-1',
    derivationPath: getDerivationPath(0),
    index: 0,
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

  beforeEach(() => {
    vi.restoreAllMocks();
    findByAccountId.mockReset();
    handler = new KeyringHandler({
      logger: noOpLogger,
      accountService: new AccountService({
        logger: noOpLogger,
        accountsRepository: {} as AccountsRepository,
        walletService: new WalletService(),
      }),
      onChainAccountService: new OnChainAccountService({
        logger: noOpLogger,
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
        [MultichainMethod.SignTransaction]: { handle: vi.fn() },
      },
    });
  });

  describe('getAccount', () => {
    it('gets an account by its ID', async () => {
      const account = keyringAccount();
      const findByIdSpy = vi
        .spyOn(AccountService.prototype, 'findById')
        .mockResolvedValue(account);

      const result = await handler.getAccount(accountId);

      expect(findByIdSpy).toHaveBeenCalledWith(accountId);
      expect(result).toStrictEqual(asStrictKeyringAccount(account));
    });

    it('propagates errors when account retrieval fails', async () => {
      vi.spyOn(AccountService.prototype, 'findById').mockRejectedValue(
        new Error('Account retrieval failed'),
      );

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
      vi.spyOn(AccountService.prototype, 'findById').mockResolvedValue(
        undefined,
      );

      await expect(handler.getAccount(unknownAccountId)).rejects.toThrow(
        AccountNotFoundException,
      );
    });
  });

  describe('getAccounts', () => {
    it('lists all accounts', async () => {
      const accounts = [keyringAccount()];
      vi.spyOn(AccountService.prototype, 'listAccounts').mockResolvedValue(
        accounts,
      );

      const result = await handler.getAccounts();

      expect(result).toStrictEqual(
        accounts.map((account) => asStrictKeyringAccount(account)),
      );
    });

    it('propagates errors when account listing fails', async () => {
      vi.spyOn(AccountService.prototype, 'listAccounts').mockRejectedValue(
        new Error('Account listing failed'),
      );

      await expect(handler.getAccounts()).rejects.toThrow(
        'Account listing failed',
      );
    });
  });

  describe('exportAccount', () => {
    it('throws DerivedAccountAddressMismatchException when derivation does not match stored address', async () => {
      const account = keyringAccount();
      vi.spyOn(AccountService.prototype, 'resolveAccount').mockResolvedValue({
        account,
      });
      vi.spyOn(WalletService.prototype, 'resolveWallet').mockResolvedValue({
        address: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe',
        secret:
          '0090802A50AA84EFB6CDB225F17C27616EA94048C179142FECF03F4712A07EA7A4',
      } as Wallet);

      await expect(handler.exportAccount(accountId)).rejects.toThrow(
        DerivedAccountAddressMismatchException,
      );
    });
  });

  describe('getAccountAssets', () => {
    it('returns visible on-chain asset ids and caches the account', async () => {
      const account = fundedAccount();
      vi.spyOn(AccountService.prototype, 'resolveAccount').mockResolvedValue({
        account: keyringAccount(),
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
      vi.spyOn(AccountService.prototype, 'resolveAccount').mockResolvedValue({
        account: keyringAccount(),
      });
      vi.spyOn(
        OnChainAccountService.prototype,
        'fetchAccountWithAllAssetsBalances',
      ).mockRejectedValue(new AccountNotActivatedException(address, scope));

      const result = await handler.getAccountAssets(accountId);

      expect(result).toStrictEqual([getSlip44AssetId(scope)]);
    });

    it('propagates errors when listing assets fails for another reason', async () => {
      vi.spyOn(AccountService.prototype, 'resolveAccount').mockResolvedValue({
        account: keyringAccount(),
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
      vi.spyOn(AccountService.prototype, 'resolveAccount').mockResolvedValue({
        account: keyringAccount(),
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
      vi.spyOn(AccountService.prototype, 'resolveAccount').mockResolvedValue({
        account: keyringAccount(),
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
      vi.spyOn(AccountService.prototype, 'resolveAccount').mockResolvedValue({
        account: keyringAccount(),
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
      vi.spyOn(AccountService.prototype, 'resolveAccount').mockResolvedValue({
        account: keyringAccount(),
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
      vi.spyOn(AccountService.prototype, 'resolveAccount').mockResolvedValue({
        account: keyringAccount(),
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
      vi.spyOn(AccountService.prototype, 'resolveAccount').mockResolvedValue({
        account: keyringAccount(),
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
      vi.spyOn(AccountService.prototype, 'resolveAccount').mockResolvedValue({
        account: keyringAccount(),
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
      vi.spyOn(AccountService.prototype, 'resolveAccount').mockResolvedValue({
        account: keyringAccount(),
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
      vi.spyOn(AccountService.prototype, 'resolveAccount').mockResolvedValue({
        account: keyringAccount(),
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
});
