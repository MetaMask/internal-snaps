import { sha256 } from '@metamask/cryptography/sha';
import { TransactionStatus, TransactionType } from '@metamask/keyring-api';
import { InvalidParamsError, MethodNotFoundError } from '@metamask/snaps-sdk';
import { bytesToHex, hexToBytes } from '@metamask/utils';
import nock from 'nock';
import { TronWeb, utils as tronWebUtils } from 'tronweb';
import { assert } from 'vitest';

import {
  createIntegrationHarness,
  keyringRequest,
} from '../../../tests/integration/harness';
import type { IntegrationHarness } from '../../../tests/integration/harness';
import { FEE_LIMIT, Network, TRACK_TX_INTERVAL } from '../../constants';
import type { TronKeyringAccount } from '../../entities/tronKeyringAccount';
import nativeTransferFixture from '../../services/transactions/mocks/trongrid/account-transactions/native-transfer.json';
import { BackgroundEventMethod } from '../cronjob/cronjob';
import { TronMultichainMethod } from '../keyring/keyring-types';
import { ClientRequestMethod } from './types';

const ACCOUNT_ID = '123e4567-e89b-42d3-a456-426614174000';
const UNKNOWN_ACCOUNT_ID = '123e4567-e89b-42d3-a456-426614174999';
const DERIVATION_PATH = "m/44'/195'/0'/0/0";
const ENTROPY_SOURCE = 'primary';
const PROOF_NONCE = 'a1b2c3d4e5f6789012345678';
/**
 * A Tron address that is valid base58 but is not derived from the test
 * mnemonic, used to exercise the address/signer mismatch paths.
 */
const OTHER_ADDRESS = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
/**
 * Recipient carried by the `native-transfer` fixture, in the hex form the
 * protocol buffers use.
 */
const RECIPIENT_ADDRESS_HEX = '412efffc7686e54ab669a1cdb1e2cc17cf4b4eca96';
const TRANSFER_AMOUNT = 10_000;

const CURRENT_BLOCK_NUMBER = 75_519_231;
const CURRENT_BLOCK_TIMESTAMP = 1_735_000_000_000;
const CURRENT_BLOCK_ID = `${'0'.repeat(16)}abcdef0123456789${'f'.repeat(32)}`;
const CURRENT_BLOCK = {
  blockID: CURRENT_BLOCK_ID,
  block_header: {
    raw_data: {
      number: CURRENT_BLOCK_NUMBER,
      timestamp: CURRENT_BLOCK_TIMESTAMP,
    },
  },
};

/**
 * Shape of the transfer raw data carried by the `native-transfer` fixture.
 */
type TransferRawData = {
  contract: {
    parameter: {
      value: {
        amount: number;
        owner_address: string;
        to_address: string;
      };
      type_url: string;
    };
    type: string;
  }[];
  ref_block_bytes: string;
  ref_block_hash: string;
  expiration: number;
  timestamp: number;
};

/**
 * The subset of the signed transaction TronWeb posts to
 * `/wallet/broadcasttransaction`.
 */
type SignedTransactionBody = {
  visible: boolean;
  txID: string;
  raw_data_hex: string;
  signature: string[];
};

const fixtureRawData: TransferRawData = nativeTransferFixture.raw_data;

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
    entropySource: ENTROPY_SOURCE,
    derivationPath: DERIVATION_PATH,
    index: 0,
  };
}

/**
 * Derives the test account through the Snap's own key derivation.
 *
 * The harness `getTestAddress()` helper derives `m/44/195'/0'/0/0` (unhardened
 * `44`), which is not the hardened `m/44'/195'/0'/0/0` path the production
 * `AccountsService` derives for this account. Signing flows compare the
 * transaction owner and the proof message against the derived key pair, so the
 * account is derived through the service to seed the real address.
 *
 * @param harness - The integration harness to derive through.
 * @returns The account to seed.
 */
async function deriveAccount(
  harness: IntegrationHarness,
): Promise<TronKeyringAccount> {
  const { address } = await harness.accountsService.deriveTronKeypair({
    entropySource: ENTROPY_SOURCE,
    derivationPath: DERIVATION_PATH,
  });

  return createAccount(address);
}

