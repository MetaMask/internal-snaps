import type { JsonRpcRequest } from '@metamask/utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import type { XrplKeyringAccount } from '../../services/account';
import { generateXrplKeyringAccount } from '../../services/account/__mocks__/account.fixtures';
import type { Wallet } from '../../services/wallet';
import { createTestWallet } from '../../services/wallet/__mocks__/wallet.fixtures';
import { logger } from '../../utils/logger';
import { ClientRequestMethod } from './api';
import { SignProofOfOwnershipBatchHandler } from './signProofOfOwnershipBatch';

describe('SignProofOfOwnershipBatchHandler', () => {
  const accountId1 = '11111111-1111-4111-8111-111111111111';
  const accountId2 = '22222222-2222-4222-8222-222222222222';
  const missingAccountId = '33333333-3333-4333-8333-333333333333';
  const nonce = 'a1b2c3d4e5f6789012345678';
  const signatureHex = 'ab'.repeat(64);

  type SetupResult = {
    handler: SignProofOfOwnershipBatchHandler;
    account1: XrplKeyringAccount;
    account2: XrplKeyringAccount;
    wallet1: Wallet;
    wallet2: Wallet;
    findByIds: Mock;
    getWalletResolver: Mock;
    walletResolver: Mock;
    buildProofMessage: (proofAddress: string, proofNonce?: string) => string;
    createRequest: (
      items: { accountId: string; message: string }[],
    ) => JsonRpcRequest;
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setup(): SetupResult {
    const wallet1 = createTestWallet(0);
    const wallet2 = createTestWallet(1);
    vi.spyOn(wallet1, 'signMessage').mockReturnValue(signatureHex);
    vi.spyOn(wallet2, 'signMessage').mockReturnValue(signatureHex);

    const account1 = generateXrplKeyringAccount(
      accountId1,
      wallet1.address,
      'entropy-source-1',
      0,
    );
    const account2 = generateXrplKeyringAccount(
      accountId2,
      wallet2.address,
      'entropy-source-1',
      1,
    );

    const findByIds = vi.fn().mockResolvedValue([account2, account1]);
    const walletResolver = vi
      .fn()
      .mockImplementation(async (index: number) =>
        index === 0 ? wallet1 : wallet2,
      );
    const getWalletResolver = vi.fn().mockResolvedValue(walletResolver);

    const handler = new SignProofOfOwnershipBatchHandler({
      logger,
      accountService: { findByIds } as never,
      walletService: { getWalletResolver } as never,
    });

    const buildProofMessage = (
      proofAddress: string,
      proofNonce: string = nonce,
    ): string => `metamask:proof-of-ownership:${proofNonce}:${proofAddress}`;

    const createRequest = (
      items: { accountId: string; message: string }[],
    ): JsonRpcRequest => ({
      jsonrpc: '2.0',
      id: 1,
      method: ClientRequestMethod.SignProofOfOwnershipBatch,
      params: { items },
    });

    return {
      handler,
      account1,
      account2,
      wallet1,
      wallet2,
      findByIds,
      getWalletResolver,
      walletResolver,
      buildProofMessage,
      createRequest,
    };
  }

  it('signs proof messages and returns results in input order', async () => {
    const {
      handler,
      account1,
      account2,
      findByIds,
      getWalletResolver,
      walletResolver,
      buildProofMessage,
      createRequest,
    } = setup();
    const message1 = buildProofMessage(account1.address);
    const message2 = buildProofMessage(account2.address);

    const result = await handler.handle(
      createRequest([
        { accountId: account1.id, message: message1 },
        { accountId: account2.id, message: message2 },
      ]),
    );

    expect(findByIds).toHaveBeenCalledWith([account1.id, account2.id]);
    expect(getWalletResolver).toHaveBeenCalledWith('entropy-source-1');
    expect(walletResolver).toHaveBeenCalledWith(0);
    expect(walletResolver).toHaveBeenCalledWith(1);
    expect(result).toStrictEqual({
      results: [
        {
          accountId: account1.id,
          signature: `0x${signatureHex}`,
        },
        {
          accountId: account2.id,
          signature: `0x${signatureHex}`,
        },
      ],
    });
  });

  it('returns item-level errors for missing accounts and address mismatches', async () => {
    const {
      handler,
      account1,
      wallet1,
      wallet2,
      buildProofMessage,
      createRequest,
      walletResolver,
    } = setup();
    const validMessage = buildProofMessage(wallet1.address);
    const mismatchedMessage = buildProofMessage(wallet2.address);

    const result = await handler.handle(
      createRequest([
        { accountId: account1.id, message: validMessage },
        { accountId: missingAccountId, message: validMessage },
        { accountId: account1.id, message: mismatchedMessage },
      ]),
    );

    expect(walletResolver).toHaveBeenCalledTimes(1);
    expect(result).toStrictEqual({
      results: [
        {
          accountId: account1.id,
          signature: `0x${signatureHex}`,
        },
        {
          accountId: missingAccountId,
          error: `Account not found: ${missingAccountId}`,
        },
        {
          accountId: account1.id,
          error: `Address in proof-of-ownership message (${wallet2.address}) does not match signing account address (${wallet1.address})`,
        },
      ],
    });
  });

  it('returns item-level errors for invalid messages and wallet resolver failures', async () => {
    const {
      handler,
      account1,
      wallet1,
      getWalletResolver,
      buildProofMessage,
      createRequest,
    } = setup();
    const validMessage = buildProofMessage(wallet1.address);
    getWalletResolver.mockRejectedValueOnce(new Error('resolver failed'));

    const result = await handler.handle(
      createRequest([
        { accountId: account1.id, message: 'not-a-proof-message' },
        { accountId: account1.id, message: validMessage },
      ]),
    );

    expect(result).toStrictEqual({
      results: [
        {
          accountId: account1.id,
          error: 'Message must start with "metamask:proof-of-ownership:"',
        },
        {
          accountId: account1.id,
          error: 'resolver failed',
        },
      ],
    });
  });
});
