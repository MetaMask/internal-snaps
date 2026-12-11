import { is } from '@metamask/superstruct';

import {
  GetBalanceResponseStruct,
  GetTokenAccountsByOwnerResponseStruct,
} from './structs';

describe('connection structs', () => {
  describe('GetBalanceResponseStruct', () => {
    it('accepts a balance response', () => {
      expect(
        is(
          { context: { slot: 1n }, value: 5000000000n },
          GetBalanceResponseStruct,
        ),
      ).toBe(true);
    });

    it('rejects a response whose value is not a bigint', () => {
      expect(
        is(
          { context: { slot: 1n }, value: '5000000000' },
          GetBalanceResponseStruct,
        ),
      ).toBe(false);
    });

    it('rejects a response without a slot', () => {
      expect(is({ context: {}, value: 1n }, GetBalanceResponseStruct)).toBe(
        false,
      );
    });
  });

  describe('GetTokenAccountsByOwnerResponseStruct', () => {
    const tokenAccount = {
      account: {
        data: {
          parsed: {
            info: {
              mint: 'mint-address',
              owner: 'owner-address',
              isNative: false,
              tokenAmount: { amount: '1000', decimals: 6 },
            },
          },
        },
      },
    };

    it('accepts a token account response', () => {
      expect(
        is(
          { context: { slot: 1n }, value: [tokenAccount] },
          GetTokenAccountsByOwnerResponseStruct,
        ),
      ).toBe(true);
    });

    it('accepts an empty list of token accounts', () => {
      expect(
        is(
          { context: { slot: 1n }, value: [] },
          GetTokenAccountsByOwnerResponseStruct,
        ),
      ).toBe(true);
    });

    it('rejects a token amount without decimals', () => {
      expect(
        is(
          {
            context: { slot: 1n },
            value: [
              {
                account: {
                  data: {
                    parsed: {
                      info: {
                        ...tokenAccount.account.data.parsed.info,
                        tokenAmount: { amount: '1000' },
                      },
                    },
                  },
                },
              },
            ],
          },
          GetTokenAccountsByOwnerResponseStruct,
        ),
      ).toBe(false);
    });
  });
});
