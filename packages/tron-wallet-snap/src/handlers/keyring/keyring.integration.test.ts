import { sha256 } from '@metamask/cryptography/sha';
import type { Transaction } from '@metamask/keyring-api';
import {
  KeyringRpcMethod,
  KeyringSnapRpcMethod,
} from '@metamask/keyring-api/v2';
import {
  UnauthorizedError,
  UserRejectedRequestError,
} from '@metamask/snaps-sdk';
import { bytesToHex, hexToBytes } from '@metamask/utils';
import { TronWeb, Trx, utils } from 'tronweb';

import {
  createIntegrationHarness,
  deriveEntropyNode,
  getTestAddress,
  keyringRequest,
  TEST_ORIGIN,
} from '../../../tests/integration/harness';
import type { IntegrationHarness } from '../../../tests/integration/harness';
import { KnownCaip19Id, Network } from '../../constants';
import type { TronKeyringAccount } from '../../entities/tronKeyringAccount';
import nativeTransferMock from '../../services/transactions/mocks/trongrid/account-transactions/native-transfer.json';
import { TransactionMapper } from '../../services/transactions/TransactionsMapper';
import { TronMultichainMethod } from './keyring-types';

const ACCOUNT_ID = '123e4567-e89b-42d3-a456-426614174000';
const SECOND_ACCOUNT_ID = '223e4567-e89b-42d3-a456-426614174001';
const UNKNOWN_ACCOUNT_ID = '323e4567-e89b-42d3-a456-426614174002';
const USDT_ADDRESS = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const TRX_USDT_UNFUNDED = 'TUpMhErZL2fhh4sVNULAbNKLokS4GjC1F4';

/**
 * Builds a Tron keyring account.
 *
 * @param overrides - Fields to override.
 * @param overrides.id - Account id.
 * @param overrides.address - Base58 TRON address.
 * @param overrides.index - BIP-44 address index.
 * @returns The keyring account.
 */
async function createAccount({
  id = ACCOUNT_ID,
  address,
  index = 0,
}: {
  id?: string;
  address: string;
  index?: number;
}): Promise<TronKeyringAccount> {
  return {
    id,
    address,
    options: {},
    methods: [
      TronMultichainMethod.SignMessage,
      TronMultichainMethod.SignTransaction,
    ],
    type: 'tron:eoa',
    scopes: [Network.Mainnet],
    entropySource: 'primary',
    derivationPath: `m/44'/195'/0'/0/${index}`,
    index,
  };
}

/**
 * Intercepts the on-chain reads `fetchAccountAssetsFromTrongrid` performs.
 *
 * @param harness - The integration harness.
 * @param options - On-chain account state to serve.
 * @param options.address - Account address.
 * @param options.balance - TRX balance in sun.
 * @param options.trc20 - TRC-20 balances in the TronGrid shape.
 */
function mockOnChainAccount(
  harness: IntegrationHarness,
  {
    address,
    balance,
    trc20,
  }: {
    address: string;
    balance: number;
    trc20?: Record<string, string>[];
  },
): void {
  harness
    .tronGridScope()
    .get(`/v1/accounts/${address}`)
    .reply(200, {
      data: [
        {
          address,
          balance,
          ...(trc20 ? { trc20 } : {}),
        },
      ],
      success: true,
      meta: { at: 1, page_size: 1 },
    });

  harness.tronHttpScope().post('/wallet/getaccountresource').reply(200, {
    freeNetUsed: 0,
    freeNetLimit: 600,
    EnergyUsed: 0,
    EnergyLimit: 0,
    NetUsed: 0,
    NetLimit: 0,
  });

  harness.tronHttpScope().post('/wallet/getReward').reply(200, { reward: 0 });
}

/**
 * Intercepts the Token API metadata lookup for the given CAIP-19 asset ids.
 *
 * @param harness - The integration harness.
 * @param assets - Metadata entries to return.
 * @param assets.assetId - CAIP-19 asset id.
 * @param assets.symbol - Token symbol.
 * @param assets.decimals - Token decimals.
 * @param assets.name - Token name.
 */
