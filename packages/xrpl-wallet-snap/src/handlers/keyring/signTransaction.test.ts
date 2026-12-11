import { TransactionType } from '@metamask/keyring-api';
import { string, type } from '@metamask/superstruct';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encode } from 'xrpl';

import { KnownCaip2ChainId } from '../../api';
import { KEYRING_ACCOUNT_TYPE } from '../../constants';
import { MultichainMethod } from './api';
import { SignTransactionHandler } from './signTransaction';

vi.mock('../../services/transaction-scan', () => ({
  SecurityScanRequestStruct: type({
    accountAddress: string(),
    transaction: string(),
  }),
  TransactionScanResultStruct: type({}),
  AssetChangeDirection: {
    In: 'in',
    Out: 'out',
  },
}));

vi.mock('../../utils/errors', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/errors')>();
  return {
    ...actual,
    trackError: vi.fn().mockResolvedValue(undefined),
  };
});

const accountId = '11111111-1111-4111-8111-111111111111';
const address = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const destination = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
const scope = KnownCaip2ChainId.Mainnet;
const origin = 'https://example.com';
const signedBlob = encode({
  TransactionType: 'Payment',
  Account: address,
  Destination: destination,
  Amount: '1000000',
  Fee: '12',
  Sequence: 1,
  TxnSignature: '00',
});
const txHash =
  'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855';

const unsignedBlob = encode({
  TransactionType: 'Payment',
  Account: address,
  Destination: destination,
  Amount: '1000000',
  Fee: '12',
  Sequence: 1,
});

function buildHandler(overrides?: { confirmed?: boolean }): {
  handler: SignTransactionHandler;
  accountResolver: { resolveAccount: ReturnType<typeof vi.fn> };
  confirmationUIController: {
    renderConfirmationDialog: ReturnType<typeof vi.fn>;
  };
  analyticsService: {
    trackTransactionAdded: ReturnType<typeof vi.fn>;
    trackTransactionRejected: ReturnType<typeof vi.fn>;
    trackTransactionApproved: ReturnType<typeof vi.fn>;
  };
  wallet: { signTransaction: ReturnType<typeof vi.fn> };
  account: { id: string; address: string; type: string };
} {
  const account = {
    id: accountId,
    address,
    type: KEYRING_ACCOUNT_TYPE,
  };
  const wallet = {
    signTransaction: vi.fn().mockReturnValue({
      signedTransaction: signedBlob,
      hash: txHash,
    }),
  };

  type TestLogger = {
    withPrefix: () => TestLogger;
    debug: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };
  const logger: TestLogger = {
    withPrefix: () => logger,
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };

  const accountResolver = {
    resolveAccount: vi.fn().mockResolvedValue({
      account,
      wallet,
    }),
  };

  const confirmationUIController = {
    renderConfirmationDialog: vi
      .fn()
      .mockResolvedValue(overrides?.confirmed ?? true),
  };

  const analyticsService = {
    trackTransactionAdded: vi.fn().mockResolvedValue(undefined),
    trackTransactionRejected: vi.fn().mockResolvedValue(undefined),
    trackTransactionApproved: vi.fn().mockResolvedValue(undefined),
  };

  const handler = new SignTransactionHandler({
    logger: logger as never,
    accountResolver: accountResolver as never,
    confirmationUIController: confirmationUIController as never,
    analyticsService: analyticsService as never,
  });

  return {
    handler,
    accountResolver,
    confirmationUIController,
    analyticsService,
    wallet,
    account,
  };
}

function request(transaction = unsignedBlob): {
  id: string;
  origin: string;
  scope: typeof scope;
  account: string;
  request: {
    method: typeof MultichainMethod.SignTransaction;
    params: { transaction: string };
  };
} {
  return {
    id: accountId,
    origin,
    scope,
    account: accountId,
    request: {
      method: MultichainMethod.SignTransaction,
      params: { transaction },
    },
  };
}

describe('SignTransactionHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('signs and returns the blob and hash when the user confirms', async () => {
    const {
      handler,
      confirmationUIController,
      analyticsService,
      wallet,
      account,
    } = buildHandler({ confirmed: true });

    expect(await handler.handle(request())).toStrictEqual({
      tx_blob: signedBlob,
      hash: txHash,
    });

    expect(analyticsService.trackTransactionAdded).toHaveBeenCalledWith({
      origin,
      accountType: account.type,
      chainIdCaip: scope,
      transactionType: TransactionType.Send,
    });
    expect(analyticsService.trackTransactionApproved).toHaveBeenCalled();
    expect(analyticsService.trackTransactionRejected).not.toHaveBeenCalled();
    expect(
      confirmationUIController.renderConfirmationDialog,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        scope,
        origin,
        interfaceKey: 'SignTransaction',
        fee: expect.any(String),
        renderContext: {
          account: { id: account.id, address, type: account.type },
          readableTransaction: expect.objectContaining({
            account: address,
            destinationTag: null,
          }),
        },
        renderOptions: {
          loadPrice: true,
          securityScanning: true,
          remoteSimulation: true,
        },
        securityScanRequest: {
          accountAddress: address,
          transaction: expect.any(String),
        },
      }),
    );
    expect(wallet.signTransaction).toHaveBeenCalled();
  });

  it('tracks rejection and returns an error when the user declines', async () => {
    const { handler, analyticsService, wallet } = buildHandler({
      confirmed: false,
    });

    expect(await handler.handle(request())).toMatchObject({
      error: expect.any(String),
    });

    expect(analyticsService.trackTransactionAdded).toHaveBeenCalled();
    expect(analyticsService.trackTransactionRejected).toHaveBeenCalled();
    expect(analyticsService.trackTransactionApproved).not.toHaveBeenCalled();
    expect(wallet.signTransaction).not.toHaveBeenCalled();
  });

  it('returns an error for a transaction that sets NetworkID', async () => {
    const { handler, analyticsService, confirmationUIController } =
      buildHandler({ confirmed: true });
    const sidechainBlob = encode({
      TransactionType: 'Payment',
      Account: address,
      Destination: destination,
      Amount: '1000000',
      Fee: '12',
      Sequence: 1,
      NetworkID: 21338,
    });

    expect(await handler.handle(request(sidechainBlob))).toMatchObject({
      error: expect.stringContaining('NetworkID'),
    });

    expect(analyticsService.trackTransactionAdded).not.toHaveBeenCalled();
    expect(
      confirmationUIController.renderConfirmationDialog,
    ).not.toHaveBeenCalled();
  });

  it('returns an error for an invalid transaction blob', async () => {
    const { handler, confirmationUIController } = buildHandler();

    expect(await handler.handle(request('not-a-transaction'))).toMatchObject({
      error: expect.any(String),
    });

    expect(
      confirmationUIController.renderConfirmationDialog,
    ).not.toHaveBeenCalled();
  });
});