/**
 * Builds a proof-of-ownership message.
 *
 * @param address - The address embedded in the message.
 * @param nonce - The message nonce.
 * @returns The proof-of-ownership message.
 */
function buildProofMessage(address: string, nonce = PROOF_NONCE): string {
  return `metamask:proof-of-ownership:${nonce}:${address}`;
}

/**
 * Builds a base64-encoded rewards message.
 *
 * @param address - The address embedded in the message.
 * @param timestamp - The message timestamp.
 * @returns The base64-encoded rewards message.
 */
function buildRewardsMessage(
  address: string,
  timestamp = 1_736_660_000,
): string {
  // eslint-disable-next-line no-restricted-globals
  return Buffer.from(`rewards,${address},${timestamp}`, 'utf8').toString(
    'base64',
  );
}

/**
 * Rebuilds the `native-transfer` fixture raw data so the owner is the derived
 * test account, keeping the rest of the fixture payload intact.
 *
 * @param ownerAddress - The base58 owner address to sign with.
 * @returns The fixture raw data with the test owner.
 */
function buildTransferRawData(ownerAddress: string): TransferRawData {
  const [contract] = fixtureRawData.contract;

  if (!contract) {
    throw new Error('Fixture has no contract');
  }

  return {
    ...fixtureRawData,
    contract: [
      {
        ...contract,
        parameter: {
          ...contract.parameter,
          value: {
            ...contract.parameter.value,
            owner_address: TronWeb.address.toHex(ownerAddress),
          },
        },
      },
    ],
  };
}

/**
 * Serializes raw data the way a dApp hands a transaction to the Snap: the
 * protocol-buffer encoding, base64-encoded.
 *
 * @param rawData - The transaction raw data.
 * @returns The base64-encoded serialized transaction.
 */
function serializeRawData(rawData: TransferRawData): string {
  const transactionPb: unknown = tronWebUtils.transaction.txJsonToPb({
    raw_data: rawData,
  });
  const rawDataHex = tronWebUtils.transaction.txPbToRawDataHex(transactionPb);

  // eslint-disable-next-line no-restricted-globals
  return Buffer.from(rawDataHex, 'hex').toString('base64');
}

/**
 * Computes a block number's TAPOS reference bytes.
 *
 * @param blockNumber - The block number.
 * @returns The four hexadecimal reference bytes.
 */
function getRefBlockBytes(blockNumber: number): string {
  return blockNumber.toString(16).slice(-4).padStart(4, '0');
}

describe('ClientRequestHandler - handle dispatch', () => {
  let harness: IntegrationHarness;

  beforeEach(() => {
    harness = createIntegrationHarness();
  });

  it('rejects an unknown method with a method not found error', async () => {
    await expect(
      harness.clientRequestHandler.handle(keyringRequest('unknownMethod')),
    ).rejects.toThrow(MethodNotFoundError);
  });

  it('rejects signAndSendTransaction without params with an invalid params error', async () => {
    await expect(
      harness.clientRequestHandler.handle(
        keyringRequest(ClientRequestMethod.SignAndSendTransaction),
      ),
    ).rejects.toThrow(InvalidParamsError);
  });
});

