import type { Asset } from '@metamask/assets-controller';
import { FeeType } from '@metamask/keyring-api';
import {
  InvalidParamsError,
  UserRejectedRequestError,
} from '@metamask/snaps-sdk';
import type { Json } from '@metamask/snaps-sdk';
import { computeAddress } from 'ethers';
import nock from 'nock';
import { TronWeb } from 'tronweb';

import {
  createIntegrationHarness,
  deriveEntropyNode,
  keyringRequest,
} from '../../../tests/integration/harness';
import type { IntegrationHarness } from '../../../tests/integration/harness';
import { KnownCaip19Id, Network } from '../../constants';
import type { TronKeyringAccount } from '../../entities/tronKeyringAccount';
import { TronMultichainMethod } from '../keyring/keyring-types';
import { ClientRequestMethod, SendErrorCodes } from './types';

const TEST_ACCOUNT_ID = '123e4567-e89b-42d3-a456-426614174000';

const TEST_DERIVATION_PATH = "m/44'/195'/0'/0/0";

const NATIVE_TRX_ID = KnownCaip19Id.TrxMainnet;

/**
 * Derives the address the Snap signs with for {@link TEST_DERIVATION_PATH}.
 *
 * `getTestAddress()` derives `m/44/195'/0'/0/0` from the harness mnemonic, but
 * the harness's `snap_getBip32Entropy` double answers the path the account
 * stores, `m/44'/195'/0'/0/0`. Seeding an account with any address other than
 * that one makes `tronweb` refuse to sign (`Private key does not match address
 * in transaction`), so the seed address is derived here from the same segments
 * the dispatcher receives.
 *
 * @returns The base58 address of {@link TEST_DERIVATION_PATH}.
 */
async function deriveAccountAddress(): Promise<string> {
  const node = await deriveEntropyNode(TEST_DERIVATION_PATH.split('/'));

  if (!node.publicKey) {
    throw new Error('Unable to derive the account public key');
  }

  const address = TronWeb.address.fromHex(computeAddress(node.publicKey));

  if (!address) {
    throw new Error('Unable to derive the account address');
  }

  return address;
}

/**
 * Block number the mocked chain head reports. The reference block of a
 * transaction is derived from it, so both must come from the same block.
 */
const BLOCK_NUMBER = 64_950_000;

/**
 * Block ID the mocked chain head reports. Kept lowercase because TronWeb's
 * TAPOS check compares the lowercased `blockID.slice(16, 32)`.
 */
const BLOCK_ID = 'ab'.repeat(32);

/**
 * Chain parameters the fee calculator prices overages with.
 */
const CHAIN_PARAMETERS = [
  { key: 'getTransactionFee', value: 1_000 },
  { key: 'getEnergyFee', value: 100 },
  { key: 'getCreateAccountFee', value: 100_000 },
  { key: 'getCreateNewAccountFeeInSystemContract', value: 1_000_000 },
];

/**
 * A signed transaction as TronGrid receives it on `wallet/broadcasttransaction`.
 */
type CapturedTransaction = {
  txID: string;
  signature?: string[];
  raw_data: {
    contract: {
      type: string;
      parameter: { value: Record<string, unknown> };
    }[];
  };
};

/**
 * Builds the block the mocked chain head reports.
 *
 * @param timestamp - Block timestamp in milliseconds.
 * @returns The block, in the shape `/wallet/getblock` and `/wallet/getnowblock`
 * return.
 */
