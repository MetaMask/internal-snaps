import type { Asset } from '@metamask/assets-controller';
import { TransactionStatus } from '@metamask/keyring-api';
import {
  InvalidParamsError,
  UserRejectedRequestError,
} from '@metamask/snaps-sdk';
import type { Json } from '@metamask/snaps-sdk';
import { BigNumber } from 'bignumber.js';
import nock from 'nock';
import { TronWeb } from 'tronweb';

import {
  createIntegrationHarness,
  getTestAddress,
  keyringRequest,
} from '../../../tests/integration/harness';
import type { IntegrationHarness } from '../../../tests/integration/harness';
import { FEE_LIMIT, KnownCaip19Id, Network } from '../../constants';
import type { TronKeyringAccount } from '../../entities/tronKeyringAccount';
import nativeTransferFixture from '../../services/transactions/mocks/trongrid/account-transactions/native-transfer.json';
import { TronMultichainMethod } from '../keyring/keyring-types';
import { ClientRequestMethod, SendErrorCodes } from './types';

const ACCOUNT_ID = '123e4567-e89b-42d3-a456-426614174000';
const UNKNOWN_ACCOUNT_ID = '123e4567-e89b-42d3-a456-426614174999';
const NATIVE_TRX_ID = KnownCaip19Id.TrxMainnet;
const USDT_ID = `${Network.Mainnet}/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`;
const RECIPIENT_ADDRESS = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
const RECIPIENT_ADDRESS_HEX = TronWeb.address.toHex(RECIPIENT_ADDRESS);

/**
 * The fixture transfer, base64-encoded as the clients send it.
 */
const transferBase64 = Buffer.from(
  nativeTransferFixture.raw_data_hex,
  'hex',
).toString('base64');

const BLOCK_NUMBER = 75_519_231;
const BLOCK_ID = `${'0'.repeat(16)}abcdef0123456789${'f'.repeat(32)}`;

const CHAIN_PARAMETERS = [
  { key: 'getEnergyFee', value: 210 },
  { key: 'getTransactionFee', value: 1_000 },
  { key: 'getCreateNewAccountFeeInSystemContract', value: 1_000_000 },
  { key: 'getCreateAccountFee', value: 100_000 },
  { key: 'getMaxCpuFee', value: 0 },
];

/**
 * Builds an account for the derived test key material.
 *
 * @param address - The derived TRON address of the account.
 * @returns The keyring account to seed.
 */
function createAccount(address: string): TronKeyringAccount {
  return {
    id: ACCOUNT_ID,
    address,
    options: {},
    methods: [
      TronMultichainMethod.SignMessage,
      TronMultichainMethod.SignTransaction,
    ],
    type: 'tron:eoa',
    scopes: [Network.Mainnet],
    entropySource: 'primary',
    derivationPath: "m/44'/195'/0'/0/0",
    index: 0,
  };
}

/**
 * Builds a controller asset.
 *
 * @param options - Asset fields.
 * @param options.id - CAIP-19 asset id.
 * @param options.amount - Balance in display units.
 * @param options.decimals - Token decimals.
 * @param options.symbol - Token symbol.
 * @returns The controller asset.
 */
function createAsset({
  id,
  amount,
  decimals,
  symbol,
}: {
  id: string;
  amount: string;
  decimals: number;
  symbol: string;
}): Asset {
  return {
    id: id as Asset['id'],
    chainId: Network.Mainnet,
    balance: { amount },
    metadata: {
      type: id === NATIVE_TRX_ID ? 'native' : 'trc20',
      symbol,
      name: symbol,
      decimals,
    },
    price: {
      assetPriceType: 'fungible',
      price: 0,
      lastUpdated: 0,
      usdPrice: 0,
    },
    fiatValue: 0,
  };
}

/**
 * Returns a block payload TronWeb can build a transaction from.
 *
 * @returns The mocked chain head.
 */
function buildBlock(): Record<string, unknown> {
  return {
    blockID: BLOCK_ID,
    block_header: {
      raw_data: {
        number: BLOCK_NUMBER,
        timestamp: Date.now(),
        txTrieRoot: '0'.repeat(64),
        parentHash: '1'.repeat(64),
        witness_address: '41'.concat('2'.repeat(40)),
        version: 31,
      },
      witness_signature: '',
    },
  };
}

/**
 * A signed transaction as TronWeb posts it to the broadcast endpoint.
 */
type CapturedTransaction = {
  txID: string;
  raw_data_hex: string;
  signature: string[];
  raw_data: {
    contract: {
      type: string;
      parameter: {
        value: {
          owner_address: string;
          to_address?: string;
          amount?: number;
        };
        type_url: string;
      };
    }[];
    fee_limit?: number;
  };
};

