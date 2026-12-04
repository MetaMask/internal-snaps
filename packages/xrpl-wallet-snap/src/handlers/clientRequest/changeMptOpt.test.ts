import { UserRejectedRequestError } from '@metamask/snaps-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { KnownCaip2ChainId } from '../../api';
import { OnChainAssetType } from '../../services/on-chain-account';
import { SerializableMptSpendableBalanceStruct } from '../../services/on-chain-account/api';
import { MptHolderStatus } from '../../services/on-chain-account/keyringBalance';
import { OnChainAccount } from '../../services/on-chain-account/OnChainAccount';
import { Transaction } from '../../services/transaction';
import { toCaip19MptAssetId } from '../../utils';
import type { ChangeMptOptJsonRpcRequest } from './api';
import { ClientRequestMethod } from './api';
import { ChangeMptOptHandler } from './changeMptOpt';

vi.mock('../cronjob/trackTransaction', () => ({
  TrackTransactionHandler: {
    scheduleBackgroundEvent: vi.fn().mockResolvedValue(undefined),
  },
}));

const accountId = '11111111-1111-4111-8111-111111111111';
const address = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const scope = KnownCaip2ChainId.Mainnet;
const mptIssuanceId = '05FAA0DF561E39FA605779B829BB5974E82B40AF173D6AF3';
const mptAssetId = toCaip19MptAssetId(scope, mptIssuanceId);
const txHash =
  'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855';

function mptHolding(
  amount = '0',
): ReturnType<typeof SerializableMptSpendableBalanceStruct.create> {
  return SerializableMptSpendableBalanceStruct.create({
    type: OnChainAssetType.Mpt,
    assetId: mptAssetId,
    mptAmount: amount,
    lockedAmount: '0',
    balance: amount,
    decimals: 0,
    mptAuthorized: MptHolderStatus.HolderOptedIn,
  });
}

function fundedAccount(withHolding = false): OnChainAccount {
  return OnChainAccount.fromSerializable({
    accountId: address,
    sequenceNumber: '1',
    scope,
    meta: {
      ownerCount: withHolding ? 1 : 0,
      sponsoringAccountCount: 0,
      sponsoringOwnerCount: 0,
      sponsoredOwnerCount: 0,
      paysOwnBaseReserve: true,
      flags: {},
    },
    balances: withHolding ? [mptHolding()] : [],
    rawNativeBalance: '10000000',
  });
}

function draftTransaction(): Transaction {
  return new Transaction(
    {
      TransactionType: 'MPTokenAuthorize',
      Account: address,
      MPTokenIssuanceID: mptIssuanceId,
      Fee: '12',
      Sequence: 1,
    },
    scope,
  );
}

type BuildHandlerResult = {
  handler: ChangeMptOptHandler;
  accountResolver: {
    resolveAccount: ReturnType<typeof vi.fn>;
  };
  transactionService: {
    createValidatedMptAuthorizeTransaction: ReturnType<typeof vi.fn>;
    sendTransaction: ReturnType<typeof vi.fn>;
    savePendingKeyringTransaction: ReturnType<typeof vi.fn>;
  };
  confirmationUIController: {
    renderConfirmationDialog: ReturnType<typeof vi.fn>;
  };
  analyticsService: {
    trackTransactionAdded: ReturnType<typeof vi.fn>;
    trackTransactionRejected: ReturnType<typeof vi.fn>;
    trackTransactionApproved: ReturnType<typeof vi.fn>;
    trackTransactionSubmitted: ReturnType<typeof vi.fn>;
  };
  wallet: {
    signTransaction: ReturnType<typeof vi.fn>;
  };
};

