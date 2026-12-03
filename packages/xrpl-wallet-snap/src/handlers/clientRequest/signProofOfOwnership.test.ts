import type { JsonRpcRequest } from '@metamask/utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import type { XrplKeyringAccount } from '../../services/account';
import { generateXrplKeyringAccount } from '../../services/account/__mocks__/account.fixtures';
import type { Wallet } from '../../services/wallet';
import { createTestWallet } from '../../services/wallet/__mocks__/wallet.fixtures';
import { logger } from '../../utils/logger';
import { ClientRequestMethod } from './api';
import { SignProofOfOwnershipHandler } from './signProofOfOwnership';

describe('SignProofOfOwnershipHandler', () => {
  const accountId = '11111111-1111-4111-8111-111111111111';
  const nonce = 'a1b2c3d4e5f6789012345678';

  type SetupResult = {
    handler: SignProofOfOwnershipHandler;
    account: XrplKeyringAccount;
    wallet: Wallet;
    resolveAccount: Mock;
    buildProofMessage: (proofNonce?: string, proofAddress?: string) => string;
    createRequest: (message?: string) => JsonRpcRequest;
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setup(): SetupResult {
    const wallet = createTestWallet();
    const account = generateXrplKeyringAccount(
      accountId,
      wallet.address,
      'entropy-source-1',
      0,
    );

    const resolveAccount = vi.fn().mockResolvedValue({ account, wallet });
    const accountResolver = { resolveAccount };

    const handler = new SignProofOfOwnershipHandler({
      logger,
      accountResolver: accountResolver as never,
    });

    const buildProofMessage = (
      proofNonce: string = nonce,
      proofAddress: string = wallet.address,
    ): string => `metamask:proof-of-ownership:${proofNonce}:${proofAddress}`;

    const createRequest = (message?: string): JsonRpcRequest => ({
      jsonrpc: '2.0',
      id: 1,
      method: ClientRequestMethod.SignProofOfOwnership,
      params: {
        accountId,
        message: message ?? buildProofMessage(),
      },
    });

    return {
      handler,
      account,
      wallet,
      resolveAccount,
      buildProofMessage,
      createRequest,
    };
  }

  it('signs the proof message and returns the signature as 0x-prefixed hex', async () => {
    const { handler, wallet, resolveAccount, createRequest } = setup();
    // Response struct requires exactly 64-byte lowercase hex (Wallet.signMessage
    // is still TODO against that shape, so stub a valid response payload).
    const hexSignature = 'ab'.repeat(64);
    vi.spyOn(wallet, 'signMessage').mockReturnValue(hexSignature);

    const result = await handler.handle(createRequest());

    expect(resolveAccount).toHaveBeenCalledWith(
      expect.objectContaining({ accountId }),
    );
    expect(wallet.signMessage).toHaveBeenCalled();
    expect(result).toStrictEqual({
      signature: `0x${hexSignature}`,
    });
  });

  it('throws if the address in the message does not match the signing account', async () => {
    const { handler, wallet, createRequest, buildProofMessage } = setup();
    const otherWallet = createTestWallet(1);
    const otherAddress = otherWallet.address;

    await expect(
      handler.handle(createRequest(buildProofMessage(nonce, otherAddress))),
    ).rejects.toThrow(
      `Address in proof-of-ownership message (${otherAddress}) does not match signing account address (${wallet.address})`,
    );
  });
});
