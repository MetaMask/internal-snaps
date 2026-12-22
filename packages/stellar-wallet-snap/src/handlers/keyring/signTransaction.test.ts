import { TransactionType } from '@metamask/keyring-api';
import { FailurePhase } from '@metamask/snap-networks-utils';
import { Keypair, Networks } from '@stellar/stellar-sdk';

import { KnownCaip2ChainId } from '../../api';
import { AccountService } from '../../services/account';
import { generateStellarKeyringAccount } from '../../services/account/__mocks__/account.fixtures';
import { AccountNotFoundException } from '../../services/account/exceptions';
import { mockOnChainAccountService } from '../../services/on-chain-account/__mocks__/onChainAccount.fixtures';
import type { Transaction } from '../../services/transaction';
import { Transaction as WrappedTransaction } from '../../services/transaction';
import { buildMockClassicTransaction } from '../../services/transaction/__mocks__/transaction.fixtures';
import { WalletService } from '../../services/wallet';
import { getTestWallet } from '../../services/wallet/__mocks__/wallet.fixtures';
import type { ConfirmationUXController } from '../../ui/confirmation/controller';
import * as ErrorsUtils from '../../utils/errors';
import { HttpException } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { AccountResolver } from '../accountResolver';
import { MultichainMethod } from './api';
import type { SignTransactionRequest } from './api';
import { Sep43ErrorCode } from './exceptions';
import { SignTransactionHandler } from './signTransaction';

