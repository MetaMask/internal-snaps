import type {
  FeeEstimates,
  Network,
  Transaction,
} from '@metamask/bitcoindevkit';
import { Psbt, Address, Amount } from '@metamask/bitcoindevkit';
import { TransactionType } from '@metamask/keyring-api';
import type { GetPreferencesResult } from '@metamask/snaps-sdk';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type {
  SendFormContext,
  BitcoinAccount,
  BitcoinAccountRepository,
  BlockchainClient,
  SendFlowRepository,
  SnapClient,
  ReviewTransactionContext,
  AssetRatesClient,
  Logger,
  CodifiedError,
  SpotPrice,
  TransactionBuilder,
} from '../entities';
import {
  ReviewTransactionEvent,
  CurrencyUnit,
  SendFormEvent,
} from '../entities';
import { CronMethod } from '../handlers';
import type { AccountUseCases } from './AccountUseCases';
import { SendFlowUseCases } from './SendFlowUseCases';

// TODO: enable when this is merged: https://github.com/rustwasm/wasm-bindgen/issues/1818

describe('SendFlowUseCases', () => {
  const mockLogger = mock<Logger>();
  const mockSnapClient = mock<SnapClient>();
  const mockAccountRepository = mock<BitcoinAccountRepository>();
  const mockAccountUseCases = mock<AccountUseCases>();
  const mockSendFlowRepository = mock<SendFlowRepository>();
  const mockChain = mock<BlockchainClient>();
  const mockRatesClient = mock<AssetRatesClient>();
  const targetBlocksConfirmation = 3;
  const fallbackFeeRate = 5.0;
  const ratesRefreshInterval = 'PT1M';
  const feeRateCacheTtlMilliseconds = 60_000;
  const explorerUrl = 'http://myeplorer.com';
  const mockAccount = mock<BitcoinAccount>({
    network: 'bitcoin',
    buildTx: vi.fn(),
    sign: vi.fn(),
    id: 'acc-id',
    // TODO: enable when this is merged: https://github.com/rustwasm/wasm-bindgen/issues/1818
    /* eslint-disable @typescript-eslint/naming-convention */
    balance: { trusted_spendable: { to_sat: () => BigInt(1234) } },
    publicAddress: mock<Address>({ toString: () => 'myAddress' }),
  });
  const mockPreferences = mock<GetPreferencesResult>({
    currency: 'usd',
    locale: 'en',
  });
  const mockPsbt = mock<Psbt>({
    toString: vi.fn(),
  });

  let useCases: SendFlowUseCases;

  beforeEach(() => {
    useCases = new SendFlowUseCases(
      mockLogger,
      mockSnapClient,
      mockAccountRepository,
      mockAccountUseCases,
      mockSendFlowRepository,
      mockChain,
      mockRatesClient,
      targetBlocksConfirmation,
      fallbackFeeRate,
      ratesRefreshInterval,
      feeRateCacheTtlMilliseconds,
    );
    vi.spyOn(Address, 'from_string');
    vi.spyOn(Amount, 'from_btc');
    vi.spyOn(Amount, 'from_sat');
    vi.spyOn(Psbt, 'from_string');
  });

  describe('displayForm', () => {
    beforeEach(() => {
      mockAccountRepository.get.mockResolvedValue(mockAccount);
      mockSendFlowRepository.insertForm.mockResolvedValue('interface-id');
      mockSnapClient.getPreferences.mockResolvedValue(mockPreferences);
    });

    it('throws error if account not found', async () => {
      mockAccountRepository.get.mockResolvedValue(null);
      await expect(useCases.display('non-existent-account')).rejects.toThrow(
        'Account not found',
      );
    });

    it('returns undefined if displayInterface returns null', async () => {
      mockSnapClient.displayInterface.mockResolvedValue(null);

      const result = await useCases.display('account-id');
      expect(result).toBeUndefined();
    });

    it('displays Send form and returns PSBT when resolved', async () => {
      (Psbt.from_string as Mock).mockReturnValue(mockPsbt);
      mockSnapClient.displayInterface.mockResolvedValue('psbtBase64');

      const result = await useCases.display('account-id');

      expect(mockAccountRepository.get).toHaveBeenCalledWith('account-id');
      expect(mockSnapClient.getPreferences).toHaveBeenCalled();
      expect(mockSendFlowRepository.insertForm).toHaveBeenCalledWith({
        balance: '1234',
        currency: CurrencyUnit.Bitcoin,
        account: { id: 'acc-id', address: 'myAddress' },
        network: 'bitcoin',
        feeRate: fallbackFeeRate,
        errors: {},
        locale: 'en',
      });
      expect(mockSnapClient.displayInterface).toHaveBeenCalledWith(
        'interface-id',
      );
      await vi.waitFor(() =>
        expect(mockChain.getFeeEstimates).toHaveBeenCalled(),
      );
      expect(Psbt.from_string).toHaveBeenCalledWith('psbtBase64');
      expect(result).toStrictEqual(mockPsbt);
    });
  });

  describe('buildProbePsbt', () => {
    const balanceSats = 20_000;
    const mockFeeEstimates = mock<FeeEstimates>({ get: vi.fn() });
    const probeAccount = mock<BitcoinAccount>({
      id: 'acc-id',
      network: 'bitcoin',
      buildTx: vi.fn(),
      balance: { trusted_spendable: { to_sat: () => BigInt(balanceSats) } },
      publicAddress: mock<Address>({ toString: () => 'myAddress' }),
    });
    const probeTxBuilder = mock<TransactionBuilder>();

    beforeEach(() => {
      mockChain.getFeeEstimates.mockResolvedValue(mockFeeEstimates);
      probeAccount.buildTx.mockReturnValue(probeTxBuilder);
      probeTxBuilder.feeRate.mockReturnThis();
      probeTxBuilder.addRecipient.mockReturnThis();
      probeTxBuilder.drainWallet.mockReturnThis();
      probeTxBuilder.drainTo.mockReturnThis();
      probeTxBuilder.finish.mockReturnValue(mockPsbt);
      (Amount.from_btc as Mock).mockImplementation(
        (btc: number): { to_sat: () => bigint } => ({
          to_sat: () => BigInt(Math.round(btc * 100_000_000)),
        }),
      );
    });

    it('builds a probe PSBT with the resolved fee rate and a recipient', async () => {
      (mockFeeEstimates.get as Mock).mockReturnValue(7);

      await useCases.buildProbePsbt(
        probeAccount,
        '0.00001',
        'recipientAddress',
      );

      expect(mockChain.getFeeEstimates).toHaveBeenCalledWith('bitcoin');
      expect(mockFeeEstimates.get).toHaveBeenCalledWith(
        targetBlocksConfirmation,
      );
      expect(probeTxBuilder.feeRate).toHaveBeenCalledWith(7);
      expect(probeTxBuilder.addRecipient).toHaveBeenCalledWith(
        '1000',
        'recipientAddress',
      );
      expect(probeTxBuilder.drainWallet).not.toHaveBeenCalled();
      expect(probeTxBuilder.finish).toHaveBeenCalled();
    });

    it('adds the full balance as a recipient instead of draining', async () => {
      (mockFeeEstimates.get as Mock).mockReturnValue(7);

      await useCases.buildProbePsbt(probeAccount, '0.0002', 'recipientAddress');

      expect(probeTxBuilder.addRecipient).toHaveBeenCalledWith(
        '20000',
        'recipientAddress',
      );
      expect(probeTxBuilder.drainWallet).not.toHaveBeenCalled();
      expect(probeTxBuilder.drainTo).not.toHaveBeenCalled();
    });

    it('adds the full balance to the account address when no recipient is known', async () => {
      (mockFeeEstimates.get as Mock).mockReturnValue(7);

      await useCases.buildProbePsbt(probeAccount, '0.0002');

      expect(probeTxBuilder.addRecipient).toHaveBeenCalledWith(
        '20000',
        'myAddress',
      );
      expect(probeTxBuilder.drainWallet).not.toHaveBeenCalled();
    });

    it('uses the account address when no recipient is known', async () => {
      (mockFeeEstimates.get as Mock).mockReturnValue(7);

      await useCases.buildProbePsbt(probeAccount, '0.00001');

      expect(probeTxBuilder.addRecipient).toHaveBeenCalledWith(
        '1000',
        'myAddress',
      );
    });

    it('falls back to the configured fee rate when no estimate is available', async () => {
      (mockFeeEstimates.get as Mock).mockReturnValue(undefined);

      await useCases.buildProbePsbt(
        probeAccount,
        '0.00001',
        'recipientAddress',
      );

      expect(probeTxBuilder.feeRate).toHaveBeenCalledWith(fallbackFeeRate);
    });

    it('caches the fee rate for one minute', async () => {
      (mockFeeEstimates.get as Mock).mockReturnValue(7);
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

      try {
        await useCases.buildProbePsbt(probeAccount, '0.00001', 'recipient');
        await useCases.buildProbePsbt(probeAccount, '0.00002', 'recipient');

        expect(mockChain.getFeeEstimates).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(feeRateCacheTtlMilliseconds + 1);
        await useCases.buildProbePsbt(probeAccount, '0.00003', 'recipient');

        expect(mockChain.getFeeEstimates).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('propagates funding errors from the builder', async () => {
      (mockFeeEstimates.get as Mock).mockReturnValue(7);
      const error = new Error('Insufficient funds');
      probeTxBuilder.finish.mockImplementation(() => {
        throw error;
      });

      await expect(
        useCases.buildProbePsbt(probeAccount, '0.00001', 'recipientAddress'),
      ).rejects.toThrow(error);
    });
  });

  describe('onChangeForm', () => {
    const mockContext: SendFormContext = {
      account: { id: 'account-id', address: 'myAddress' },
      amount: '1000',
      balance: '20000',
      currency: CurrencyUnit.Bitcoin,
      drain: false,
      recipient: 'recipientAddress',
      errors: {
        recipient: mock<CodifiedError>(),
        tx: mock<CodifiedError>(),
        amount: mock<CodifiedError>(),
      },
      feeRate: 2.4,
      network: 'bitcoin',
      fee: '10',
      exchangeRate: {
        currency: 'USD',
        conversionRate: 100000,
        conversionDate: 2025,
      },
      backgroundEventId: 'backgroundEventId',
      locale: 'en',
    };
    const mockTxBuilder = mock<TransactionBuilder>({
      addRecipient: vi.fn(),
      feeRate: vi.fn(),
      drainTo: vi.fn(),
      drainWallet: vi.fn(),
      finish: vi.fn(),
    });

    beforeEach(() => {
      mockChain.getExplorerUrl.mockReturnValue(explorerUrl);
      mockAccount.buildTx.mockReturnValue(mockTxBuilder);
      mockTxBuilder.addRecipient.mockReturnThis();
      mockTxBuilder.feeRate.mockReturnThis();
      mockTxBuilder.drainTo.mockReturnThis();
      mockTxBuilder.drainWallet.mockReturnThis();
      mockTxBuilder.finish.mockReturnValue(mockPsbt);
    });

    it('throws error unrecognized event', async () => {
      await expect(
        useCases.onChangeForm(
          'interface-id',
          'randomEvent' as SendFormEvent,
          mockContext,
        ),
      ).rejects.toThrow('Unrecognized event');
    });

    it('resolves to null on Cancel', async () => {
      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.Cancel,
        mockContext,
      );
      expect(mockSnapClient.resolveInterface).toHaveBeenCalledWith(
        'interface-id',
        null,
      );
      expect(mockSnapClient.cancelBackgroundEvent).toHaveBeenCalledWith(
        mockContext.backgroundEventId,
      );
    });

    it('clears state on ClearAmount', async () => {
      const expectedContext = {
        ...mockContext,
        amount: undefined,
        drain: undefined,
        fee: undefined,
        errors: {
          ...mockContext.errors,
          amount: undefined,
          tx: undefined,
        },
      };

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.ClearAmount,
        mockContext,
      );
      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expectedContext,
      );
    });

    it('clears state on ClearRecipient', async () => {
      const expectedContext = {
        ...mockContext,
        recipient: undefined,
        fee: undefined,
        errors: {
          ...mockContext.errors,
          tx: undefined,
          recipient: undefined,
        },
      };

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.ClearRecipient,
        mockContext,
      );
      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expectedContext,
      );
    });

    it('throws error on Review if amount or recipient are not defined', async () => {
      await expect(
        useCases.onChangeForm('interface-id', SendFormEvent.Confirm, {
          ...mockContext,
          recipient: undefined,
        }),
      ).rejects.toThrow('Inconsistent Send form context');

      await expect(
        useCases.onChangeForm('interface-id', SendFormEvent.Confirm, {
          ...mockContext,
          amount: undefined,
        }),
      ).rejects.toThrow('Inconsistent Send form context');
    });

    it('updates interface to the drain transaction review on Confirm', async () => {
      mockAccountRepository.get.mockResolvedValue(mockAccount);
      mockPsbt.toString.mockReturnValue('psbtBase64');
      const expectedReviewContext: ReviewTransactionContext = {
        from: mockContext.account.address,
        explorerUrl,
        network: mockContext.network,
        amount: '1000',
        recipient: 'recipientAddress',
        exchangeRate: mockContext.exchangeRate,
        currency: mockContext.currency,
        sendForm: { ...mockContext, drain: true },
        locale: 'en',
        psbt: 'psbtBase64',
      };

      await useCases.onChangeForm('interface-id', SendFormEvent.Confirm, {
        ...mockContext,
        drain: true,
      });

      expect(mockAccountRepository.get).toHaveBeenCalledWith('account-id');
      expect(mockAccount.buildTx).toHaveBeenCalled();
      expect(mockTxBuilder.feeRate).toHaveBeenCalledWith(mockContext.feeRate);
      expect(mockTxBuilder.drainWallet).toHaveBeenCalled();
      expect(mockTxBuilder.drainTo).toHaveBeenCalledWith(mockContext.recipient);
      expect(mockSendFlowRepository.updateReview).toHaveBeenCalledWith(
        'interface-id',
        expectedReviewContext,
      );
    });

    it('updates interface to the transaction review on Confirm', async () => {
      mockAccountRepository.get.mockResolvedValue(mockAccount);
      mockPsbt.toString.mockReturnValue('psbtBase64');
      const expectedReviewContext: ReviewTransactionContext = {
        from: mockContext.account.address,
        explorerUrl,
        network: mockContext.network,
        amount: '1000',
        recipient: 'recipientAddress',
        exchangeRate: mockContext.exchangeRate,
        currency: mockContext.currency,
        sendForm: mockContext,
        locale: 'en',
        psbt: 'psbtBase64',
      };

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.Confirm,
        mockContext,
      );

      expect(mockAccountRepository.get).toHaveBeenCalledWith('account-id');
      expect(mockAccount.buildTx).toHaveBeenCalled();
      expect(mockTxBuilder.feeRate).toHaveBeenCalledWith(mockContext.feeRate);
      expect(mockTxBuilder.addRecipient).toHaveBeenCalledWith(
        mockContext.amount,
        mockContext.recipient,
      );
      expect(mockSendFlowRepository.updateReview).toHaveBeenCalledWith(
        'interface-id',
        expectedReviewContext,
      );
    });

    it('falls back to updateForm with tx error when builder.finish throws on Confirm', async () => {
      const buildError = new Error('Insufficient funds');
      mockAccountRepository.get.mockResolvedValue(mockAccount);
      mockTxBuilder.finish.mockImplementation(() => {
        throw buildError;
      });

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.Confirm,
        mockContext,
      );

      expect(mockSnapClient.emitTrackingError).toHaveBeenCalledWith(buildError);
      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expect.objectContaining({
          errors: expect.objectContaining({
            tx: buildError,
          }),
        }),
      );
    });

    it('clears state and set drain to true on SetMax', async () => {
      // avoid computing the fee in this test
      const testContext = {
        ...mockContext,
        recipient: undefined,
      };
      mockSendFlowRepository.getContext.mockResolvedValueOnce(testContext);

      const expectedContext = {
        ...testContext,
        drain: true,
        amount: mockContext.balance,
        fee: undefined,
        errors: {
          ...mockContext.errors,
          tx: undefined,
          amount: undefined,
        },
      };

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.Max,
        testContext,
      );
      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expectedContext,
      );
    });

    it('sets recipient on Recipient event', async () => {
      (Address.from_string as Mock).mockReturnValue({
        toString: () => 'newAddressValidated',
      });

      // avoid computing the fee in this test
      const testContext = {
        ...mockContext,
        amount: undefined,
      };

      const expectedContext = {
        ...testContext,
        recipient: 'newAddressValidated',
        errors: {
          ...mockContext.errors,
          tx: undefined,
          recipient: undefined,
        },
      };

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.Recipient,
        testContext,
        'newAddress',
      );

      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expectedContext,
      );
    });

    it('sets amount on Amount event', async () => {
      (Amount.from_btc as Mock).mockReturnValue({
        to_sat: () => BigInt('1111'), // Use different amount than state to verify that we get the result from the toString of the bigint
      });

      const testContext = {
        ...mockContext,
        recipient: undefined, // avoid computing the fee in this test
      };

      const expectedContext = {
        ...testContext,
        drain: undefined,
        fee: undefined,
        amount: '1111',
        errors: {
          ...mockContext.errors,
          tx: undefined,
          amount: undefined,
        },
      };

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.Amount,
        testContext,
        '21000',
      );

      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expectedContext,
      );
    });

    it('populate errors successfully', async () => {
      const mockError = mock<CodifiedError>({
        code: 18,
        message: 'base58 error',
      });
      (Address.from_string as Mock).mockImplementation(() => {
        throw mockError as unknown as Error;
      });

      const testContext = {
        ...mockContext,
        amount: undefined, // avoid computing the fee in this test
      };

      const expectedContext = {
        ...testContext,
        errors: {
          ...testContext.errors,
          tx: undefined,
          recipient: mockError,
        },
      };

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.Recipient,
        testContext,
        'notAnAddress',
      );

      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expectedContext,
      );
    });

    it('populates amount errors when the amount cannot be parsed', async () => {
      const amountError = new Error('invalid amount');
      (Amount.from_btc as Mock).mockImplementation(() => {
        throw amountError;
      });
      const testContext = { ...mockContext, recipient: undefined };

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.Amount,
        testContext,
        'not-a-number',
      );

      expect(mockLogger.error).toHaveBeenCalledWith(
        'Invalid amount. Error: %s',
        amountError.message,
      );
      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expect.objectContaining({
          errors: expect.objectContaining({ amount: amountError }),
        }),
      );
    });

    it('throws when the account is removed while confirming', async () => {
      mockAccountRepository.get.mockResolvedValue(null);

      await expect(
        useCases.onChangeForm(
          'interface-id',
          SendFormEvent.Confirm,
          mockContext,
        ),
      ).rejects.toThrow('Account removed while confirming send flow');
    });

    it('populates tx errors when the fee cannot be computed', async () => {
      const buildError = new Error('Insufficient funds');
      mockAccountRepository.get.mockResolvedValue(mockAccount);
      mockTxBuilder.finish.mockImplementation(() => {
        throw buildError;
      });

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.Amount,
        mockContext,
        '2000',
      );

      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to build PSBT. Error: %s',
        buildError.message,
      );
      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expect.objectContaining({
          errors: expect.objectContaining({ tx: buildError }),
        }),
      );
    });

    it('sets amount on Amount: switched currencies', async () => {
      (Amount.from_sat as Mock).mockReturnValue({
        to_sat: () => BigInt('22222'),
      });

      const testContext = {
        ...mockContext,
        currency: CurrencyUnit.Fiat,
        exchangeRate: {
          currency: 'usd',
          conversionRate: 11000,
          conversionDate: 2025,
        },
        recipient: undefined, // avoid computing the fee in this test
      };

      const expectedContext = {
        ...testContext,
        drain: undefined,
        fee: undefined,
        amount: '22222',
        errors: {
          ...mockContext.errors,
          tx: undefined,
          amount: undefined,
        },
      };

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.Amount,
        testContext,
        '100',
      );

      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expectedContext,
      );
    });

    it('computes the fee when amount and recipient are filled: drain', async () => {
      mockPsbt.fee.mockReturnValue({
        to_sat: () => BigInt(10),
      } as unknown as Amount);
      mockAccountRepository.get.mockResolvedValue(mockAccount);

      const expectedContext = {
        ...mockContext,
        drain: true,
        fee: '10',
        amount: String(20000 - 10),
        errors: expect.anything(),
      };

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.Max,
        mockContext,
      );

      expect(mockAccountRepository.get).toHaveBeenCalledWith('account-id');
      expect(mockTxBuilder.feeRate).toHaveBeenCalledWith(
        expectedContext.feeRate,
      );
      expect(mockTxBuilder.drainWallet).toHaveBeenCalled();
      expect(mockTxBuilder.drainTo).toHaveBeenCalledWith('recipientAddress');
      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expectedContext,
      );
    });

    it('computes the fee when amount and recipient are filled', async () => {
      (Address.from_string as Mock).mockReturnValue({
        toString: () => 'newAddressValidated',
      });
      mockPsbt.fee.mockReturnValue({
        to_sat: () => BigInt(10),
      } as unknown as Amount);
      mockAccountRepository.get.mockResolvedValue(mockAccount);

      const expectedContext = {
        ...mockContext,
        fee: '10',
        recipient: 'newAddressValidated',
      };

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.Recipient,
        mockContext,
      );

      expect(mockAccountRepository.get).toHaveBeenCalled();
      expect(mockTxBuilder.feeRate).toHaveBeenCalled();
      expect(mockTxBuilder.addRecipient).toHaveBeenCalledWith(
        mockContext.amount,
        'newAddressValidated',
      );
      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expectedContext,
      );
    });

    it('returns undefined on SwitchCurrency when no exchangeRate', async () => {
      const contextNoRate = { ...mockContext, exchangeRate: undefined };

      const result = await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.SwitchCurrency,
        contextNoRate,
      );

      expect(result).toBeUndefined();
      expect(mockSendFlowRepository.updateForm).not.toHaveBeenCalled();
    });

    it('switches currency from Bitcoin to Fiat on SwitchCurrency', async () => {
      const contextWithRate = {
        ...mockContext,
        exchangeRate: {
          currency: 'USD',
          conversionRate: 50000,
          conversionDate: 2025,
        },
      };

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.SwitchCurrency,
        contextWithRate,
      );

      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expect.objectContaining({ currency: CurrencyUnit.Fiat }),
      );
    });

    it('switches currency from Fiat to Bitcoin on SwitchCurrency', async () => {
      const contextFiat = {
        ...mockContext,
        currency: CurrencyUnit.Fiat,
        exchangeRate: {
          currency: 'USD',
          conversionRate: 50000,
          conversionDate: 2025,
        },
      };

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.SwitchCurrency,
        contextFiat,
      );

      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expect.objectContaining({ currency: CurrencyUnit.Bitcoin }),
      );
    });

    it('sets account from state on Account', async () => {
      const accountId = 'myAccount2';
      mockAccount.publicAddress.toString = () => 'myAddress2';
      mockAccountRepository.get.mockResolvedValue({
        ...mockAccount,
        id: accountId,
      });

      const expectedContext = {
        account: { id: accountId, address: 'myAddress2' },
        balance: '1234',
        errors: {},
        currency: CurrencyUnit.Bitcoin,
        network: 'bitcoin',
        feeRate: 2.4,
        locale: 'en',
      };

      await useCases.onChangeForm(
        'interface-id',
        SendFormEvent.Account,
        mockContext,
        {
          accountId,
          addresses: [],
        },
      );

      expect(mockAccountRepository.get).toHaveBeenCalledWith(accountId);
      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expectedContext,
      );
    });
  });

  describe('onChangeReview', () => {
    const mockContext: ReviewTransactionContext = {
      from: 'myAddress',
      explorerUrl,
      network: 'bitcoin',
      amount: '10000',
      currency: CurrencyUnit.Bitcoin,
      recipient: 'recipientAddress',
      sendForm: {
        network: 'bitcoin',
      } as SendFormContext,
      locale: 'en',
      psbt: 'psbt',
    };

    it('throws error unrecognized event', async () => {
      await expect(
        useCases.onChangeReview(
          'interface-id',
          'randomEvent' as ReviewTransactionEvent,
          mockContext,
        ),
      ).rejects.toThrow('Unrecognized event');
    });

    it('resolves to null on HeaderBack if missing send form in context', async () => {
      await useCases.onChangeReview(
        'interface-id',
        ReviewTransactionEvent.HeaderBack,
        { ...mockContext, sendForm: undefined },
      );
      expect(mockSnapClient.resolveInterface).toHaveBeenCalledWith(
        'interface-id',
        null,
      );
    });

    it('reverts interface back to send form if present in context', async () => {
      const id = 'interface-id';
      mockSnapClient.getPreferences.mockResolvedValue(mockPreferences);

      await useCases.onChangeReview(
        id,
        ReviewTransactionEvent.HeaderBack,
        mockContext,
      );
      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        id,
        mockContext.sendForm,
      );
      expect(mockChain.getFeeEstimates).toHaveBeenCalledWith(
        mockContext.network,
      );
    });

    it('resolves to the transaction request on Send', async () => {
      await useCases.onChangeReview(
        'interface-id',
        ReviewTransactionEvent.Send,
        mockContext,
      );

      expect(mockSnapClient.resolveInterface).toHaveBeenCalledWith(
        'interface-id',
        mockContext.psbt,
      );
    });
  });

  describe('refreshRates', () => {
    const mockFeeEstimates = mock<FeeEstimates>({ get: vi.fn() });
    const mockContext: SendFormContext = {
      account: { id: 'account-id', address: 'myAddress' },
      balance: '20000',
      currency: CurrencyUnit.Bitcoin,
      recipient: 'recipientAddress',
      errors: {},
      network: 'bitcoin',
      feeRate: fallbackFeeRate,
      locale: 'en',
    };
    const mockExchangeRates = {
      price: 200000,
    };
    const mockFeeRate = 4.4;

    beforeEach(() => {
      mockSendFlowRepository.getContext.mockResolvedValue(mockContext);
      mockChain.getFeeEstimates.mockResolvedValue(mockFeeEstimates);
      mockRatesClient.spotPrices.mockResolvedValue(
        mockExchangeRates as SpotPrice,
      );
      mockSnapClient.scheduleBackgroundEvent.mockResolvedValue('event-id');
      mockSnapClient.getPreferences.mockResolvedValue(mockPreferences);
    });

    it('schedules next event if fetching rates fail', async () => {
      const error = new Error('getFeeEstimates');
      mockChain.getFeeEstimates.mockRejectedValueOnce(error);

      await useCases.refresh('interface-id');

      expect(mockSnapClient.emitTrackingError).toHaveBeenCalledWith(error);
      expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalled();
      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        {
          ...mockContext,
          network: 'bitcoin',
          backgroundEventId: 'event-id',
        },
      );
    });

    it('sets fee and exchange rates successfully', async () => {
      (mockFeeEstimates.get as Mock).mockReturnValue(mockFeeRate);

      await useCases.refresh('interface-id');

      expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalledWith({
        duration: ratesRefreshInterval,
        method: CronMethod.RefreshRates,
        params: { interfaceId: 'interface-id' },
      });
      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        {
          ...mockContext,
          backgroundEventId: 'event-id',
          exchangeRate: {
            conversionRate: mockExchangeRates.price,
            conversionDate: expect.any(Number),
            currency: 'USD',
          },
          feeRate: mockFeeRate,
        },
      );
    });

    it('uses fallback fee rate when the estimate is zero', async () => {
      (mockFeeEstimates.get as Mock).mockReturnValue(0);

      await useCases.refresh('interface-id');

      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expect.objectContaining({ feeRate: fallbackFeeRate }),
      );
    });

    it('clamps a fractional estimate below 1 sat/vB instead of using zero', async () => {
      (mockFeeEstimates.get as Mock).mockReturnValue(0.285);

      await useCases.refresh('interface-id');

      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        expect.objectContaining({ feeRate: 1 }),
      );
    });

    it('does not set exchange rate if network is not bitcoin', async () => {
      (mockFeeEstimates.get as Mock).mockReturnValue(mockFeeRate);
      mockSendFlowRepository.getContext.mockResolvedValueOnce({
        ...mockContext,
        network: 'notBitcoin' as Network,
      });

      await useCases.refresh('interface-id');

      expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalled();
      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        {
          ...mockContext,
          backgroundEventId: 'event-id',
          network: 'notBitcoin',
          feeRate: mockFeeRate,
        },
      );
    });

    it('does not set exchange rate if currency is not supported', async () => {
      (mockFeeEstimates.get as Mock).mockReturnValue(mockFeeRate);
      mockSnapClient.getPreferences.mockResolvedValue({
        ...mockPreferences,
        currency: 'unknown',
      });
      const error = new Error('spotPrices failed');
      mockRatesClient.spotPrices.mockRejectedValue(error);

      await useCases.refresh('interface-id');

      expect(mockSnapClient.emitTrackingError).toHaveBeenCalledWith(error);
      expect(mockSnapClient.scheduleBackgroundEvent).toHaveBeenCalled();
      expect(mockSendFlowRepository.updateForm).toHaveBeenCalledWith(
        'interface-id',
        {
          ...mockContext,
          backgroundEventId: 'event-id',
          feeRate: mockFeeRate,
        },
      );
    });

    it('propagates error if scheduleBackgroundEvent fails', async () => {
      const error = new Error('scheduleBackgroundEvent failed');
      mockSnapClient.scheduleBackgroundEvent.mockRejectedValue(error);

      await expect(useCases.refresh('interface-id')).rejects.toThrow(error);
    });

    it('returns undefined when context is not found', async () => {
      const error = new Error('Missing context');
      mockSendFlowRepository.getContext.mockRejectedValue(error);

      const result = await useCases.refresh('interface-id');

      expect(mockSnapClient.emitTrackingError).toHaveBeenCalledWith(error);
      expect(result).toBeUndefined();
    });
  });

  describe('confirmSendFlow', () => {
    const mockTxBuilder = mock<TransactionBuilder>();
    const mockTemplatePsbt = mock<Psbt>({
      toString: vi.fn().mockReturnValue('template-psbt-base64'),
    });
    const mockSignedPsbt = mock<Psbt>({
      toString: vi.fn().mockReturnValue('signed-psbt-base64'),
    });
    const mockTransaction = mock<Transaction>();
    const mockAmount = mock<Amount>();
    const toAddress = 'bc1qux9xtsj6mr4un7yg9kgd7tv8kndvlhv2gv5yc8';
    const amount = '0.0001';
    const mockFeeEstimates = mock<FeeEstimates>();

    beforeEach(() => {
      mockAccount.buildTx.mockReturnValue(mockTxBuilder);
      mockAccount.extractTransaction.mockReturnValue(mockTransaction);
      mockAmount.to_sat.mockReturnValue(BigInt(10000));
      (Amount.from_btc as Mock).mockReturnValue(mockAmount);
      mockTxBuilder.feeRate.mockReturnThis();
      mockTxBuilder.addRecipient.mockReturnThis();
      mockTxBuilder.drainWallet.mockReturnThis();
      mockTxBuilder.drainTo.mockReturnThis();
      mockTxBuilder.finish.mockReturnValue(mockTemplatePsbt);
      mockSnapClient.getPreferences.mockResolvedValue(mockPreferences);
      mockFeeEstimates.get.mockReturnValue(2.5);
      mockChain.getFeeEstimates.mockResolvedValue(mockFeeEstimates);
      mockChain.getExplorerUrl.mockReturnValue(explorerUrl);
      mockSendFlowRepository.insertConfirmSendForm.mockResolvedValue(
        'interface-id',
      );
      mockSnapClient.displayUserPrompt.mockResolvedValue(true);
      mockAccountUseCases.signPsbt.mockResolvedValue({
        psbt: mockSignedPsbt,
      } as any);
      (Psbt.from_string as Mock).mockReturnValue(mockSignedPsbt);
      mockRatesClient.spotPrices.mockResolvedValue({
        price: { value: 50000, currency: 'usd' },
      } as any);
    });

    it('builds and confirms a regular send transaction', async () => {
      const result = await useCases.confirmSendFlow(
        mockAccount,
        amount,
        toAddress,
      );

      expect(Amount.from_btc).toHaveBeenCalledWith(Number(amount));
      expect(mockAccount.buildTx).toHaveBeenCalled();
      expect(mockTxBuilder.feeRate).toHaveBeenCalledWith(2.5);
      expect(mockTxBuilder.addRecipient).toHaveBeenCalledWith(
        '10000',
        toAddress,
      );
      expect(mockTxBuilder.finish).toHaveBeenCalled();
      expect(mockSendFlowRepository.insertConfirmSendForm).toHaveBeenCalled();
      expect(mockSnapClient.displayUserPrompt).toHaveBeenCalledWith(
        'interface-id',
      );
      expect(mockAccountUseCases.signPsbt).toHaveBeenCalledWith(
        mockAccount.id,
        mockTemplatePsbt,
        'metamask',
        { fill: false, broadcast: true },
        2.5,
      );
      expect(mockAccount.extractTransaction).toHaveBeenCalledWith(
        mockSignedPsbt,
      );
      expect(result).toBe(mockTransaction);
    });

    it('marks the recipient as isMine when the address belongs to the account', async () => {
      const recipientScript = {} as any;
      (Address.from_string as Mock).mockReturnValue({
        script_pubkey: recipientScript,
      });
      mockAccount.isMine.mockReturnValue(true);

      await useCases.confirmSendFlow(mockAccount, amount, toAddress);

      expect(Address.from_string).toHaveBeenCalledWith(
        toAddress,
        mockAccount.network,
      );
      expect(mockAccount.isMine).toHaveBeenCalledWith(recipientScript);
      expect(mockSendFlowRepository.insertConfirmSendForm).toHaveBeenCalledWith(
        expect.objectContaining({ isMine: true }),
      );
    });

    it('defaults isMine to false when the recipient address fails to parse', async () => {
      const error = new Error('Invalid address');
      (Address.from_string as Mock).mockImplementation(() => {
        throw error;
      });

      await useCases.confirmSendFlow(mockAccount, amount, toAddress);

      expect(mockSnapClient.emitTrackingError).toHaveBeenCalledWith(error);
      expect(mockSendFlowRepository.insertConfirmSendForm).toHaveBeenCalledWith(
        expect.objectContaining({ isMine: false }),
      );
    });

    it('builds a drain transaction when amount equals balance', async () => {
      const balanceAmount = mock<Amount>();
      balanceAmount.to_sat.mockReturnValue(BigInt(10000));
      mockAccount.balance = {
        trusted_spendable: balanceAmount,
      } as any;

      await useCases.confirmSendFlow(mockAccount, amount, toAddress);

      expect(mockTxBuilder.drainWallet).toHaveBeenCalled();
      expect(mockTxBuilder.drainTo).toHaveBeenCalledWith(toAddress);
      expect(mockTxBuilder.addRecipient).not.toHaveBeenCalled();
    });

    it('uses fallback fee rate when fee estimates are not available', async () => {
      const emptyFeeEstimates = mock<FeeEstimates>();
      emptyFeeEstimates.get.mockReturnValue(undefined);
      mockChain.getFeeEstimates.mockResolvedValue(emptyFeeEstimates);

      await useCases.confirmSendFlow(mockAccount, amount, toAddress);

      expect(mockTxBuilder.feeRate).toHaveBeenCalledWith(fallbackFeeRate);
    });

    it('uses fallback fee rate when the fee estimate is zero', async () => {
      const zeroFeeEstimates = mock<FeeEstimates>();
      zeroFeeEstimates.get.mockReturnValue(0);
      mockChain.getFeeEstimates.mockResolvedValue(zeroFeeEstimates);

      await useCases.confirmSendFlow(mockAccount, amount, toAddress);

      expect(mockTxBuilder.feeRate).toHaveBeenCalledWith(fallbackFeeRate);
    });

    it('never builds a zero-fee transaction for a fractional estimate below 1 sat/vB', async () => {
      const fractionalFeeEstimates = mock<FeeEstimates>();
      fractionalFeeEstimates.get.mockReturnValue(0.285);
      mockChain.getFeeEstimates.mockResolvedValue(fractionalFeeEstimates);

      await useCases.confirmSendFlow(mockAccount, amount, toAddress);

      expect(mockTxBuilder.feeRate).toHaveBeenCalledWith(1);
      expect(mockTxBuilder.feeRate).not.toHaveBeenCalledWith(0);
    });

    it('throws error when user cancels confirmation', async () => {
      mockSnapClient.displayUserPrompt.mockResolvedValue(false);

      await expect(
        useCases.confirmSendFlow(mockAccount, amount, toAddress),
      ).rejects.toThrow('User canceled the confirmation');
    });

    it('tracks Transaction Added, Approved and Rejected with the metamask origin', async () => {
      await useCases.confirmSendFlow(mockAccount, amount, toAddress);

      expect(mockSnapClient.trackTransactionAdded).toHaveBeenCalledWith(
        mockAccount,
        'metamask',
        TransactionType.Send,
      );
      expect(mockSnapClient.trackTransactionApproved).toHaveBeenCalledWith(
        mockAccount,
        'metamask',
        TransactionType.Send,
      );
      expect(mockSnapClient.trackTransactionRejected).not.toHaveBeenCalled();
    });

    it('tracks Transaction Rejected when the user cancels', async () => {
      mockSnapClient.displayUserPrompt.mockResolvedValue(false);

      await expect(
        useCases.confirmSendFlow(mockAccount, amount, toAddress),
      ).rejects.toThrow('User canceled the confirmation');

      expect(mockSnapClient.trackTransactionRejected).toHaveBeenCalledWith(
        mockAccount,
        'metamask',
        TransactionType.Send,
      );
      expect(mockSnapClient.trackTransactionApproved).not.toHaveBeenCalled();
    });

    it('throws error when buildTx fails', async () => {
      const buildError = new Error('Failed to build transaction');
      mockAccount.buildTx.mockImplementation(() => {
        throw buildError;
      });

      await expect(
        useCases.confirmSendFlow(mockAccount, amount, toAddress),
      ).rejects.toThrow(buildError);
    });

    it('throws error when finish fails', async () => {
      const finishError = new Error('Insufficient funds');
      mockTxBuilder.finish.mockImplementation(() => {
        throw finishError;
      });

      await expect(
        useCases.confirmSendFlow(mockAccount, amount, toAddress),
      ).rejects.toThrow(finishError);
    });

    it('throws error when signPsbt fails', async () => {
      const signError = new Error('Failed to sign PSBT');
      mockAccountUseCases.signPsbt.mockRejectedValue(signError);

      await expect(
        useCases.confirmSendFlow(mockAccount, amount, toAddress),
      ).rejects.toThrow(signError);
    });

    it('throws error when extractTransaction fails', async () => {
      const extractError = new Error('Failed to extract transaction');
      mockAccount.extractTransaction.mockImplementation(() => {
        throw extractError;
      });

      await expect(
        useCases.confirmSendFlow(mockAccount, amount, toAddress),
      ).rejects.toThrow(extractError);
    });

    it('includes exchange rate in context when available', async () => {
      await useCases.confirmSendFlow(mockAccount, amount, toAddress);

      expect(mockRatesClient.spotPrices).toHaveBeenCalledWith('usd');
      expect(mockSendFlowRepository.insertConfirmSendForm).toHaveBeenCalledWith(
        expect.objectContaining({
          exchangeRate: expect.objectContaining({
            conversionRate: { value: 50000, currency: 'usd' },
            currency: 'USD',
          }),
          currency: CurrencyUnit.Bitcoin,
        }),
      );
    });

    it('handles missing exchange rate gracefully', async () => {
      mockRatesClient.spotPrices.mockResolvedValue({
        price: undefined,
      } as any);

      await useCases.confirmSendFlow(mockAccount, amount, toAddress);

      expect(mockSendFlowRepository.insertConfirmSendForm).toHaveBeenCalledWith(
        expect.objectContaining({
          exchangeRate: undefined,
        }),
      );
    });
  });
});