/**
 * Intercepts the TronWeb transport calls a send flow makes.
 *
 * @param options - Interception options.
 * @param options.scope - Nock scope of the host TronWeb is pointed at.
 * @param options.builds - Number of transactions the flow builds.
 * @param options.broadcasts - Number of transactions the flow broadcasts.
 * @returns The signed transactions posted to the broadcast endpoint.
 */
function mockTronWebTransport({
  scope,
  builds,
  broadcasts = builds,
}: {
  scope: nock.Scope;
  builds: number;
  broadcasts?: number;
}): CapturedTransaction[] {
  const block = buildBlock();

  if (builds > 0) {
    scope.post('/wallet/getblock').times(builds).reply(200, block);
  }

  if (broadcasts > 0) {
    scope.get('/wallet/getnowblock').times(broadcasts).reply(200, block);
  }

  const broadcast: CapturedTransaction[] = [];

  if (broadcasts > 0) {
    scope
      .post('/wallet/broadcasttransaction')
      .times(broadcasts)
      .reply((_uri, requestBody) => {
        const transaction = requestBody as CapturedTransaction;
        broadcast.push(transaction);

        return [200, { result: true, txid: transaction.txID }];
      });
  }

  return broadcast;
}

/**
 * Intercepts the on-chain reads the fee calculator and the send path make.
 *
 * @param harness - The integration harness.
 * @param options - Values to answer with.
 * @param options.resources - Bandwidth and energy resources of the sender.
 * @param options.triggerConstantContract - Constant contract result, when the
 * flow calls a token contract.
 */
function mockChainReads(
  harness: IntegrationHarness,
  {
    resources = {
      freeNetUsed: 0,
      freeNetLimit: 5_000,
      EnergyUsed: 0,
      EnergyLimit: 0,
      NetUsed: 0,
      NetLimit: 0,
    },
    triggerConstantContract,
  }: {
    resources?: Record<string, number>;
    triggerConstantContract?: Record<string, unknown>;
  } = {},
): void {
  harness
    .tronHttpScope()
    .persist()
    .post('/wallet/getaccountresource')
    .reply(200, resources);

  if (triggerConstantContract) {
    harness
      .tronHttpScope()
      .post('/wallet/triggerconstantcontract')
      .reply(200, triggerConstantContract);
  }

  harness
    .tronHttpScope()
    .persist()
    .get('/wallet/getchainparameters')
    .reply(200, { chainParameter: CHAIN_PARAMETERS });

  harness
    .tronHttpScope()
    .post('/wallet/getnextmaintenancetime')
    // eslint-disable-next-line id-denylist
    .reply(200, { num: Date.now() + 3_600_000 });
  harness
    .tronHttpScope()
    .persist()
    .post('/wallet/getReward')
    .reply(200, { reward: 0 });
}

/**
 * Intercepts the activation lookups the fee calculator makes.
 *
 * The calculator checks whether the transaction's destination is activated;
 * both the sender and the destination are answered as activated accounts.
 *
 * @param harness - The integration harness.
 */