function mockTokenMetadata(
  harness: IntegrationHarness,
  assets: { assetId: string; symbol: string; decimals: number; name: string }[],
): void {
  harness
    .tokenApiScope()
    .get('/v3/assets')
    .query(true)
    .reply(
      200,
      assets.map((asset) => ({
        assetId: asset.assetId,
        name: asset.name,
        symbol: asset.symbol,
        decimals: asset.decimals,
      })),
    );
}

/**
 * Shape of the TronGrid transfer fixture the signing tests build on.
 */
const transferFixture = nativeTransferMock as unknown as {
  raw_data_hex: string;
  raw_data: {
    contract: {
      type: string;
      parameter: { value: { owner_address: string } };
    }[];
  };
};

/**
 * Reads the transfer contract out of the fixture transaction.
 *
 * @returns The contract of the fixture transaction.
 */
function getFixtureTransfer(): {
  type: string;
  parameter: { value: { owner_address: string } };
} {
  const contract = transferFixture.raw_data.contract[0];

  if (!contract) {
    throw new Error('Fixture transaction has no contract');
  }

  return contract;
}

/**
 * Rewrites the fixture transaction so the given account owns (and signs) it.
 *
 * @param accountAddress - Base58 address that must own the transaction.
 * @returns The serialised transaction a dApp would submit, plus its type.
 */
function buildTransferFor(accountAddress: string): {
  rawDataHex: string;
  type: string;
} {
  const contract = getFixtureTransfer();

  return {
    rawDataHex: transferFixture.raw_data_hex.replace(
      contract.parameter.value.owner_address.slice(2),
      TronWeb.address.toHex(accountAddress).slice(2),
    ),
    type: contract.type,
  };
}