function buildBlock(timestamp: number): Record<string, unknown> {
  return {
    blockID: BLOCK_ID,
    block_header: {
      raw_data: {
        number: BLOCK_NUMBER,
        timestamp,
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
 * Intercepts the TronWeb transport calls a staking flow makes.
 *
 * Building a transaction reads the reference block (`wallet/getblock`), the
 * pre-sign refresh reads the chain head (`wallet/getnowblock`) and broadcasting
 * posts to `wallet/broadcasttransaction`. The block is answered from the same
 * fixture for both reads so the refresh keeps the transaction it was given.
 *
 * @param options - Interception options.
 * @param options.scope - Nock scope of the TronGrid host TronWeb is pointed at.
 * @param options.builds - Number of transactions the flow builds.
 * @param options.broadcasts - Number of transactions the flow broadcasts.
 * @param options.timestamp - Timestamp of the mocked chain head, in
 * milliseconds. Defaults to now, so the built expiration stays fresh.
 * @returns The signed transactions posted to `wallet/broadcasttransaction`.
 */
function mockTronWebTransport({
  scope,
  builds,
  broadcasts = builds,
  timestamp = Date.now(),
}: {
  scope: nock.Scope;
  builds: number;
  broadcasts?: number;
  timestamp?: number;
}): CapturedTransaction[] {
  const block = buildBlock(timestamp);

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
        /**
         * Nock parses JSON request bodies, so this is the signed transaction
         * TronWeb posted.
         */
        const transaction = requestBody as CapturedTransaction;
        broadcast.push(transaction);

        return [200, { result: true, txid: transaction.txID }];
      });
  }

  return broadcast;
}

/**
 * Returns the single transaction a flow broadcast.
 *
 * @param transactions - Transactions captured on `wallet/broadcasttransaction`.
 * @returns The broadcast transaction.
 */
function onlyBroadcast(
  transactions: CapturedTransaction[],
): CapturedTransaction {
  const [transaction] = transactions;

  if (!transaction) {
    throw new Error('Expected the flow to broadcast a transaction');
  }

  return transaction;
}

/**
 * Intercepts `wallet/getaccountresource` for the transaction owner.
 *
 * The flow may read it more than once (the fee calculator reads it per fee
 * question), so every read is answered.
 *
 * @param scope - Nock scope of the Tron HTTP API host.
 * @param resources - Account resources to answer with.
 */
function mockAccountResources(
  scope: nock.Scope,
  resources: Record<string, number>,
): void {
  scope.post('/wallet/getaccountresource').reply(200, resources);
}

/**
 * Intercepts the chain parameters and maintenance-time reads the fee
 * calculator makes when the sender cannot cover the overage with resources.
 *
 * @param scope - Nock scope of the Tron HTTP API host.
 */
function mockChainParameters(scope: nock.Scope): void {
  scope
    .get('/wallet/getchainparameters')
    .reply(200, { chainParameter: CHAIN_PARAMETERS });
  scope
    .post('/wallet/getnextmaintenancetime')
    // eslint-disable-next-line id-denylist
    .reply(200, { num: Date.now() + 3_600_000 });
}

/**
 * Builds the native TRX controller asset the fake `AssetsController` serves.
 *
 * @param options - Asset fields to build.
 * @param options.amount - Human-readable TRX balance.
 * @param options.staking - Raw (sun) staking metadata carried on the balance.
 * @returns The controller asset.
 */
function createNativeTrxAsset({
  amount,
  staking,
}: {
  amount: string;
  staking?: {
    energy: string;
    bandwidth: string;
    rewards: string;
    inLockPeriod: string;
    readyForWithdrawal: string;
  };
}): Asset {
  return {
    id: NATIVE_TRX_ID,
    chainId: Network.Mainnet,
    balance: {
      amount,
      ...(staking ? { metadata: { staking } } : {}),
    },
    metadata: {
      type: 'native',
      symbol: 'TRX',
      name: 'Tron',
      decimals: 6,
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
 * Staking metadata with 5 TRX staked for energy and 3 TRX for bandwidth.
 */
const STAKING_METADATA = {
  energy: '5000000',
  bandwidth: '3000000',
  rewards: '0',
  inLockPeriod: '0',
  readyForWithdrawal: '0',
};

describe('ClientRequestHandler staking integration', () => {
  let harness: IntegrationHarness;

  let address: string;

  let ownerHex: string;

  beforeEach(async () => {
    harness = createIntegrationHarness();
    address = await deriveAccountAddress();
    ownerHex = TronWeb.address.toHex(address);

    const account: TronKeyringAccount = {
      id: TEST_ACCOUNT_ID,
      address,
      options: {},
      methods: [
        TronMultichainMethod.SignMessage,
        TronMultichainMethod.SignTransaction,
      ],
      type: 'tron:eoa',
      scopes: [Network.Mainnet],
      entropySource: 'primary',
      derivationPath: TEST_DERIVATION_PATH,
      index: 0,
    };

    await harness.seedAccounts(account);
  });

  /**
   * Calls the handler through its public entry point.
   *
   * @param method - The client request method.
   * @param params - The request params.
   * @returns The handler response.
   */
  async function call(method: string, params: Json): Promise<Json> {
    return harness.clientRequestHandler.handle(keyringRequest(method, params));
  }

  /**
   * Seeds the native TRX asset the staking flows read.
   *
   * @param options - Asset fields to seed.
   * @param options.amount - Human-readable TRX balance. Defaults to 100.
   * @param options.staking - Raw (sun) staking metadata, omitted when absent.
   */
  function seedNativeAsset({
    amount = '100',
    staking,
  }: {
    amount?: string;
    staking?: {
      energy: string;
      bandwidth: string;
      rewards: string;
      inLockPeriod: string;
      readyForWithdrawal: string;
    };
  } = {}): void {
    harness.controller.assets[NATIVE_TRX_ID] = createNativeTrxAsset({
      amount,
      staking,
    });
  }

  describe('computeStakeFee', () => {
    it('prices a stake covered by the sender Bandwidth at zero TRX', async () => {
      seedNativeAsset();
      mockAccountResources(harness.tronHttpScope(), {
        freeNetLimit: 5_000,
        freeNetUsed: 0,
        NetLimit: 0,
        NetUsed: 0,
      });
      mockTronWebTransport({ scope: harness.tronGridScope(), builds: 1 });

      const result = await call(ClientRequestMethod.ComputeStakeFee, {
        fromAccountId: TEST_ACCOUNT_ID,
        value: '10',
        options: { purpose: 'ENERGY' },
      });

      expect(result).toStrictEqual([
        {
          type: FeeType.Base,
          asset: {
            unit: 'TRX',
            type: NATIVE_TRX_ID,
            amount: '0',
            fungible: true,
          },
        },
      ]);
    });

    it('prices the Bandwidth shortfall of the freeze transaction in TRX', async () => {
      seedNativeAsset();
      mockAccountResources(harness.tronHttpScope(), {
        freeNetLimit: 0,
        freeNetUsed: 0,
        NetLimit: 0,
        NetUsed: 0,
      });
      mockChainParameters(harness.tronHttpScope());
      mockTronWebTransport({ scope: harness.tronGridScope(), builds: 1 });

      const result = await call(ClientRequestMethod.ComputeStakeFee, {
        fromAccountId: TEST_ACCOUNT_ID,
        value: '10',
        options: { purpose: 'ENERGY' },
      });

      expect(result).toStrictEqual([
        {
          type: FeeType.Base,
          asset: {
            unit: 'TRX',
            type: NATIVE_TRX_ID,
            /**
             * 254 bytes at the 1,000 sun/byte `getTransactionFee`: the
             * serialized freeze transaction plus the fee calculator's
             * 134-byte unsigned-transaction overhead.
             */
            amount: '0.254',
            fungible: true,
          },
        },
      ]);
      expect(harness.snapRequest).not.toHaveBeenCalledWith(
        expect.objectContaining({ method: 'snap_getBip32Entropy' }),
      );
    });

    it('returns InsufficientBalance without building a transaction when the stake exceeds the TRX balance', async () => {
      seedNativeAsset({ amount: '5' });

      const result = await call(ClientRequestMethod.ComputeStakeFee, {
        fromAccountId: TEST_ACCOUNT_ID,
        value: '10',
        options: { purpose: 'BANDWIDTH' },
      });

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      });
      // No interceptor is registered, so any request would be blocked.
      expect(harness.snapRequest).not.toHaveBeenCalledWith(
        expect.objectContaining({ method: 'snap_getBip32Entropy' }),
      );
    });

    it('throws InvalidParamsError for an unknown staking resource', async () => {
      seedNativeAsset();

      await expect(
        call(ClientRequestMethod.ComputeStakeFee, {
          fromAccountId: TEST_ACCOUNT_ID,
          value: '10',
          options: { purpose: 'CPU' },
        }),
      ).rejects.toThrow(InvalidParamsError);
    });

    it('throws InvalidParamsError for a non-positive stake amount', async () => {
      seedNativeAsset();

      await expect(
        call(ClientRequestMethod.ComputeStakeFee, {
          fromAccountId: TEST_ACCOUNT_ID,
          value: '-1',
          options: { purpose: 'ENERGY' },
        }),
      ).rejects.toThrow(InvalidParamsError);
    });
  });

  describe('onStakeAmountInput', () => {
    it('accepts a stake within the TRX balance', async () => {
      seedNativeAsset({ amount: '10' });

      const result = await call(ClientRequestMethod.OnStakeAmountInput, {
        accountId: TEST_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '10',
      });

      expect(result).toStrictEqual({ valid: true, errors: [] });
    });

    it('rejects a stake above the TRX balance', async () => {
      seedNativeAsset({ amount: '10' });

      const result = await call(ClientRequestMethod.OnStakeAmountInput, {
        accountId: TEST_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '10.000001',
      });

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      });
    });

    it('treats an account without the native asset as having no TRX', async () => {
      const result = await call(ClientRequestMethod.OnStakeAmountInput, {
        accountId: TEST_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '1',
      });

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      });
    });

    it('throws InvalidParamsError for a non-positive amount', async () => {
      seedNativeAsset();

      await expect(
        call(ClientRequestMethod.OnStakeAmountInput, {
          accountId: TEST_ACCOUNT_ID,
          assetId: NATIVE_TRX_ID,
          value: '-1',
        }),
      ).rejects.toThrow(InvalidParamsError);
    });
  });

  describe('confirmStake', () => {
    it('freezes the requested TRX for energy and votes for the SR node', async () => {
      seedNativeAsset({ amount: '100' });

      const broadcast = mockTronWebTransport({
        scope: harness.tronGridScope(),
        builds: 2,
      });

      const result = await call(ClientRequestMethod.ConfirmStake, {
        fromAccountId: TEST_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '10',
        options: { purpose: 'ENERGY' },
      });

      expect(result).toStrictEqual({ valid: true, errors: [] });
      expect(broadcast).toHaveLength(2);

      // Staking freezes the TRX and casts the matching number of votes.
      const [freeze, vote] = broadcast;

      expect(freeze?.raw_data.contract[0]).toMatchObject({
        type: 'FreezeBalanceV2Contract',
        parameter: {
          value: {
            owner_address: ownerHex,
            frozen_balance: 10_000_000,
            resource: 'ENERGY',
          },
        },
      });
      expect(freeze?.signature).toHaveLength(1);
      expect(vote?.raw_data.contract[0]).toMatchObject({
        type: 'VoteWitnessContract',
        parameter: {
          value: {
            owner_address: ownerHex,
            votes: [{ vote_count: 10 }],
          },
        },
      });
    });

    it('freezes the requested TRX for bandwidth through the bandwidth purpose', async () => {
      seedNativeAsset({ amount: '100' });

      const broadcast = mockTronWebTransport({
        scope: harness.tronGridScope(),
        builds: 2,
      });

      const result = await call(ClientRequestMethod.ConfirmStake, {
        fromAccountId: TEST_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '4',
        options: { purpose: 'BANDWIDTH' },
      });

      expect(result).toStrictEqual({ valid: true, errors: [] });

      const [freeze] = broadcast;

      expect(freeze?.raw_data.contract[0]).toMatchObject({
        type: 'FreezeBalanceV2Contract',
        parameter: {
          value: { owner_address: ownerHex, frozen_balance: 4_000_000 },
        },
      });
      // BANDWIDTH is the contract default, so no resource field is written.
      expect(freeze?.raw_data.contract[0]?.parameter.value).not.toHaveProperty(
        'resource',
      );
    });

    it('returns InsufficientBalance without building a transaction when the balance is too low', async () => {
      seedNativeAsset({ amount: '5' });

      const broadcast = mockTronWebTransport({
        scope: harness.tronGridScope(),
        builds: 0,
        broadcasts: 0,
      });

      const result = await call(ClientRequestMethod.ConfirmStake, {
        fromAccountId: TEST_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '10',
        options: { purpose: 'ENERGY' },
      });

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      });
      expect(broadcast).toHaveLength(0);
      expect(harness.snapRequest).not.toHaveBeenCalledWith(
        expect.objectContaining({ method: 'snap_getBip32Entropy' }),
      );
    });

    it('throws InvalidParamsError for an unknown staking resource', async () => {
      seedNativeAsset();

      await expect(
        call(ClientRequestMethod.ConfirmStake, {
          fromAccountId: TEST_ACCOUNT_ID,
          assetId: NATIVE_TRX_ID,
          value: '10',
          options: { purpose: 'CPU' },
        }),
      ).rejects.toThrow(InvalidParamsError);
    });
  });

  describe('onUnstakeAmountInput', () => {
    it('accepts an energy unstake within the staked balance', async () => {
      seedNativeAsset({ staking: STAKING_METADATA });

      const result = await call(ClientRequestMethod.OnUnstakeAmountInput, {
        accountId: TEST_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '5',
        options: { purpose: 'ENERGY' },
      });

      expect(result).toStrictEqual({ valid: true, errors: [] });
    });

    it('accepts a bandwidth unstake within the staked balance', async () => {
      seedNativeAsset({ staking: STAKING_METADATA });

      const result = await call(ClientRequestMethod.OnUnstakeAmountInput, {
        accountId: TEST_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '3',
        options: { purpose: 'BANDWIDTH' },
      });

      expect(result).toStrictEqual({ valid: true, errors: [] });
    });

    it('rejects an energy unstake above the TRX staked for energy', async () => {
      seedNativeAsset({ staking: STAKING_METADATA });

      const result = await call(ClientRequestMethod.OnUnstakeAmountInput, {
        accountId: TEST_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '5.000001',
        options: { purpose: 'ENERGY' },
      });

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      });
    });

    it('treats an account without the native asset as having nothing staked', async () => {
      const result = await call(ClientRequestMethod.OnUnstakeAmountInput, {
        accountId: TEST_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '1',
        options: { purpose: 'BANDWIDTH' },
      });

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      });
    });

    it('throws InvalidParamsError for a non-positive amount', async () => {
      seedNativeAsset({ staking: STAKING_METADATA });

      await expect(
        call(ClientRequestMethod.OnUnstakeAmountInput, {
          accountId: TEST_ACCOUNT_ID,
          assetId: NATIVE_TRX_ID,
          value: '-1',
          options: { purpose: 'ENERGY' },
        }),
      ).rejects.toThrow(InvalidParamsError);
    });
  });

  describe('confirmUnstake', () => {
    it('unfreezes the TRX staked for energy', async () => {
      seedNativeAsset({ staking: STAKING_METADATA });

      const broadcast = mockTronWebTransport({
        scope: harness.tronGridScope(),
        builds: 1,
      });

      const result = await call(ClientRequestMethod.ConfirmUnstake, {
        accountId: TEST_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '2',
        options: { purpose: 'ENERGY' },
      });

      expect(result).toStrictEqual({ valid: true, errors: [] });
      expect(broadcast).toHaveLength(1);

      const transaction = onlyBroadcast(broadcast);

      expect(transaction.raw_data.contract[0]).toMatchObject({
        type: 'UnfreezeBalanceV2Contract',
        parameter: {
          value: {
            owner_address: ownerHex,
            unfreeze_balance: 2_000_000,
            resource: 'ENERGY',
          },
        },
      });
      expect(transaction.signature).toHaveLength(1);

      expect(harness.snapRequest).toHaveBeenCalledWith({
        method: 'snap_scheduleBackgroundEvent',
        params: {
          duration: 'PT5S',
          request: {
            method: 'onSynchronizeAccount',
            params: { accountId: TEST_ACCOUNT_ID },
          },
        },
      });
    });

    it('unstakes the TRX staked for bandwidth through the bandwidth asset', async () => {
      seedNativeAsset({ staking: STAKING_METADATA });

      const broadcast = mockTronWebTransport({
        scope: harness.tronGridScope(),
        builds: 1,
      });

      const result = await call(ClientRequestMethod.ConfirmUnstake, {
        accountId: TEST_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '3',
        options: { purpose: 'BANDWIDTH' },
      });

      expect(result).toStrictEqual({ valid: true, errors: [] });

      const transaction = onlyBroadcast(broadcast);

      // BANDWIDTH is the contract default, so no resource field is written.
      expect(transaction.raw_data.contract[0]).toMatchObject({
        type: 'UnfreezeBalanceV2Contract',
        parameter: {
          value: {
            owner_address: ownerHex,
            unfreeze_balance: 3_000_000,
          },
        },
      });
      expect(
        transaction.raw_data.contract[0]?.parameter.value,
      ).not.toHaveProperty('resource');
    });

    it('returns InsufficientBalance without broadcasting when nothing is staked for the resource', async () => {
      seedNativeAsset({ amount: '100' });

      const broadcast = mockTronWebTransport({
        scope: harness.tronGridScope(),
        builds: 1,
        broadcasts: 0,
      });

      const result = await call(ClientRequestMethod.ConfirmUnstake, {
        accountId: TEST_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
        value: '1',
        options: { purpose: 'ENERGY' },
      });

      expect(result).toStrictEqual({
        valid: false,
        errors: [{ code: SendErrorCodes.InsufficientBalance }],
      });
      expect(broadcast).toHaveLength(0);
    });

    it('throws InvalidParamsError for an unknown staking resource', async () => {
      seedNativeAsset({ staking: STAKING_METADATA });

      await expect(
        call(ClientRequestMethod.ConfirmUnstake, {
          accountId: TEST_ACCOUNT_ID,
          assetId: NATIVE_TRX_ID,
          value: '1',
          options: { purpose: 'CPU' },
        }),
      ).rejects.toThrow(InvalidParamsError);
    });
  });

  describe('claimUnstakedTrx', () => {
    it('withdraws the TRX whose lock period expired after the user confirms', async () => {
      seedNativeAsset({ staking: STAKING_METADATA });
      mockAccountResources(harness.tronHttpScope(), {
        freeNetLimit: 5_000,
        freeNetUsed: 0,
        NetLimit: 0,
        NetUsed: 0,
      });

      // One build for the confirmation quote, one for the broadcast.
      const broadcast = mockTronWebTransport({
        scope: harness.tronGridScope(),
        builds: 2,
        broadcasts: 1,
      });

      const result = await call(ClientRequestMethod.ClaimUnstakedTrx, {
        fromAccountId: TEST_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
      });

      expect(result).toStrictEqual({ valid: true, errors: [] });
      expect(broadcast).toHaveLength(1);

      const transaction = onlyBroadcast(broadcast);

      expect(transaction.raw_data.contract[0]).toMatchObject({
        type: 'WithdrawExpireUnfreezeContract',
        parameter: { value: { owner_address: ownerHex } },
      });
      expect(transaction.signature).toHaveLength(1);

      // The user was shown a confirmation before anything was signed.
      expect(harness.snapRequest).toHaveBeenCalledWith({
        method: 'snap_createInterface',
        params: expect.objectContaining({ context: expect.anything() }),
      });
      expect(harness.snapRequest).toHaveBeenCalledWith({
        method: 'snap_dialog',
        params: { id: 'test-interface-id' },
      });
    });

    it('rejects without broadcasting when the user rejects the confirmation', async () => {
      seedNativeAsset({ staking: STAKING_METADATA });
      mockAccountResources(harness.tronHttpScope(), {
        freeNetLimit: 5_000,
        freeNetUsed: 0,
        NetLimit: 0,
        NetUsed: 0,
      });
      harness.setDialogResult(false);

      const broadcast = mockTronWebTransport({
        scope: harness.tronGridScope(),
        builds: 1,
        broadcasts: 0,
      });

      await expect(
        call(ClientRequestMethod.ClaimUnstakedTrx, {
          fromAccountId: TEST_ACCOUNT_ID,
          assetId: NATIVE_TRX_ID,
        }),
      ).rejects.toThrow(UserRejectedRequestError);

      expect(broadcast).toHaveLength(0);
    });

    it('throws InvalidParamsError when the asset is not the native TRX asset', async () => {
      seedNativeAsset({ staking: STAKING_METADATA });

      await expect(
        call(ClientRequestMethod.ClaimUnstakedTrx, {
          fromAccountId: TEST_ACCOUNT_ID,
          assetId: KnownCaip19Id.UsdtMainnet,
        }),
      ).rejects.toThrow(InvalidParamsError);
    });
  });

  describe('claimTrxStakingRewards', () => {
    it('withdraws the accrued staking rewards', async () => {
      seedNativeAsset({
        staking: { ...STAKING_METADATA, rewards: '2500000' },
      });

      const broadcast = mockTronWebTransport({
        scope: harness.tronGridScope(),
        builds: 1,
      });

      const result = await call(ClientRequestMethod.ClaimTrxStakingRewards, {
        fromAccountId: TEST_ACCOUNT_ID,
        assetId: NATIVE_TRX_ID,
      });

      expect(result).toStrictEqual({ valid: true, errors: [] });
      expect(broadcast).toHaveLength(1);

      const transaction = onlyBroadcast(broadcast);

      expect(transaction.raw_data.contract[0]).toMatchObject({
        type: 'WithdrawBalanceContract',
        parameter: { value: { owner_address: ownerHex } },
      });
      expect(transaction.signature).toHaveLength(1);

      expect(harness.snapRequest).toHaveBeenCalledWith({
        method: 'snap_scheduleBackgroundEvent',
        params: {
          duration: 'PT5S',
          request: {
            method: 'onSynchronizeAccount',
            params: { accountId: TEST_ACCOUNT_ID },
          },
        },
      });
    });

    it('does not read the reward balance before broadcasting', async () => {
      // The release has no zero-reward guard: the handler never asks the chain
      // how much is claimable, so a zero-reward snapshot still broadcasts a
      // WithdrawBalanceContract and the node answers with nothing to withdraw.
      seedNativeAsset({ staking: STAKING_METADATA });

      const block = buildBlock(Date.now());
      const scope = harness.tronGridScope();
      scope.post('/wallet/getblock').times(1).reply(200, block);
      scope.get('/wallet/getnowblock').times(1).reply(200, block);
      const broadcast: CapturedTransaction[] = [];
      scope.post('/wallet/broadcasttransaction').reply((_uri, requestBody) => {
        broadcast.push(requestBody as CapturedTransaction);
        return [200, { code: 'CONTRACT_VALIDATE_ERROR', message: 'no reward' }];
      });

      await expect(
        call(ClientRequestMethod.ClaimTrxStakingRewards, {
          fromAccountId: TEST_ACCOUNT_ID,
          assetId: NATIVE_TRX_ID,
        }),
      ).rejects.toThrow('Failed to send transaction: no reward');

      expect(broadcast).toHaveLength(1);
      expect(onlyBroadcast(broadcast).raw_data.contract[0]).toMatchObject({
        type: 'WithdrawBalanceContract',
      });
    });

    it('throws InvalidParamsError when the asset is not the native TRX asset', async () => {
      seedNativeAsset({ staking: STAKING_METADATA });

      await expect(
        call(ClientRequestMethod.ClaimTrxStakingRewards, {
          fromAccountId: TEST_ACCOUNT_ID,
          assetId: KnownCaip19Id.UsdtMainnet,
        }),
      ).rejects.toThrow(InvalidParamsError);
    });
  });
});
