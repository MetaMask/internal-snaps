import type { Mint } from '@solana-program/token-2022';
import type { Account, Address } from '@solana/kit';
import { lamports } from '@solana/kit';
import { cloneDeep } from 'lodash';

import { Network } from '../../constants/solana';
import { createMockConnection } from '../__mocks__/mockConnection';
import { MOCK_MINT_ACCOUNT } from '../__mocks__/mockSolanaRpcResponses';
import type { SolanaConnection } from '../connection/SolanaConnection';
import { TokenHelper } from './TokenHelper';

describe('TokenHelper', () => {
  let tokenHelper: TokenHelper;
  let mockConnection: SolanaConnection;

  const createMockMintAccount = (): Account<Mint, Address> =>
    cloneDeep(MOCK_MINT_ACCOUNT);

  const mockMint = MOCK_MINT_ACCOUNT.address;

  beforeEach(() => {
    mockConnection = createMockConnection();
    tokenHelper = new TokenHelper(mockConnection);
  });

  describe('when the mint has no multiplier', () => {
    const mockMintAccountNoMultiplier = createMockMintAccount();

    beforeEach(() => {
      vi.spyOn(mockConnection, 'fetchMint').mockResolvedValue(
        mockMintAccountNoMultiplier,
      );
    });

    it('returns the uiAmount in lamports', async () => {
      const result = await tokenHelper.uiAmountToAmountForMint(
        mockMint,
        Network.Mainnet,
        '1000',
      );
      expect(result).toBe(lamports(1000n * 10n ** 6n));
    });

    it('handles very large amounts without BigInt parsing errors', async () => {
      // This is the "unlimited" sentinel value used by the Card team
      const unlimitedAmount = '2199023255551';
      const result = await tokenHelper.uiAmountToAmountForMint(
        mockMint,
        Network.Mainnet,
        unlimitedAmount,
      );
      // 2199023255551 * 10^6 = 2199023255551000000n
      expect(result).toBe(lamports(2199023255551000000n));
    });
  });

  describe('when the mint has a multiplier', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2022-01-01T00:00:00.000Z'));
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    describe('when the extension is ScaledUiAmountConfig', () => {
      describe('when the new multiplier is not yet effective', () => {
        const nowInSeconds = Math.floor(Date.now() / 1000);
        const extension = {
          __kind: 'ScaledUiAmountConfig' as const,
          multiplier: 1.5,
          newMultiplier: 2,
          newMultiplierEffectiveTimestamp: BigInt(nowInSeconds + 1000), // The new multiplier is not yet effective
          authority: mockMint,
        };

        it('converts the uiAmount to the raw amount correctly', async () => {
          const mockMintAccount = createMockMintAccount();
          mockMintAccount.data.extensions = {
            __option: 'Some',
            value: [extension],
          };

          vi.spyOn(mockConnection, 'fetchMint').mockResolvedValue(
            mockMintAccount,
          );

          const amount = await tokenHelper.uiAmountToAmountForMint(
            mockMint,
            Network.Mainnet,
            '1000',
          );

          expect(amount).toBe(666666666n);
        });
      });

      describe('when the new multiplier is already effective', () => {
        const extension = {
          __kind: 'ScaledUiAmountConfig' as const,
          multiplier: 1.5,
          newMultiplier: 2,
          newMultiplierEffectiveTimestamp: 0n,
          authority: mockMint,
        };

        it('converts the uiAmount to the amount in lamports correctly', async () => {
          const mockMintAccount = createMockMintAccount();
          mockMintAccount.data.extensions = {
            __option: 'Some',
            value: [extension],
          };

          vi.spyOn(mockConnection, 'fetchMint').mockResolvedValue(
            mockMintAccount,
          );

          const amount = await tokenHelper.uiAmountToAmountForMint(
            mockMint,
            Network.Mainnet,
            '1000',
          );

          expect(amount).toBe(500000000n);
        });
      });
    });

    describe('when the extension is InterestBearingConfig', () => {
      let extension: any;

      beforeEach(() => {
        const nowInSeconds = Math.floor(Date.now() / 1000);

        extension = {
          __kind: 'InterestBearingConfig' as const,
          // Last update was 1 day ago (in seconds)
          lastUpdateTimestamp: BigInt(nowInSeconds - 86400),
          // The interest bearing extension was initialized 30 days ago (in seconds)
          initializationTimestamp: BigInt(nowInSeconds - 86400 * 30),
          // Interest rate in basis points (1 basis point = 0.01%) before last update
          preUpdateAverageRate: 500, // 5%
          // Current interest rate in basis points
          currentRate: 700, // 7%
          rateAuthority: mockMint,
        };
      });

      it('converts the uiAmount to the raw amount correctly', async () => {
        const mockMintAccount = createMockMintAccount();
        mockMintAccount.data.extensions = {
          __option: 'Some',
          value: [extension],
        };

        vi.spyOn(mockConnection, 'fetchMint').mockResolvedValue(
          mockMintAccount,
        );

        const amount = await tokenHelper.uiAmountToAmountForMint(
          mockMint,
          Network.Mainnet,
          '1000',
        );

        expect(amount).toBe(995847001n);
      });
    });
  });

  describe('amountToUiAmountForMint', () => {
    it('converts lamports to the UI amount', async () => {
      vi.spyOn(mockConnection, 'fetchMint').mockResolvedValue(
        createMockMintAccount(),
      );

      const amount = await tokenHelper.amountToUiAmountForMint(
        mockMint,
        Network.Mainnet,
        lamports(1000000n),
      );

      expect(amount).toBe('1');
    });

    it('accounts for a scaled UI amount multiplier', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2022-01-01T00:00:00.000Z'));

      const mockMintAccount = createMockMintAccount();
      mockMintAccount.data.extensions = {
        __option: 'Some',
        value: [
          {
            __kind: 'ScaledUiAmountConfig' as const,
            multiplier: 1.5,
            newMultiplier: 2,
            newMultiplierEffectiveTimestamp: 0n,
            authority: mockMint,
          },
        ],
      };
      vi.spyOn(mockConnection, 'fetchMint').mockResolvedValue(mockMintAccount);

      const amount = await tokenHelper.amountToUiAmountForMint(
        mockMint,
        Network.Mainnet,
        lamports(500000000n),
      );

      expect(amount).toBe('1000');
    });
  });

  describe('fallback conversions', () => {
    it('uses 9 decimals when the mint data is missing', async () => {
      vi.spyOn(mockConnection, 'fetchMint').mockResolvedValue({
        ...createMockMintAccount(),
        data: undefined,
      } as unknown as Account<Mint, Address>);

      expect(
        await tokenHelper.uiAmountToAmountForMint(
          mockMint,
          Network.Mainnet,
          '1',
        ),
      ).toBe(lamports(1000000000n));
    });

    it('uses the mint decimals when the extension is unknown', async () => {
      const mockMintAccount = createMockMintAccount();
      mockMintAccount.data.extensions = {
        __option: 'Some',
        value: [{ __kind: 'UnsupportedConfig' } as never],
      };
      vi.spyOn(mockConnection, 'fetchMint').mockResolvedValue(mockMintAccount);

      expect(
        await tokenHelper.uiAmountToAmountForMint(
          mockMint,
          Network.Mainnet,
          '1',
        ),
      ).toBe(lamports(1000000n));
    });
  });
});
