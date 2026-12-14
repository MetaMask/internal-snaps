import { InvalidParamsError } from '@metamask/snaps-sdk';
import { is } from '@metamask/superstruct';
import { TronWeb, Types as TronwebTypes } from 'tronweb';

import {
  assertTransactionSignerConsistency,
  assertTransactionStructure,
  extractTransactionOwnerAddress,
  getTransactionTrxValue,
  TransactionRawDataStruct,
} from './transaction';

/**
 * Builds a well-formed raw transaction data object for testing.
 *
 * @param overrides - Partial overrides to apply.
 * @returns A mock raw data object.
 */
function buildRawData(
  overrides: Partial<TronwebTypes.Transaction['raw_data']> = {},
): TronwebTypes.Transaction['raw_data'] {
  return {
    contract: [
      {
        type: TronwebTypes.ContractType.TransferContract,
        parameter: {
          type_url: 'type.googleapis.com/protocol.TransferContract',
          value: {
            owner_address: '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
            to_address: '4191bba2f3f6e1c4d5c8e8f5b6a7c8d9e0f1a2b3c4',
            amount: 1000000,
          },
        },
      },
    ],
    ref_block_bytes: '',
    ref_block_hash: '',
    expiration: 0,
    timestamp: 0,
    ...overrides,
  };
}

describe('TransactionRawDataStruct', () => {
  it('accepts a well-formed single-contract transaction', () => {
    expect(is(buildRawData(), TransactionRawDataStruct)).toBe(true);
  });

  it('rejects when contract array is empty', () => {
    expect(is(buildRawData({ contract: [] }), TransactionRawDataStruct)).toBe(
      false,
    );
  });

  it('rejects when there are multiple contracts', () => {
    const singleContract = buildRawData();
    const rawData = buildRawData({
      contract: [...singleContract.contract, ...singleContract.contract],
    });

    expect(is(rawData, TransactionRawDataStruct)).toBe(false);
  });

  it('rejects when contract parameter value is missing', () => {
    const rawData = {
      ...buildRawData(),
      contract: [
        {
          type: TronwebTypes.ContractType.TransferContract,
          parameter: {
            type_url: 'type.googleapis.com/protocol.TransferContract',
          },
        },
      ],
    };

    expect(is(rawData, TransactionRawDataStruct)).toBe(false);
  });

  it('rejects null input', () => {
    expect(is(null, TransactionRawDataStruct)).toBe(false);
  });
});

describe('assertTransactionStructure', () => {
  it('does not throw for a valid transaction', () => {
    expect(() => assertTransactionStructure(buildRawData())).not.toThrow();
  });

  it('throws InvalidParamsError for empty contracts', () => {
    expect(() =>
      assertTransactionStructure(buildRawData({ contract: [] })),
    ).toThrow(InvalidParamsError);
  });

  it('includes "Malformed transaction" in the error message', () => {
    expect(() =>
      assertTransactionStructure(buildRawData({ contract: [] })),
    ).toThrow(/Malformed transaction/u);
  });
});

describe('getTransactionTrxValue', () => {
  it('returns the amount of a native TRX transfer', () => {
    expect(getTransactionTrxValue(buildRawData()).toString()).toBe('1');
  });

  it('returns the call value of a smart contract transaction', () => {
    const rawData = buildRawData();
    rawData.contract[0] = {
      type: TronwebTypes.ContractType.TriggerSmartContract,
      parameter: {
        type_url: 'type.googleapis.com/protocol.TriggerSmartContract',
        value: {
          owner_address: '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
          contract_address: '4191bba2f3f6e1c4d5c8e8f5b6a7c8d9e0f1a2b3c4',
          call_value: 2500000,
          data: 'deadbeef',
        },
      },
    };

    expect(getTransactionTrxValue(rawData).toString()).toBe('2.5');
  });

  it('does not treat token amounts as TRX', () => {
    const rawData = buildRawData();
    rawData.contract[0] = {
      type: TronwebTypes.ContractType.TransferAssetContract,
      parameter: {
        type_url: 'type.googleapis.com/protocol.TransferAssetContract',
        value: {
          owner_address: '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
          to_address: '4191bba2f3f6e1c4d5c8e8f5b6a7c8d9e0f1a2b3c4',
          asset_name: '544f4b454e',
          amount: 1000000,
        },
      },
    };

    expect(getTransactionTrxValue(rawData).toString()).toBe('0');
  });
});

describe('extractTransactionOwnerAddress', () => {
  it('returns null when the contract has no owner address', () => {
    const rawData = buildRawData();
    rawData.contract[0] = {
      type: TronwebTypes.ContractType.TransferContract,
      parameter: {
        type_url: 'type.googleapis.com/protocol.TransferContract',
        value: {
          to_address: '4191bba2f3f6e1c4d5c8e8f5b6a7c8d9e0f1a2b3c4',
          amount: 1000000,
        },
      },
    } as unknown as (typeof rawData.contract)[number];

    expect(extractTransactionOwnerAddress(rawData)).toBeNull();
  });

  it('returns null when the owner address cannot be decoded', () => {
    const rawData = buildRawData();
    rawData.contract[0] = {
      type: TronwebTypes.ContractType.TransferContract,
      parameter: {
        type_url: 'type.googleapis.com/protocol.TransferContract',
        value: {
          owner_address: 'not-a-hex-address',
          to_address: '4191bba2f3f6e1c4d5c8e8f5b6a7c8d9e0f1a2b3c4',
          amount: 1000000,
        },
      },
    };
    const realAddress = TronWeb.address;
    vi.spyOn(TronWeb, 'address', 'get').mockReturnValue({
      ...realAddress,
      fromHex: vi.fn(() => {
        throw new Error('invalid address');
      }),
    });

    expect(extractTransactionOwnerAddress(rawData)).toBeNull();
  });
});

describe('assertTransactionSignerConsistency', () => {
  it('throws when the transaction has no owner address', () => {
    const rawData = buildRawData();
    rawData.contract[0] = {
      type: TronwebTypes.ContractType.TransferContract,
      parameter: {
        type_url: 'type.googleapis.com/protocol.TransferContract',
        value: {
          to_address: '4191bba2f3f6e1c4d5c8e8f5b6a7c8d9e0f1a2b3c4',
          amount: 1000000,
        },
      },
    } as unknown as (typeof rawData.contract)[number];

    expect(() =>
      assertTransactionSignerConsistency(rawData, 'TAddress'),
    ).toThrow(InvalidParamsError);
    expect(() =>
      assertTransactionSignerConsistency(rawData, 'TAddress'),
    ).toThrow('Transaction is missing owner_address');
  });
});