describe('SignTransactionHandler', () => {
  /**
   * Builds a {@link SignTransactionHandler} with mocked services + account/wallet
   * resolution, plus a stubbed `ConfirmationUXController`.
   *
   * @returns Handler instance and the test doubles needed by each spec.
   */
  function setupHandler() {
    const wallet = getTestWallet();
    const mockAccount = generateStellarKeyringAccount(
      globalThis.crypto.randomUUID(),
      wallet.address,
      'entropy-source-1',
      0,
    );

    const { accountService, onChainAccountService, walletService } =
      mockOnChainAccountService();
    const accountResolver = new AccountResolver({
      accountService,
      onChainAccountService,
      walletService,
    });

    vi.spyOn(AccountService.prototype, 'resolveAccount').mockResolvedValue({
      account: mockAccount,
    });

    vi.spyOn(WalletService.prototype, 'resolveWallet').mockResolvedValue(
      wallet,
    );

    const renderConfirmationDialog = vi.fn();
    const confirmationUIController = {
      renderConfirmationDialog,
    } as Pick<
      ConfirmationUXController,
      'renderConfirmationDialog'
    > as unknown as ConfirmationUXController;

    const trackTransactionAddedSpy = vi.fn().mockResolvedValue(undefined);
    const trackTransactionRejectedSpy = vi.fn().mockResolvedValue(undefined);
    const trackTransactionApprovedSpy = vi.fn().mockResolvedValue(undefined);

    const handler = new SignTransactionHandler({
      logger,
      accountResolver,
      confirmationUIController,
      analyticsService: {
        trackTransactionAdded: trackTransactionAddedSpy,
        trackTransactionRejected: trackTransactionRejectedSpy,
        trackTransactionApproved: trackTransactionApprovedSpy,
      } as never,
    });

    return {
      handler,
      mockAccount,
      wallet,
      renderConfirmationDialog,
      trackTransactionAddedSpy,
      trackTransactionApprovedSpy,
      trackTransactionRejectedSpy,
    };
  }

  /**
   * Builds a mainnet payment transaction whose source is the wallet.
   *
   * @param walletAddress - Wallet's Stellar public key (`G…`).
   * @returns Mock transaction built with `Networks.PUBLIC`.
   */
  function buildMainnetPaymentFromWallet(walletAddress: string): Transaction {
    return buildMockClassicTransaction(
      [
        {
          type: 'payment',
          params: {
            destination: Keypair.random().publicKey(),
            asset: 'native',
            amount: '1',
          },
        },
      ],
      {
        networkPassphrase: Networks.PUBLIC,
        source: { accountId: walletAddress, sequence: '1' },
      },
    );
  }

  const buildRequest = (
    accountId: string,
    xdr: string,
    overrides: Partial<SignTransactionRequest['request']['params']> = {},
  ): SignTransactionRequest => ({
    id: '22222222-2222-4222-8222-222222222222',
    origin: 'https://example.com',
    scope: KnownCaip2ChainId.Mainnet,
    account: accountId,
    request: {
      method: MultichainMethod.SignTransaction,
      params: { xdr, ...overrides },
    },
  });

  it('returns signedTxXdr and signerAddress on confirm', async () => {
    const { handler, mockAccount, wallet, renderConfirmationDialog } =
      setupHandler();

    const transaction = buildMainnetPaymentFromWallet(wallet.address);
    const xdr = transaction.getRaw().toXdr();
    const signSpy = vi.spyOn(wallet, 'signTransaction');
    renderConfirmationDialog.mockResolvedValue(true);

    const result = await handler.handle(buildRequest(mockAccount.id, xdr));
    const signedTransaction = signSpy.mock.calls[0]?.[0] as Transaction;

    expect(signSpy).toHaveBeenCalledTimes(1);
    expect(renderConfirmationDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        renderOptions: {
          loadPrice: true,
          securityScanning: true,
          remoteSimulation: true,
        },
        securityScanRequest: {
          accountAddress: mockAccount.address,
          transaction: expect.any(String),
        },
      }),
    );
    expect(result).toStrictEqual({
      signedTxXdr: signedTransaction.getRaw().toXdr(),
      signerAddress: wallet.address,
    });
  });

  it('returns error -4 when user rejects', async () => {
    const { handler, mockAccount, wallet, renderConfirmationDialog } =
      setupHandler();

    const transaction = buildMainnetPaymentFromWallet(wallet.address);
    const xdr = transaction.getRaw().toXdr();
    const signSpy = vi.spyOn(wallet, 'signTransaction');
    renderConfirmationDialog.mockResolvedValue(false);

    const result = await handler.handle(buildRequest(mockAccount.id, xdr));

    expect(signSpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      signedTxXdr: '',
      signerAddress: wallet.address,
      error: { code: Sep43ErrorCode.UserRejected },
    });

    const { error } = result as {
      error: { data?: Record<string, unknown> };
    };
    expect(error.data).toStrictEqual({
      failurePhase: FailurePhase.Confirmation,
      errorCode: 'user_rejected',
    });
  });

  it('signs when the confirmation resolves with a confirmed object', async () => {
    const { handler, mockAccount, wallet, renderConfirmationDialog } =
      setupHandler();

    const transaction = buildMainnetPaymentFromWallet(wallet.address);
    const xdr = transaction.getRaw().toXdr();
    const signSpy = vi.spyOn(wallet, 'signTransaction');
    renderConfirmationDialog.mockResolvedValue({
      confirmed: true,
      context: {},
    });

    const result = await handler.handle(buildRequest(mockAccount.id, xdr));

    expect(signSpy).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ signerAddress: wallet.address });
    expect(result).not.toHaveProperty('error');
  });

  it('rejects when the confirmation resolves with an object that is not confirmed', async () => {
    const { handler, mockAccount, wallet, renderConfirmationDialog } =
      setupHandler();

    const transaction = buildMainnetPaymentFromWallet(wallet.address);
    const xdr = transaction.getRaw().toXdr();
    const signSpy = vi.spyOn(wallet, 'signTransaction');
    renderConfirmationDialog.mockResolvedValue({
      confirmed: false,
      context: {},
    });

    const result = await handler.handle(buildRequest(mockAccount.id, xdr));

    expect(signSpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      error: { code: Sep43ErrorCode.UserRejected },
    });
  });

  it('returns error -3 when XDR is invalid', async () => {
    const { handler, mockAccount, renderConfirmationDialog } = setupHandler();

    const result = await handler.handle(
      buildRequest(mockAccount.id, 'not-an-xdr'),
    );

    expect(result).toMatchObject({
      error: { code: Sep43ErrorCode.InvalidRequest },
    });

    const { error } = result as {
      error: { data?: Record<string, unknown> };
    };
    expect(error.data).toStrictEqual({
      failurePhase: FailurePhase.Validation,
    });
    expect(renderConfirmationDialog).not.toHaveBeenCalled();
  });

  it('returns error -3 when the transaction scope does not match the request scope', async () => {
    const { handler, mockAccount, wallet, renderConfirmationDialog } =
      setupHandler();

    // Build a TESTNET transaction but request signing on MAINNET scope.
    const testnetTx = buildMockClassicTransaction(
      [
        {
          type: 'payment',
          params: {
            destination: Keypair.random().publicKey(),
            asset: 'native',
            amount: '1',
          },
        },
      ],
      {
        networkPassphrase: Networks.TESTNET,
        source: { accountId: wallet.address, sequence: '1' },
      },
    );
    const fromXdrSpy = vi
      .spyOn(WrappedTransaction, 'fromXdr')
      .mockReturnValue(testnetTx);

    const result = await handler.handle(buildRequest(mockAccount.id, 'AAAA'));

    expect(result).toMatchObject({
      error: { code: Sep43ErrorCode.InvalidRequest },
    });

    const { error } = result as {
      error: { data?: Record<string, unknown> };
    };
    expect(error.data).toStrictEqual({
      failurePhase: FailurePhase.Validation,
    });
    expect(renderConfirmationDialog).not.toHaveBeenCalled();
    fromXdrSpy.mockRestore();
  });

  it('returns error -3 when scope is testnet', async () => {
    const { handler, mockAccount, renderConfirmationDialog } = setupHandler();

    const result = await handler.handle({
      ...buildRequest(mockAccount.id, 'AAAA'),
      scope: KnownCaip2ChainId.Testnet,
    });

    expect(result).toMatchObject({
      error: { code: Sep43ErrorCode.InvalidRequest },
    });
    expect(renderConfirmationDialog).not.toHaveBeenCalled();
  });

  it('returns error -3 when opts.networkPassphrase is not the mainnet passphrase', async () => {
    const { handler, mockAccount, renderConfirmationDialog } = setupHandler();

    const result = await handler.handle(
      buildRequest(mockAccount.id, 'AAAA', {
        opts: { networkPassphrase: Networks.TESTNET },
      }),
    );

    expect(result).toMatchObject({
      error: { code: Sep43ErrorCode.InvalidRequest },
    });
    expect(renderConfirmationDialog).not.toHaveBeenCalled();
  });

  it.each([
    ['opts.submit', { submit: true }],
    ['opts.submitUrl', { submitUrl: 'https://horizon.stellar.org' }],
  ])('returns error -3 when %s is provided', async (_label, forbiddenOpts) => {
    const { handler, mockAccount, renderConfirmationDialog } = setupHandler();

    const base = buildRequest(mockAccount.id, 'AAAA');
    (base.request.params as unknown as { opts: Record<string, unknown> }).opts =
      forbiddenOpts;

    const result = await handler.handle(base);

    expect(result).toMatchObject({
      error: { code: Sep43ErrorCode.InvalidRequest },
    });
    expect(renderConfirmationDialog).not.toHaveBeenCalled();
  });

  describe('tracks transaction events', () => {
    it('tracks transaction added before the confirmation and approved on confirm', async () => {
      const {
        handler,
        mockAccount,
        wallet,
        renderConfirmationDialog,
        trackTransactionAddedSpy,
        trackTransactionApprovedSpy,
        trackTransactionRejectedSpy,
      } = setupHandler();

      const transaction = buildMainnetPaymentFromWallet(wallet.address);
      const xdr = transaction.getRaw().toXDR();
      renderConfirmationDialog.mockResolvedValue(true);

      await handler.handle(buildRequest(mockAccount.id, xdr));

      const expectedProperties = {
        origin: 'https://example.com',
        accountType: mockAccount.type,
        chainIdCaip: KnownCaip2ChainId.Mainnet,
        transactionType: TransactionType.Send,
      };

      expect(trackTransactionAddedSpy).toHaveBeenCalledWith(expectedProperties);
      expect(trackTransactionApprovedSpy).toHaveBeenCalledWith(
        expectedProperties,
      );
      expect(trackTransactionRejectedSpy).not.toHaveBeenCalled();

      const addedOrder = trackTransactionAddedSpy.mock.invocationCallOrder[0];
      const dialogOrder = renderConfirmationDialog.mock.invocationCallOrder[0];
      const approvedOrder =
        trackTransactionApprovedSpy.mock.invocationCallOrder[0];
      expect(addedOrder).toBeLessThan(dialogOrder as number);
      expect(dialogOrder).toBeLessThan(approvedOrder as number);
    });

    it('tracks transaction rejected when the user declines', async () => {
      const {
        handler,
        mockAccount,
        wallet,
        renderConfirmationDialog,
        trackTransactionAddedSpy,
        trackTransactionApprovedSpy,
        trackTransactionRejectedSpy,
      } = setupHandler();

      const transaction = buildMainnetPaymentFromWallet(wallet.address);
      const xdr = transaction.getRaw().toXDR();
      renderConfirmationDialog.mockResolvedValue(false);

      const result = await handler.handle(buildRequest(mockAccount.id, xdr));

      expect(result).toMatchObject({
        error: { code: Sep43ErrorCode.UserRejected },
      });

      const expectedProperties = {
        origin: 'https://example.com',
        accountType: mockAccount.type,
        chainIdCaip: KnownCaip2ChainId.Mainnet,
        transactionType: TransactionType.Send,
      };

      expect(trackTransactionAddedSpy).toHaveBeenCalledWith(expectedProperties);
      expect(trackTransactionRejectedSpy).toHaveBeenCalledWith(
        expectedProperties,
      );
      expect(trackTransactionApprovedSpy).not.toHaveBeenCalled();
    });

    it('reports the security verdict on approved when the dialog showed one', async () => {
      const {
        handler,
        mockAccount,
        wallet,
        renderConfirmationDialog,
        trackTransactionAddedSpy,
        trackTransactionApprovedSpy,
        trackTransactionRejectedSpy,
      } = setupHandler();

      const transaction = buildMainnetPaymentFromWallet(wallet.address);
      const xdr = transaction.getRaw().toXDR();
      renderConfirmationDialog.mockResolvedValue({
        confirmed: true,
        securityProperties: { securityAlertResponse: 'Benign' },
      });

      await handler.handle(buildRequest(mockAccount.id, xdr));

      const expectedProperties = {
        origin: 'https://example.com',
        accountType: mockAccount.type,
        chainIdCaip: KnownCaip2ChainId.Mainnet,
        transactionType: TransactionType.Send,
      };

      expect(trackTransactionAddedSpy).toHaveBeenCalledWith(expectedProperties);
      expect(trackTransactionApprovedSpy).toHaveBeenCalledWith({
        ...expectedProperties,
        securityAlertResponse: 'Benign',
      });
      expect(trackTransactionRejectedSpy).not.toHaveBeenCalled();
    });

    it('reports the security verdict on rejected when the user declines', async () => {
      const {
        handler,
        mockAccount,
        wallet,
        renderConfirmationDialog,
        trackTransactionApprovedSpy,
        trackTransactionRejectedSpy,
      } = setupHandler();

      const transaction = buildMainnetPaymentFromWallet(wallet.address);
      const xdr = transaction.getRaw().toXDR();
      renderConfirmationDialog.mockResolvedValue({
        confirmed: false,
        securityProperties: {
          securityAlertResponse: 'Malicious',
          securityAlertReason: 'known_attacker',
          securityAlertDescription:
            "A known attacker's account is involved in the transaction",
        },
      });

      await handler.handle(buildRequest(mockAccount.id, xdr));

      expect(trackTransactionRejectedSpy).toHaveBeenCalledWith({
        origin: 'https://example.com',
        accountType: mockAccount.type,
        chainIdCaip: KnownCaip2ChainId.Mainnet,
        transactionType: TransactionType.Send,
        securityAlertResponse: 'Malicious',
        securityAlertReason: 'known_attacker',
        securityAlertDescription:
          "A known attacker's account is involved in the transaction",
      });
      expect(trackTransactionApprovedSpy).not.toHaveBeenCalled();
    });

    it('omits security fields when the dialog reports no verdict', async () => {
      const {
        handler,
        mockAccount,
        wallet,
        renderConfirmationDialog,
        trackTransactionApprovedSpy,
      } = setupHandler();

      const transaction = buildMainnetPaymentFromWallet(wallet.address);
      const xdr = transaction.getRaw().toXDR();
      renderConfirmationDialog.mockResolvedValue(true);

      await handler.handle(buildRequest(mockAccount.id, xdr));

      const approvedProperties = trackTransactionApprovedSpy.mock
        .calls[0]?.[0] as Record<string, unknown>;
      expect(approvedProperties).not.toHaveProperty('securityAlertResponse');
      expect(approvedProperties).not.toHaveProperty('securityAlertReason');
      expect(approvedProperties).not.toHaveProperty('securityAlertDescription');
    });
  });

  describe('failure phase tagging', () => {
    /**
     * Reads the SEP-43 error envelope from a handler response.
     *
     * @param result - The response returned by the handler.
     * @returns The error envelope.
     */
    function getErrorEnvelope(result: unknown): {
      code: Sep43ErrorCode;
      data?: Record<string, unknown>;
      ext?: string[];
      message: string;
    } {
      return (
        result as {
          error: {
            code: Sep43ErrorCode;
            data?: Record<string, unknown>;
            ext?: string[];
            message: string;
          };
        }
      ).error;
    }

    beforeEach(() => {
      vi.spyOn(ErrorsUtils, 'trackError').mockResolvedValue(undefined);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('tags request struct validation failures with the validation phase', async () => {
      const { handler, mockAccount, renderConfirmationDialog } = setupHandler();

      const result = await handler.handle(
        buildRequest(mockAccount.id, 123 as unknown as string),
      );

      expect(result).toMatchObject({
        signedTxXdr: '',
        signerAddress: '',
        error: { code: Sep43ErrorCode.InvalidRequest },
      });
      expect(getErrorEnvelope(result).data).toStrictEqual({
        failurePhase: FailurePhase.Validation,
      });
      expect(renderConfirmationDialog).not.toHaveBeenCalled();
      expect(vi.mocked(ErrorsUtils.trackError)).not.toHaveBeenCalled();
    });

    it('tags account resolution failures with the validation phase', async () => {
      const { handler, mockAccount, wallet, renderConfirmationDialog } =
        setupHandler();
      vi.spyOn(AccountService.prototype, 'resolveAccount').mockRejectedValue(
        new AccountNotFoundException(mockAccount.id),
      );

      const transaction = buildMainnetPaymentFromWallet(wallet.address);
      const result = await handler.handle(
        buildRequest(mockAccount.id, transaction.getRaw().toXdr()),
      );

      expect(result).toMatchObject({
        signedTxXdr: '',
        signerAddress: '',
        error: { code: Sep43ErrorCode.InvalidRequest },
      });
      expect(getErrorEnvelope(result).data).toStrictEqual({
        failurePhase: FailurePhase.Validation,
      });
      expect(renderConfirmationDialog).not.toHaveBeenCalled();
      expect(vi.mocked(ErrorsUtils.trackError)).not.toHaveBeenCalled();
    });

    it('tags user rejections with the confirmation phase without tracking them', async () => {
      const { handler, mockAccount, wallet, renderConfirmationDialog } =
        setupHandler();

      const transaction = buildMainnetPaymentFromWallet(wallet.address);
      renderConfirmationDialog.mockResolvedValue(false);

      const result = await handler.handle(
        buildRequest(mockAccount.id, transaction.getRaw().toXdr()),
      );

      expect(result).toMatchObject({
        error: { code: Sep43ErrorCode.UserRejected },
      });
      expect(getErrorEnvelope(result).data).toStrictEqual({
        failurePhase: FailurePhase.Confirmation,
        errorCode: 'user_rejected',
      });
      expect(vi.mocked(ErrorsUtils.trackError)).not.toHaveBeenCalled();
    });

    it('tags confirmation dialog failures with the confirmation phase and tracks them', async () => {
      const { handler, mockAccount, wallet, renderConfirmationDialog } =
        setupHandler();

      const transaction = buildMainnetPaymentFromWallet(wallet.address);
      const dialogError = new Error('Failed to render the dialog');
      renderConfirmationDialog.mockRejectedValue(dialogError);

      const result = await handler.handle(
        buildRequest(mockAccount.id, transaction.getRaw().toXdr()),
      );

      expect(result).toMatchObject({
        signedTxXdr: '',
        signerAddress: wallet.address,
        error: { code: Sep43ErrorCode.Internal },
      });
      expect(getErrorEnvelope(result).data).toStrictEqual({
        failurePhase: FailurePhase.Confirmation,
      });
      expect(getErrorEnvelope(result).data).not.toHaveProperty('errorCode');
      expect(vi.mocked(ErrorsUtils.trackError)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(ErrorsUtils.trackError)).toHaveBeenCalledWith(
        dialogError,
      );
    });

    it('keeps the external service code for confirmation dialog failures without tracking them', async () => {
      const { handler, mockAccount, wallet, renderConfirmationDialog } =
        setupHandler();

      const transaction = buildMainnetPaymentFromWallet(wallet.address);
      renderConfirmationDialog.mockRejectedValue(
        new HttpException('HTTP error!'),
      );

      const result = await handler.handle(
        buildRequest(mockAccount.id, transaction.getRaw().toXdr()),
      );

      expect(result).toMatchObject({
        error: { code: Sep43ErrorCode.ExternalService },
      });
      expect(getErrorEnvelope(result).data).toStrictEqual({
        failurePhase: FailurePhase.Confirmation,
      });
      expect(vi.mocked(ErrorsUtils.trackError)).not.toHaveBeenCalled();
    });

    it('tags signing failures with the snap_rpc phase and tracks them', async () => {
      const { handler, mockAccount, wallet, renderConfirmationDialog } =
        setupHandler();

      const transaction = buildMainnetPaymentFromWallet(wallet.address);
      const xdr = transaction.getRaw().toXdr();
      const signingError = new Error('Failed to sign the transaction');
      const signSpy = vi
        .spyOn(wallet, 'signTransaction')
        .mockImplementation(() => {
          throw signingError;
        });
      renderConfirmationDialog.mockResolvedValue(true);

      const result = await handler.handle(buildRequest(mockAccount.id, xdr));

      expect(signSpy).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        signedTxXdr: '',
        signerAddress: wallet.address,
        error: { code: Sep43ErrorCode.Internal },
      });
      expect(getErrorEnvelope(result).data).toStrictEqual({
        failurePhase: FailurePhase.SnapRpc,
      });
      expect(vi.mocked(ErrorsUtils.trackError)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(ErrorsUtils.trackError)).toHaveBeenCalledWith(
        signingError,
      );
    });

    it('tags external service failures outside the confirmation with the snap_rpc phase without tracking them', async () => {
      const { handler, mockAccount, wallet, renderConfirmationDialog } =
        setupHandler();
      vi.spyOn(WalletService.prototype, 'resolveWallet').mockRejectedValue(
        new HttpException('HTTP error!'),
      );

      const transaction = buildMainnetPaymentFromWallet(wallet.address);
      const result = await handler.handle(
        buildRequest(mockAccount.id, transaction.getRaw().toXdr()),
      );

      expect(result).toMatchObject({
        signedTxXdr: '',
        signerAddress: '',
        error: { code: Sep43ErrorCode.ExternalService },
      });
      expect(getErrorEnvelope(result).data).toStrictEqual({
        failurePhase: FailurePhase.SnapRpc,
      });
      expect(renderConfirmationDialog).not.toHaveBeenCalled();
      expect(vi.mocked(ErrorsUtils.trackError)).not.toHaveBeenCalled();
    });
  });
});