describe('ClientRequestHandler - signAndSendTransaction', () => {
  let harness: IntegrationHarness;
  let address: string;
  let serializedTransaction: string;

  beforeEach(async () => {
    harness = createIntegrationHarness();
    const account = await deriveAccount(harness);
    address = account.address;
    serializedTransaction = serializeRawData(buildTransferRawData(address));
    await harness.seedAccounts(account);
    harness.snapRequest.mockClear();
  });

  it('signs and broadcasts a serialized transfer and records the pending transaction', async () => {
    const gridScope = harness
      .tronGridScope()
      .get('/wallet/getnowblock')
      .reply(200, CURRENT_BLOCK);
    let broadcastBody: SignedTransactionBody | undefined;
    gridScope
      .post('/wallet/broadcasttransaction')
      .reply(200, (_uri: string, requestBody: nock.Body) => {
        const signed = requestBody as unknown as SignedTransactionBody;
        broadcastBody = signed;
        return { result: true, txid: signed.txID };
      });

    const result = await harness.clientRequestHandler.handle(
      keyringRequest(ClientRequestMethod.SignAndSendTransaction, {
        transaction: serializedTransaction,
        accountId: ACCOUNT_ID,
        scope: Network.Mainnet,
        options: { visible: false, type: 'TransferContract' },
      }),
    );

    expect(gridScope.isDone()).toBe(true);

    assert.isDefined(broadcastBody, 'Expected the transaction to be broadcast');
    const signedTransaction = broadcastBody;

    /**
     * The broadcast transaction id is the id the handler reports and stores.
     */
    expect(result).toStrictEqual({ transactionId: signedTransaction.txID });
    expect(signedTransaction.visible).toBe(false);
    expect(signedTransaction.signature).toHaveLength(1);
    expect(signedTransaction.signature[0]).toMatch(/^[0-9a-f]{130}$/iu);
    expect(signedTransaction.txID).toMatch(/^[0-9a-f]{64}$/u);

    /**
     * The broadcast signature is a real secp256k1 signature over the tx id and
     * recovers to the seeded account.
     */
    expect(
      TronWeb.address.fromHex(
        tronWebUtils.crypto.ecRecover(
          signedTransaction.txID,
          signedTransaction.signature[0] as string,
        ),
      ),
    ).toBe(address);

    /**
     * The signed payload is the re-budgeted, re-stamped transaction: the tx id
     * is the SHA-256 of exactly those bytes.
     */
    const signedTxId = bytesToHex(
      await sha256(hexToBytes(signedTransaction.raw_data_hex)),
    ).slice(2);
    expect(signedTransaction.txID).toBe(signedTxId);
    expect(signedTransaction.raw_data_hex).not.toBe(
      // eslint-disable-next-line no-restricted-globals
      Buffer.from(serializedTransaction, 'base64').toString('hex'),
    );

    const broadcastRawData: {
      fee_limit?: number;
      expiration: number;
      timestamp: number;
      ref_block_bytes: string;
      ref_block_hash: string;
      contract: {
        type: string;
        parameter: {
          value: { owner_address: string; to_address: string; amount: number };
        };
      }[];
    } = tronWebUtils.deserializeTx.deserializeTransaction(
      'TransferContract',
      signedTransaction.raw_data_hex,
    );

    expect(broadcastRawData).toMatchObject({
      fee_limit: FEE_LIMIT,
      expiration: CURRENT_BLOCK_TIMESTAMP + 60_000,
      timestamp: CURRENT_BLOCK_TIMESTAMP,
    });
    expect(broadcastRawData.ref_block_bytes.toLowerCase()).toBe(
      getRefBlockBytes(CURRENT_BLOCK_NUMBER),
    );
    expect(broadcastRawData.ref_block_hash.toLowerCase()).toBe(
      CURRENT_BLOCK_ID.slice(16, 32),
    );

    const [broadcastContract] = broadcastRawData.contract;
    assert.isDefined(
      broadcastContract,
      'Expected the broadcast transaction to have a contract',
    );

    const { value } = broadcastContract.parameter;
    expect(broadcastContract.type).toBe('TransferContract');
    expect(value.amount).toBe(TRANSFER_AMOUNT);
    expect(value.owner_address.toLowerCase()).toBe(
      TronWeb.address.toHex(address).toLowerCase(),
    );
    expect(value.to_address.toLowerCase()).toBe(RECIPIENT_ADDRESS_HEX);

    const state = await harness.state.get();
    expect(state.transactions[ACCOUNT_ID]).toStrictEqual([
      {
        type: TransactionType.Unknown,
        id: signedTransaction.txID,
        from: [
          {
            address,
            asset: {
              unit: 'TRX',
              type: `${Network.Mainnet}/slip44:195`,
              amount: '0',
              fungible: true,
            },
          },
        ],
        to: [
          {
            address,
            asset: {
              unit: 'TRX',
              type: `${Network.Mainnet}/slip44:195`,
              amount: '0',
              fungible: true,
            },
          },
        ],
        events: [
          {
            status: TransactionStatus.Unconfirmed,
            timestamp: expect.any(Number),
          },
        ],
        chain: Network.Mainnet,
        status: TransactionStatus.Unconfirmed,
        account: ACCOUNT_ID,
        timestamp: expect.any(Number),
        fees: [],
      },
    ]);

    /**
     * The account key is derived from real entropy and the broadcast is
     * tracked by a background event classified as a send.
     */
    expect(harness.snapRequest).toHaveBeenCalledWith({
      method: 'snap_getBip32Entropy',
      params: {
        path: ['m', "44'", "195'", "0'", '0', '0'],
        curve: 'secp256k1',
        source: ENTROPY_SOURCE,
      },
    });
    expect(harness.snapRequest).toHaveBeenCalledWith({
      method: 'snap_scheduleBackgroundEvent',
      params: {
        duration: TRACK_TX_INTERVAL,
        request: {
          method: BackgroundEventMethod.TrackTransaction,
          params: {
            txId: signedTransaction.txID,
            scope: Network.Mainnet,
            accountIds: [ACCOUNT_ID],
            attempt: 0,
            transactionType: TransactionType.Send,
          },
        },
      },
    });
  });

  it('rejects when the node refuses the broadcast and records no transaction', async () => {
    const gridScope = harness
      .tronGridScope()
      .get('/wallet/getnowblock')
      .reply(200, CURRENT_BLOCK)
      .post('/wallet/broadcasttransaction')
      .reply(200, {
        result: false,
        code: 'CONTRACT_VALIDATE_ERROR',
        message: 'Validate TransferContract error, no OwnerAccount.',
      });

    await expect(
      harness.clientRequestHandler.handle(
        keyringRequest(ClientRequestMethod.SignAndSendTransaction, {
          transaction: serializedTransaction,
          accountId: ACCOUNT_ID,
          scope: Network.Mainnet,
          options: { visible: false, type: 'TransferContract' },
        }),
      ),
    ).rejects.toThrow(
      'Failed to send transaction: Validate TransferContract error, no OwnerAccount.',
    );

    expect(gridScope.isDone()).toBe(true);
    const { transactions } = await harness.state.get();
    expect(transactions).toStrictEqual({});
  });
});