function mockAccountActivation(harness: IntegrationHarness): void {
  harness
    .tronGridScope()
    .persist()
    .get(/\/v1\/accounts\/[A-Za-z0-9]+$/u)
    .reply(200, {
      data: [
        { address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8', balance: 1_000_000 },
      ],
      success: true,
      meta: { at: 1, page_size: 1 },
    });
}

/**
 * Returns the only contract of a captured transaction.
 *
 * @param transaction - The transaction to read, if it was broadcast.
 * @returns The contract the transaction carries.
 */
function getSingleContract(transaction?: CapturedTransaction): {
  type: string;
  parameter: {
    value: {
      owner_address: string;
      to_address?: string;
      amount?: number;
    };
  };
} {
  const contract = transaction?.raw_data.contract[0];

  if (!contract) {
    throw new Error(
      'Expected the flow to broadcast a single-contract transaction',
    );
  }

  return contract;
}

describe('ClientRequestHandler send integration', () => {
  let harness: IntegrationHarness;
  let account: TronKeyringAccount;
  let address: string;

  /**
   * Calls a client request through the handler's entry point.
   *
   * @param method - The client request method.
   * @param params - The request params.
   * @returns The handler result.
   */
  async function call(method: string, params: Json): Promise<unknown> {
    return harness.clientRequestHandler.handle(keyringRequest(method, params));
  }

  /**
   * Seeds the fake AssetsController with the given assets.
   *
   * @param assets - Assets to expose.
   */
  function seedAssets(...assets: Asset[]): void {
    assets.forEach((asset) => {
      harness.controller.assets[asset.id] = asset;
    });
  }

  beforeEach(async () => {
    harness = createIntegrationHarness();
    address = await getTestAddress();
    account = createAccount(address);
    await harness.seedAccounts(account);
  });

  describe('onAddressInput', () => {
    it('accepts a valid TRON address', async () => {
      const result = await call(ClientRequestMethod.OnAddressInput, {
        value: RECIPIENT_ADDRESS,
      });

      expect(result).toStrictEqual({ valid: true, errors: [] });
    });

    it('reports an invalid destination as an invalid input', async () => {
      const result = await call(ClientRequestMethod.OnAddressInput, {
        value: 'not-a-tron-address',
      });

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.Invalid }],
      });
    });
  });

  describe('onAmountInput', () => {
    it('accepts a TRX amount the account can cover', async () => {
      seedAssets(
        createAsset({
          id: NATIVE_TRX_ID,
          amount: '100',
          decimals: 6,
          symbol: 'TRX',
        }),
      );
      mockChainReads(harness);
      mockAccountActivation(harness);
      mockTronWebTransport({
        scope: harness.tronGridScope(),
        builds: 2,
        broadcasts: 0,
      });

      const result = await call(ClientRequestMethod.OnAmountInput, {
        accountId: ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '10',
        toAddress: RECIPIENT_ADDRESS,
      });

      expect(result).toStrictEqual({ valid: true, errors: [] });
    });

    it('rejects an amount above the asset balance', async () => {
      seedAssets(
        createAsset({
          id: NATIVE_TRX_ID,
          amount: '5',
          decimals: 6,
          symbol: 'TRX',
        }),
      );

      const result = await call(ClientRequestMethod.OnAmountInput, {
        accountId: ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '10',
        toAddress: RECIPIENT_ADDRESS,
      });

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      });
    });

    it('reports a missing account as a required field', async () => {
      const result = await call(ClientRequestMethod.OnAmountInput, {
        accountId: UNKNOWN_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '10',
        toAddress: RECIPIENT_ADDRESS,
      });

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.Required }],
      });
    });
  });

  describe('confirmSend', () => {
    it('sends the transfer after the user confirms it', async () => {
      seedAssets(
        createAsset({
          id: NATIVE_TRX_ID,
          amount: '100',
          decimals: 6,
          symbol: 'TRX',
        }),
      );
      mockChainReads(harness);
      mockAccountActivation(harness);
      const broadcast = mockTronWebTransport({
        scope: harness.tronGridScope(),
        builds: 3,
      });

      const result = await call(ClientRequestMethod.ConfirmSend, {
        fromAccountId: ACCOUNT_ID,
        toAddress: RECIPIENT_ADDRESS,
        amount: '10',
        assetId: NATIVE_TRX_ID,
      });

      expect(broadcast).toHaveLength(1);
      const [transaction] = broadcast;

      expect(result).toStrictEqual({
        transactionId: transaction?.txID,
        status: TransactionStatus.Submitted,
      });

      const contract = getSingleContract(transaction);

      expect(contract.type).toBe('TransferContract');
      expect(contract.parameter.value.owner_address.toLowerCase()).toBe(
        TronWeb.address.toHex(address).toLowerCase(),
      );
      expect(contract.parameter.value.to_address?.toLowerCase()).toBe(
        RECIPIENT_ADDRESS_HEX.toLowerCase(),
      );
      expect(contract.parameter.value.amount).toBe(10_000_000);
      expect(transaction?.raw_data.fee_limit).toBe(FEE_LIMIT);
      expect(transaction?.signature).toHaveLength(1);

      const state = await harness.state.get();
      expect(state.transactions[ACCOUNT_ID]).toHaveLength(1);
      expect(state.transactions[ACCOUNT_ID]?.[0]).toMatchObject({
        id: transaction?.txID,
        status: TransactionStatus.Unconfirmed,
      });
    });

    it('rejects the send when the user declines the confirmation', async () => {
      seedAssets(
        createAsset({
          id: NATIVE_TRX_ID,
          amount: '100',
          decimals: 6,
          symbol: 'TRX',
        }),
      );
      mockChainReads(harness);
      mockAccountActivation(harness);
      const broadcast = mockTronWebTransport({
        scope: harness.tronGridScope(),
        builds: 3,
        broadcasts: 1,
      });
      harness.setDialogResult(false);

      await expect(
        call(ClientRequestMethod.ConfirmSend, {
          fromAccountId: ACCOUNT_ID,
          toAddress: RECIPIENT_ADDRESS,
          amount: '10',
          assetId: NATIVE_TRX_ID,
        }),
      ).rejects.toThrow(UserRejectedRequestError);

      expect(broadcast).toHaveLength(0);
    });

    it('reports InsufficientBalance when the asset cannot be resolved', async () => {
      mockChainReads(harness);

      const result = await call(ClientRequestMethod.ConfirmSend, {
        fromAccountId: ACCOUNT_ID,
        toAddress: RECIPIENT_ADDRESS,
        amount: '10',
        assetId: NATIVE_TRX_ID,
      });

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      });
    });

    it('throws InvalidParamsError when the destination is missing', async () => {
      await expect(
        call(ClientRequestMethod.ConfirmSend, {
          fromAccountId: ACCOUNT_ID,
          amount: '10',
          assetId: NATIVE_TRX_ID,
        }),
      ).rejects.toThrow(InvalidParamsError);
    });
  });

  describe('computeFee', () => {
    it('quotes the TRX fee of a serialized transfer', async () => {
      mockChainReads(harness);
      mockAccountActivation(harness);

      const fees = await call(ClientRequestMethod.ComputeFee, {
        accountId: ACCOUNT_ID,
        scope: Network.Mainnet,
        transaction: transferBase64,
        options: { type: 'TransferContract', feeLimit: FEE_LIMIT },
      });

      expect(fees).toStrictEqual([
        {
          type: 'base',
          asset: {
            unit: 'TRX',
            type: NATIVE_TRX_ID,
            amount: expect.any(String),
            fungible: true,
          },
        },
      ]);
    });

    it('rejects an unknown account', async () => {
      await expect(
        call(ClientRequestMethod.ComputeFee, {
          accountId: UNKNOWN_ACCOUNT_ID,
          scope: Network.Mainnet,
          transaction: transferBase64,
          options: { type: 'TransferContract', feeLimit: FEE_LIMIT },
        }),
      ).rejects.toThrow(`Account with ID ${UNKNOWN_ACCOUNT_ID} not found`);
    });
  });

  describe('getMaxSendableAmount', () => {
    it('returns the whole TRC-20 balance as the maximum', async () => {
      seedAssets(
        createAsset({
          id: USDT_ID,
          amount: '25',
          decimals: 6,
          symbol: 'USDT',
        }),
        createAsset({
          id: NATIVE_TRX_ID,
          amount: '100',
          decimals: 6,
          symbol: 'TRX',
        }),
      );

      const result = await call(ClientRequestMethod.GetMaxSendableAmount, {
        accountId: ACCOUNT_ID,
        assetId: USDT_ID,
        toAddress: RECIPIENT_ADDRESS,
      });

      expect(result).toStrictEqual({ amount: '25' });
    });

    it('returns the whole TRX balance when the sender has free bandwidth', async () => {
      seedAssets(
        createAsset({
          id: NATIVE_TRX_ID,
          amount: '100',
          decimals: 6,
          symbol: 'TRX',
        }),
      );
      mockChainReads(harness);
      mockAccountActivation(harness);
      mockTronWebTransport({
        scope: harness.tronGridScope(),
        builds: 8,
        broadcasts: 0,
      });

      const result = await call(ClientRequestMethod.GetMaxSendableAmount, {
        accountId: ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        toAddress: RECIPIENT_ADDRESS,
      });

      // Free bandwidth covers the transfer, so no fee is reserved.
      expect(result).toStrictEqual({ amount: '100' });
    });

    it('reserves the bandwidth fee when the sender has no resources', async () => {
      seedAssets(
        createAsset({
          id: NATIVE_TRX_ID,
          amount: '100',
          decimals: 6,
          symbol: 'TRX',
        }),
      );
      mockChainReads(harness, {
        resources: {
          freeNetUsed: 0,
          freeNetLimit: 0,
          EnergyUsed: 0,
          EnergyLimit: 0,
          NetUsed: 0,
          NetLimit: 0,
        },
      });
      mockAccountActivation(harness);
      mockTronWebTransport({
        scope: harness.tronGridScope(),
        builds: 8,
        broadcasts: 0,
      });

      const result = (await call(ClientRequestMethod.GetMaxSendableAmount, {
        accountId: ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        toAddress: RECIPIENT_ADDRESS,
      })) as { amount: string };

      const maxAmount = new BigNumber(result.amount);

      // The maximum leaves room for the bandwidth the transfer consumes, so it
      // is below the balance but still worth sending.
      expect(maxAmount.isGreaterThan(0)).toBe(true);
      expect(maxAmount.isLessThan(100)).toBe(true);
    });

    it('returns zero when the asset is not held', async () => {
      const result = await call(ClientRequestMethod.GetMaxSendableAmount, {
        accountId: ACCOUNT_ID,
        assetId: USDT_ID,
        toAddress: RECIPIENT_ADDRESS,
      });

      expect(result).toStrictEqual({ amount: '0' });
    });

    it('rejects an unknown account', async () => {
      await expect(
        call(ClientRequestMethod.GetMaxSendableAmount, {
          accountId: UNKNOWN_ACCOUNT_ID,
          assetId: NATIVE_TRX_ID,
          toAddress: RECIPIENT_ADDRESS,
        }),
      ).rejects.toThrow(`Account with ID ${UNKNOWN_ACCOUNT_ID} not found`);
    });
  });
});
