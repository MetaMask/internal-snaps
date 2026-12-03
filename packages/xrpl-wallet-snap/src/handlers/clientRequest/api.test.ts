import { assert, create, StructError } from '@metamask/superstruct';

import { KnownCaip2ChainId } from '../../api';
import { toCaip19MptAssetId } from '../../utils';
import {
  ChangeMptOptJsonRpcRequestStruct,
  ChangeMptOptJsonRpcResponseStruct,
  ClientRequestMethod,
  SignProofOfOwnershipJsonRpcRequestStruct,
} from './api';

const accountId = '11111111-1111-4111-8111-111111111111';
const scope = KnownCaip2ChainId.Mainnet;
const mptAssetId = toCaip19MptAssetId(
  scope,
  '05FAA0DF561E39FA605779B829BB5974E82B40AF173D6AF3',
);
const xrplAddress = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const otherXrplAddress = 'rBzYp3cCi2a5uehuoXy4AwtPZFbXRbvwpH';

describe('ChangeMptOptJsonRpcRequestStruct', () => {
  it('accepts authorize and unauthorize requests', () => {
    for (const status of [true, false]) {
      expect(() =>
        assert(
          {
            jsonrpc: '2.0',
            id: '1',
            method: ClientRequestMethod.ChangeMptOpt,
            params: {
              accountId,
              scope,
              assetId: mptAssetId,
              status,
            },
          },
          ChangeMptOptJsonRpcRequestStruct,
        ),
      ).not.toThrow();
    }
  });

  it('rejects a non-MPT asset id', () => {
    expect(() =>
      create(
        {
          jsonrpc: '2.0',
          id: '1',
          method: ClientRequestMethod.ChangeMptOpt,
          params: {
            accountId,
            scope,
            assetId: 'xrpl:0/slip44:144',
            status: true,
          },
        },
        ChangeMptOptJsonRpcRequestStruct,
      ),
    ).toThrow(StructError);
  });

  it('rejects a non-boolean status', () => {
    expect(() =>
      create(
        {
          jsonrpc: '2.0',
          id: '1',
          method: ClientRequestMethod.ChangeMptOpt,
          params: {
            accountId,
            scope,
            assetId: mptAssetId,
            status: 'true',
          },
        },
        ChangeMptOptJsonRpcRequestStruct,
      ),
    ).toThrow(StructError);
  });
});

describe('ChangeMptOptJsonRpcResponseStruct', () => {
  it('accepts a status-only response and one with a transaction id', () => {
    expect(() =>
      assert({ status: true }, ChangeMptOptJsonRpcResponseStruct),
    ).not.toThrow();
    expect(() =>
      assert(
        {
          status: true,
          transactionId:
            'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855',
        },
        ChangeMptOptJsonRpcResponseStruct,
      ),
    ).not.toThrow();
  });
});

describe('SignProofOfOwnershipJsonRpcRequestStruct', () => {
  const nonce = 'a1b2c3d4e5f6789012345678';

  it('coerces nonce and address from the message', () => {
    const message = `metamask:proof-of-ownership:${nonce}:${xrplAddress}`;
    const result = create(
      {
        jsonrpc: '2.0',
        id: 1,
        method: ClientRequestMethod.SignProofOfOwnership,
        params: { accountId, message },
      },
      SignProofOfOwnershipJsonRpcRequestStruct,
    );

    expect(result.params).toStrictEqual({
      accountId,
      message,
      nonce,
      address: xrplAddress,
    });
  });

  it('overwrites caller-supplied nonce and address from the message', () => {
    const message = `metamask:proof-of-ownership:${nonce}:${xrplAddress}`;
    const result = create(
      {
        jsonrpc: '2.0',
        id: 1,
        method: ClientRequestMethod.SignProofOfOwnership,
        params: {
          accountId,
          message,
          nonce: 'attacker-nonce',
          address: otherXrplAddress,
        },
      },
      SignProofOfOwnershipJsonRpcRequestStruct,
    );

    expect(result.params).toStrictEqual({
      accountId,
      message,
      nonce,
      address: xrplAddress,
    });
  });
});