describe('ClientRequestHandler - signProofOfOwnership', () => {
  let harness: IntegrationHarness;
  let address: string;

  beforeEach(async () => {
    harness = createIntegrationHarness();
    const account = await deriveAccount(harness);
    address = account.address;
    await harness.seedAccounts(account);
    harness.snapRequest.mockClear();
  });

  it('signs a proof-of-ownership message for the account address', async () => {
    const message = buildProofMessage(address);

    const result = await harness.clientRequestHandler.handle(
      keyringRequest(ClientRequestMethod.SignProofOfOwnership, {
        accountId: ACCOUNT_ID,
        message,
      }),
    );

    const { signature } = result as { signature: string };

    expect(Object.keys(result as Record<string, unknown>)).toStrictEqual([
      'signature',
    ]);
    expect(signature).toMatch(/^0x[0-9a-f]{130}$/u);
    expect(tronWebUtils.message.verifyMessage(message, signature)).toBe(
      address,
    );

    expect(harness.snapRequest).toHaveBeenCalledWith({
      method: 'snap_getBip32Entropy',
      params: {
        path: ['m', "44'", "195'", "0'", '0', '0'],
        curve: 'secp256k1',
        source: ENTROPY_SOURCE,
      },
    });
  });

  it('rejects a message whose address does not match the signing account', async () => {
    await expect(
      harness.clientRequestHandler.handle(
        keyringRequest(ClientRequestMethod.SignProofOfOwnership, {
          accountId: ACCOUNT_ID,
          message: buildProofMessage(OTHER_ADDRESS),
        }),
      ),
    ).rejects.toThrow(
      `Address in proof-of-ownership message (${OTHER_ADDRESS}) does not match signing account address (${address})`,
    );
  });
});