function buildHandler(overrides?: {
  onChainAccount?: OnChainAccount;
  confirmed?: boolean;
}): BuildHandlerResult {
  const onChainAccount = overrides?.onChainAccount ?? fundedAccount(false);
  const account = {
    id: accountId,
    address,
    type: 'eip155:eoa',
  };
  const wallet = {
    signTransaction: vi.fn().mockReturnValue({
      signedTransaction: 'SIGNED',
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
      onChainAccount,
      wallet,
    }),
  };

  const assetMetadataService = {
    resolve: vi.fn().mockResolvedValue({
      assetId: mptAssetId,
      symbol: 'MPT',
      iconUrl: 'https://icon.example/mpt.png',
      units: [{ decimals: 0 }],
    }),
  };

  const onChainAccountService = {
    bindAssetsBalancesFromOnChain: vi.fn().mockResolvedValue(undefined),
  };

  const transaction = draftTransaction();
  const transactionService = {
    createValidatedMptAuthorizeTransaction: vi
      .fn()
      .mockResolvedValue(transaction),
    sendTransaction: vi.fn().mockResolvedValue(txHash),
    savePendingKeyringTransaction: vi.fn().mockResolvedValue(undefined),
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
    trackTransactionSubmitted: vi.fn().mockResolvedValue(undefined),
  };

  const handler = new ChangeMptOptHandler({
    logger: logger as never,
    accountResolver: accountResolver as never,
    assetMetadataService: assetMetadataService as never,
    transactionService: transactionService as never,
    confirmationUIController: confirmationUIController as never,
    analyticsService: analyticsService as never,
    onChainAccountService: onChainAccountService as never,
  });

  return {
    handler,
    accountResolver,
    transactionService,
    confirmationUIController,
    analyticsService,
    wallet,
  };
}

function request(status: boolean): ChangeMptOptJsonRpcRequest {
  return {
    jsonrpc: '2.0' as const,
    id: '1',
    method: ClientRequestMethod.ChangeMptOpt,
    params: {
      accountId,
      scope,
      assetId: mptAssetId,
      status,
    },
  };
}

describe('ChangeMptOptHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns status true without submitting when authorize is already held', async () => {
    const { handler, transactionService, confirmationUIController } =
      buildHandler({
        onChainAccount: fundedAccount(true),
      });

    expect(await handler.handle(request(true))).toStrictEqual({
      status: true,
    });
    expect(
      transactionService.createValidatedMptAuthorizeTransaction,
    ).not.toHaveBeenCalled();
    expect(
      confirmationUIController.renderConfirmationDialog,
    ).not.toHaveBeenCalled();
  });

  it('returns status true without submitting when unauthorize holding is already gone', async () => {
    const { handler, confirmationUIController, transactionService } =
      buildHandler({
        onChainAccount: fundedAccount(false),
      });

    expect(await handler.handle(request(false))).toStrictEqual({
      status: true,
    });
    expect(
      confirmationUIController.renderConfirmationDialog,
    ).not.toHaveBeenCalled();
    expect(transactionService.sendTransaction).not.toHaveBeenCalled();
  });

  it('rejects when the user declines the confirmation', async () => {
    const { handler, analyticsService } = buildHandler({
      onChainAccount: fundedAccount(false),
      confirmed: false,
    });

    await expect(handler.handle(request(true))).rejects.toBeInstanceOf(
      UserRejectedRequestError,
    );
    expect(analyticsService.trackTransactionRejected).toHaveBeenCalled();
  });

  it('signs and submits an authorize transaction on confirm', async () => {
    const {
      handler,
      transactionService,
      confirmationUIController,
      analyticsService,
      wallet,
    } = buildHandler({
      onChainAccount: fundedAccount(false),
      confirmed: true,
    });

    expect(await handler.handle(request(true))).toStrictEqual({
      status: true,
      transactionId: txHash,
    });

    expect(
      confirmationUIController.renderConfirmationDialog,
    ).toHaveBeenCalled();
    expect(wallet.signTransaction).toHaveBeenCalled();
    expect(transactionService.sendTransaction).toHaveBeenCalled();
    expect(transactionService.savePendingKeyringTransaction).toHaveBeenCalled();
    expect(analyticsService.trackTransactionSubmitted).toHaveBeenCalled();
    expect(
      transactionService.createValidatedMptAuthorizeTransaction,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        authorize: true,
        assetId: mptAssetId,
      }),
    );
  });

  it('passes authorize false when rebuilding an unauthorize', async () => {
    const { handler, transactionService } = buildHandler({
      onChainAccount: fundedAccount(true),
      confirmed: true,
    });

    await handler.handle(request(false));

    expect(
      transactionService.createValidatedMptAuthorizeTransaction,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        authorize: false,
      }),
    );
  });
});