describe('KeyringHandler integration', () => {
  let harness: IntegrationHarness;
  let account: TronKeyringAccount;
  let address: string;

  beforeEach(async () => {
    harness = createIntegrationHarness();
    address = await getTestAddress();
    account = await createAccount({ address });
    await harness.seedAccounts(account);
  });

  describe('handle', () => {
    it('rejects an origin the Snap does not trust', async () => {
      await expect(
        harness.keyringHandler.handle(
          'https://not-a-permitted-origin.example',
          keyringRequest(KeyringSnapRpcMethod.GetAccounts),
        ),
      ).rejects.toThrow(UnauthorizedError);
    });
  });

  describe('getAccounts', () => {
    it('returns the accounts held in state, ordered by entropy source and index', async () => {
      const second = await createAccount({
        id: SECOND_ACCOUNT_ID,
        address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
        index: 1,
      });
      await harness.seedAccounts(second);

      const accounts = await harness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringSnapRpcMethod.GetAccounts),
      );

      expect(accounts).toStrictEqual([
        {
          id: ACCOUNT_ID,
          type: 'tron:eoa',
          address,
          options: {},
          methods: account.methods,
          scopes: [Network.Mainnet],
        },
        {
          id: SECOND_ACCOUNT_ID,
          type: 'tron:eoa',
          address: second.address,
          options: {},
          methods: second.methods,
          scopes: [Network.Mainnet],
        },
      ]);
    });

    it('returns an empty list when no account exists', async () => {
      const emptyHarness = createIntegrationHarness();

      const accounts = await emptyHarness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringSnapRpcMethod.GetAccounts),
      );

      expect(accounts).toStrictEqual([]);
    });
  });

  describe('getAccount', () => {
    it('returns the requested account', async () => {
      const result = await harness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringSnapRpcMethod.GetAccount, { id: ACCOUNT_ID }),
      );

      expect(result).toStrictEqual({
        id: ACCOUNT_ID,
        type: 'tron:eoa',
        address,
        options: {},
        methods: account.methods,
        scopes: [Network.Mainnet],
      });
    });

    it('rejects an unknown account id', async () => {
      await expect(
        harness.keyringHandler.handle(
          TEST_ORIGIN,
          keyringRequest(KeyringSnapRpcMethod.GetAccount, {
            id: UNKNOWN_ACCOUNT_ID,
          }),
        ),
      ).rejects.toThrow(`Account "${UNKNOWN_ACCOUNT_ID}" not found`);
    });
  });

  describe('createAccounts', () => {
    it('derives a batch of accounts and persists them', async () => {
      const freshHarness = createIntegrationHarness();

      const accounts = (await freshHarness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringRpcMethod.CreateAccounts, {
          type: 'bip44:derive-index-range',
          entropySource: 'primary',
          range: { from: 0, to: 1 },
        }),
      )) as TronKeyringAccount[];

      expect(accounts).toHaveLength(2);
      // The first derived account is the account the harness helper derives
      // from the same mnemonic, so the addresses must match.
      expect(accounts[0]?.address).toBe(address);
      expect(accounts[1]?.address).not.toBe(address);

      const storedAccounts = await freshHarness.accountsService.getAll();
      expect(
        storedAccounts.map((storedAccount) => storedAccount.index),
      ).toStrictEqual([0, 1]);
      expect(
        storedAccounts.map((storedAccount) => storedAccount.address),
      ).toStrictEqual(accounts.map((createdAccount) => createdAccount.address));
    });
  });

  describe('getAccountAssets', () => {
    it('returns the native asset and funded tokens, skipping zero-balance tokens', async () => {
      const usdtAssetId = `${Network.Mainnet}/trc20:${USDT_ADDRESS}`;
      mockOnChainAccount(harness, {
        address,
        balance: 10_000_000,
        trc20: [{ [USDT_ADDRESS]: '2500000' }, { [TRX_USDT_UNFUNDED]: '0' }],
      });
      mockTokenMetadata(harness, [
        {
          assetId: usdtAssetId,
          name: 'Tether USD',
          symbol: 'USDT',
          decimals: 6,
        },
        {
          assetId: `${Network.Mainnet}/trc20:${TRX_USDT_UNFUNDED}`,
          name: 'Unfunded token',
          symbol: 'NONE',
          decimals: 6,
        },
      ]);

      const assets = await harness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringSnapRpcMethod.GetAccountAssets, {
          id: ACCOUNT_ID,
        }),
      );

      expect(assets).toStrictEqual([KnownCaip19Id.TrxMainnet, usdtAssetId]);
    });

    it('keeps the native asset visible at zero balance', async () => {
      mockOnChainAccount(harness, { address, balance: 0 });

      const assets = await harness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringSnapRpcMethod.GetAccountAssets, {
          id: ACCOUNT_ID,
        }),
      );

      expect(assets).toStrictEqual([KnownCaip19Id.TrxMainnet]);
    });
  });

  describe('getAccountBalances', () => {
    it('returns balances for the requested assets in display units', async () => {
      mockOnChainAccount(harness, { address, balance: 12_500_000 });

      const balances = await harness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringSnapRpcMethod.GetAccountBalances, {
          id: ACCOUNT_ID,
          assets: [KnownCaip19Id.TrxMainnet],
        }),
      );

      expect(balances).toMatchObject({
        [KnownCaip19Id.TrxMainnet]: {
          unit: 'TRX',
          amount: '12.5',
        },
      });
    });

    it('omits assets it was not asked for', async () => {
      mockOnChainAccount(harness, { address, balance: 1_000_000 });

      const balances = await harness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringSnapRpcMethod.GetAccountBalances, {
          id: ACCOUNT_ID,
          assets: [`${Network.Mainnet}/trc20:${USDT_ADDRESS}`],
        }),
      );

      expect(balances).toStrictEqual({});
    });
  });

  describe('exportAccount', () => {
    it('exports the derived private key', async () => {
      const node = await deriveEntropyNode(["44'", "195'", "0'", '0', '0']);

      const exported = await harness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringSnapRpcMethod.ExportAccount, {
          id: ACCOUNT_ID,
          options: { type: 'private-key', encoding: 'hexadecimal' },
        }),
      );

      expect(exported).toStrictEqual({
        type: 'private-key',
        encoding: 'hexadecimal',
        privateKey: node.privateKey?.replace(/^0x/iu, ''),
      });
    });

    it('rejects an unsupported private key encoding', async () => {
      await expect(
        harness.keyringHandler.handle(
          TEST_ORIGIN,
          keyringRequest(KeyringSnapRpcMethod.ExportAccount, {
            id: ACCOUNT_ID,
            options: { type: 'private-key', encoding: 'base58' },
          }),
        ),
      ).rejects.toThrow('Only hexadecimal private key export is supported');
    });
  });

  describe('deleteAccount', () => {
    it('removes the account from state', async () => {
      await harness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringSnapRpcMethod.DeleteAccount, { id: ACCOUNT_ID }),
      );

      expect(await harness.accountsService.findById(ACCOUNT_ID)).toBeNull();
    });

    it('rejects an unknown account id', async () => {
      await expect(
        harness.keyringHandler.handle(
          TEST_ORIGIN,
          keyringRequest(KeyringSnapRpcMethod.DeleteAccount, {
            id: UNKNOWN_ACCOUNT_ID,
          }),
        ),
      ).rejects.toThrow(`Account "${UNKNOWN_ACCOUNT_ID}" not found`);
    });
  });

  describe('resolveAccountAddress', () => {
    it('returns the CAIP-10 address of a keyring account', async () => {
      const resolved = await harness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringSnapRpcMethod.ResolveAccountAddress, {
          scope: Network.Mainnet,
          request: {
            jsonrpc: '2.0',
            id: 1,
            method: TronMultichainMethod.SignMessage,
            params: { address },
          },
        }),
      );

      expect(resolved).toStrictEqual({
        address: `${Network.Mainnet}:${address}`,
      });
    });

    it('rejects an address the keyring does not hold', async () => {
      await expect(
        harness.keyringHandler.handle(
          TEST_ORIGIN,
          keyringRequest(KeyringSnapRpcMethod.ResolveAccountAddress, {
            scope: Network.Mainnet,
            request: {
              jsonrpc: '2.0',
              id: 1,
              method: TronMultichainMethod.SignMessage,
              params: { address: 'TUpMhErZL2fhh4sVNULAbNKLokS4GjC1F4' },
            },
          }),
        ),
      ).rejects.toThrow(
        'Account not found in keyring for address: TUpMhErZL2fhh4sVNULAbNKLokS4GjC1F4',
      );
    });
  });

  describe('submitRequest', () => {
    it('signs a message after the user confirms it', async () => {
      const message = 'Sign in to the integration test';

      const result = (await harness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringSnapRpcMethod.SubmitRequest, {
          id: '423e4567-e89b-42d3-a456-426614174003',
          origin: TEST_ORIGIN,
          account: ACCOUNT_ID,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignMessage,
            params: {
              address,
              message: Buffer.from(message, 'utf8').toString('base64'),
            },
          },
        }),
      )) as { signature: string };

      expect(result.signature.replace(/^0x/iu, '')).toHaveLength(130);
      // The signature must recover to the account that signed it.
      expect(Trx.verifyMessageV2(message, result.signature)).toBe(address);
    });

    it('rejects the request when the user declines the confirmation', async () => {
      harness.setDialogResult(false);

      await expect(
        harness.keyringHandler.handle(
          TEST_ORIGIN,
          keyringRequest(KeyringSnapRpcMethod.SubmitRequest, {
            id: '423e4567-e89b-42d3-a456-426614174004',
            origin: TEST_ORIGIN,
            account: ACCOUNT_ID,
            scope: Network.Mainnet,
            request: {
              method: TronMultichainMethod.SignMessage,
              params: {
                address,
                message: Buffer.from('rejected', 'utf8').toString('base64'),
              },
            },
          }),
        ),
      ).rejects.toThrow(UserRejectedRequestError);
    });

    it('signs a submitted transaction without broadcasting it', async () => {
      const { rawDataHex, type } = buildTransferFor(address);

      const result = (await harness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringSnapRpcMethod.SubmitRequest, {
          id: '423e4567-e89b-42d3-a456-426614174006',
          origin: TEST_ORIGIN,
          account: ACCOUNT_ID,
          scope: Network.Mainnet,
          request: {
            method: TronMultichainMethod.SignTransaction,
            params: {
              address,
              transaction: { rawDataHex, type },
            },
          },
        }),
      )) as { signature: string };

      // Signing must not broadcast: the dApp broadcasts with its own TxID.
      expect(
        harness.snapRequest.mock.calls.filter(([request]) =>
          JSON.stringify(request).includes('broadcast'),
        ),
      ).toStrictEqual([]);

      // The signature must recover to the account that signed it.
      const txId = bytesToHex(await sha256(hexToBytes(rawDataHex))).slice(2);
      const recovered = utils.crypto.ecRecover(txId, result.signature);
      expect(TronWeb.address.fromHex(recovered)).toBe(address);
    });

    it('rejects a transaction signed by somebody else', async () => {
      await expect(
        harness.keyringHandler.handle(
          TEST_ORIGIN,
          keyringRequest(KeyringSnapRpcMethod.SubmitRequest, {
            id: '423e4567-e89b-42d3-a456-426614174007',
            origin: TEST_ORIGIN,
            account: ACCOUNT_ID,
            scope: Network.Mainnet,
            request: {
              method: TronMultichainMethod.SignTransaction,
              params: {
                address,
                transaction: {
                  rawDataHex: transferFixture.raw_data_hex,
                  type: getFixtureTransfer().type,
                },
              },
            },
          }),
        ),
      ).rejects.toThrow(/does not match derived signer address/iu);
    });

    it('rejects a method the account does not allow', async () => {
      const limitedAccount = await createAccount({ address });
      await harness.state.setKey(`keyringAccounts.${ACCOUNT_ID}`, {
        ...limitedAccount,
        methods: [TronMultichainMethod.SignMessage],
      });

      await expect(
        harness.keyringHandler.handle(
          TEST_ORIGIN,
          keyringRequest(KeyringSnapRpcMethod.SubmitRequest, {
            id: '423e4567-e89b-42d3-a456-426614174005',
            origin: TEST_ORIGIN,
            account: ACCOUNT_ID,
            scope: Network.Mainnet,
            request: {
              method: TronMultichainMethod.SignTransaction,
              params: { address, transaction: { rawDataHex: '00', type: 'x' } },
            },
          }),
        ),
      ).rejects.toThrow(
        `Method "${TronMultichainMethod.SignTransaction}" is not allowed for this account`,
      );
    });
  });

  describe('setSelectedAccounts', () => {
    it('schedules a background synchronization for the selected accounts', async () => {
      await harness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringSnapRpcMethod.SetSelectedAccounts, {
          accounts: [ACCOUNT_ID],
        }),
      );

      expect(harness.snapRequest).toHaveBeenCalledWith({
        method: 'snap_scheduleBackgroundEvent',
        params: {
          duration: 'PT1S',
          request: {
            method: 'onSynchronizeSelectedAccounts',
            params: { accountIds: [ACCOUNT_ID] },
          },
        },
      });
    });

    it('rejects accounts the keyring does not hold', async () => {
      await expect(
        harness.keyringHandler.handle(
          TEST_ORIGIN,
          keyringRequest(KeyringSnapRpcMethod.SetSelectedAccounts, {
            accounts: [UNKNOWN_ACCOUNT_ID],
          }),
        ),
      ).rejects.toThrow('Account IDs were not part of existing accounts.');
    });
  });

  describe('getAccountTransactions', () => {
    it('paginates the account transactions held in state', async () => {
      const transactions = ['tx-a', 'tx-b', 'tx-c'].map((txId) =>
        TransactionMapper.createPendingTransaction({
          txId,
          account,
          scope: Network.Mainnet,
        }),
      );
      await harness.state.setKey(`transactions.${ACCOUNT_ID}`, transactions);

      const firstPage = (await harness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringSnapRpcMethod.GetAccountTransactions, {
          id: ACCOUNT_ID,
          pagination: { limit: 2 },
        }),
      )) as { data: Transaction[]; next: string | null };

      expect(firstPage.data.map((transaction) => transaction.id)).toStrictEqual(
        ['tx-a', 'tx-b'],
      );
      expect(firstPage.next).toBe('tx-c');

      const secondPage = (await harness.keyringHandler.handle(
        TEST_ORIGIN,
        keyringRequest(KeyringSnapRpcMethod.GetAccountTransactions, {
          id: ACCOUNT_ID,
          pagination: { limit: 2, next: 'tx-c' },
        }),
      )) as { data: Transaction[]; next: string | null };

      expect(
        secondPage.data.map((transaction) => transaction.id),
      ).toStrictEqual(['tx-c']);
      expect(secondPage.next).toBeNull();
    });
  });
});