describe('ClientRequestHandler - signProofOfOwnershipBatch', () => {
  let harness: IntegrationHarness;
  let address: string;

  beforeEach(async () => {
    harness = createIntegrationHarness();
    const account = await deriveAccount(harness);
    address = account.address;
    await harness.seedAccounts(account);
    harness.snapRequest.mockClear();
  });

  it('signs the valid items and reports an item-level error for an unknown account', async () => {
    const validMessage = buildProofMessage(address);
    const secondNonce = 'ffffffffffffffffffffffff';

    const result = await harness.clientRequestHandler.handle(
      keyringRequest(ClientRequestMethod.SignProofOfOwnershipBatch, {
        items: [
          { accountId: ACCOUNT_ID, message: validMessage },
          {
            accountId: UNKNOWN_ACCOUNT_ID,
            message: buildProofMessage(address, secondNonce),
          },
        ],
      }),
    );

    const { results } = result as { results: unknown[] };

    expect(results).toHaveLength(2);
    expect(results[0]).toStrictEqual({
      accountId: ACCOUNT_ID,
      signature: expect.stringMatching(/^0x[0-9a-f]{130}$/u),
    });
    expect(results[1]).toStrictEqual({
      accountId: UNKNOWN_ACCOUNT_ID,
      error: `Account not found: ${UNKNOWN_ACCOUNT_ID}`,
    });

    const signed = results[0] as { signature: string };
    expect(
      tronWebUtils.message.verifyMessage(validMessage, signed.signature),
    ).toBe(address);
  });

  it('returns only item-level errors when every item is invalid', async () => {
    const result = await harness.clientRequestHandler.handle(
      keyringRequest(ClientRequestMethod.SignProofOfOwnershipBatch, {
        items: [
          { accountId: ACCOUNT_ID, message: buildProofMessage(OTHER_ADDRESS) },
          { accountId: ACCOUNT_ID, message: 'not-a-proof-message' },
        ],
      }),
    );

    const { results } = result as { results: unknown[] };

    expect(results).toStrictEqual([
      {
        accountId: ACCOUNT_ID,
        error: `Address in proof-of-ownership message (${OTHER_ADDRESS}) does not match signing account address (${address})`,
      },
      {
        accountId: ACCOUNT_ID,
        error: 'Message must start with "metamask:proof-of-ownership:"',
      },
    ]);

    /**
     * Nothing was signed, so no key material was derived.
     */
    expect(harness.snapRequest).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: 'snap_getBip32Entropy' }),
    );
  });
});

describe('ClientRequestHandler - signRewardsMessage', () => {
  let harness: IntegrationHarness;
  let address: string;

  beforeEach(async () => {
    harness = createIntegrationHarness();
    const account = await deriveAccount(harness);
    address = account.address;
    await harness.seedAccounts(account);
    harness.snapRequest.mockClear();
  });

  it('signs the rewards message for the account address', async () => {
    const message = buildRewardsMessage(address);

    const result = await harness.clientRequestHandler.handle(
      keyringRequest(ClientRequestMethod.SignRewardsMessage, {
        accountId: ACCOUNT_ID,
        message,
      }),
    );

    const { signature } = result as { signature: string };

    expect(result).toStrictEqual({
      signature,
      signedMessage: message,
      signatureType: 'secp256k1',
    });
    expect(signature).toMatch(/^0x[0-9a-f]{130}$/u);

    // eslint-disable-next-line no-restricted-globals
    const decodedMessage = Buffer.from(message, 'base64').toString('utf8');
    expect(tronWebUtils.message.verifyMessage(decodedMessage, signature)).toBe(
      address,
    );
  });

  it('rejects a rewards message for an unknown account', async () => {
    await expect(
      harness.clientRequestHandler.handle(
        keyringRequest(ClientRequestMethod.SignRewardsMessage, {
          accountId: UNKNOWN_ACCOUNT_ID,
          message: buildRewardsMessage(address),
        }),
      ),
    ).rejects.toThrow(`Account not found: ${UNKNOWN_ACCOUNT_ID}`);
  });
});
