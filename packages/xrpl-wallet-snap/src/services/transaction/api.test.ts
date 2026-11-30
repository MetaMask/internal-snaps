import { assert, StructError } from '@metamask/superstruct';

import { BatchInnerTransactionStruct } from './api';

const account = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';

describe('BatchInnerTransactionStruct', () => {
  it('accepts an unsigned inner with a zero fee', () => {
    expect(() =>
      assert(
        {
          TransactionType: 'Payment',
          Account: account,
          Fee: '0',
          SigningPubKey: '',
        },
        BatchInnerTransactionStruct,
      ),
    ).not.toThrow();
  });

  it('rejects a signed inner', () => {
    expect(() =>
      assert(
        {
          TransactionType: 'Payment',
          Account: account,
          TxnSignature: '00',
        },
        BatchInnerTransactionStruct,
      ),
    ).toThrow(StructError);
  });
});
