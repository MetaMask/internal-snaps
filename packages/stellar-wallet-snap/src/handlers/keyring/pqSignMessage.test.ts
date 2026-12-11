import {
  deriveSeed,
  generateMlDsa44KeyPair,
  signMlDsa44,
  verifyMlDsa44,
} from '@metamask/snap-networks-utils';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  hexToBytes,
} from '@metamask/utils';
import { StrKey } from '@stellar/stellar-sdk';
import { KnownCaip2ChainId } from '../../api';
import { AccountService } from '../../services/account';
import { generateStellarKeyringAccount } from '../../services/account/__mocks__/account.fixtures';
import { mockOnChainAccountService } from '../../services/on-chain-account/__mocks__/onChainAccount.fixtures';
import { WalletService } from '../../services/wallet';
import { getTestWallet } from '../../services/wallet/__mocks__/wallet.fixtures';
import { ConfirmationInterfaceKey } from '../../ui/confirmation/api';
import type { ConfirmationUXController } from '../../ui/confirmation/controller';
import { logger } from '../../utils/logger';
import { AccountResolver } from '../accountResolver';
import { MultichainMethod } from './api';
import type { PqSignMessageRequest } from './api';
import { Sep43ErrorCode } from './exceptions';
import { PqSignMessageHandler } from './pqSignMessage';

describe('PqSignMessageHandler', () => {
  /**
   * Builds a {@link PqSignMessageHandler} with mocked account / wallet
   * resolution and a stubbed `ConfirmationUXController`.
   *
   * @returns Handler instance and the test doubles needed by each spec.
   */
  function setupHandler() {
    const wallet = getTestWallet();
    const accountId = globalThis.crypto.randomUUID();
    const mockAccount = generateStellarKeyringAccount(
      accountId,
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

    const handler = new PqSignMessageHandler({
      logger,
      accountResolver,
      confirmationUIController,
    });

    return {
      handler,
      mockAccount,
      wallet,
      renderConfirmationDialog,
    };
  }

  const buildRequest = (
    accountId: string,
    overrides: Partial<PqSignMessageRequest['request']['params']> = {},
  ): PqSignMessageRequest => ({
    id: '11111111-1111-4111-8111-111111111111',
    origin: 'https://example.com',
    scope: KnownCaip2ChainId.Mainnet,
    account: accountId,
    request: {
      method: MultichainMethod.PqSignMessage,
      params: {
        message: 'hello stellar',
        ...overrides,
      },
    },
  });

  it('returns a verifiable ML-DSA-44 signature on confirm', async () => {
    const { handler, mockAccount, wallet, renderConfirmationDialog } =
      setupHandler();
    renderConfirmationDialog.mockResolvedValue(true);

    const result = await handler.handle(buildRequest(mockAccount.id));

    // Same derivation as the handler: versioned PQ seed derivation over the
    // account seed, then ML-DSA-44 keygen.
    const seed = await deriveSeed(
      StrKey.decodeEd25519SecretSeed(wallet.secret),
      'ml-dsa-44',
    );
    const { publicKey, secretKey } = generateMlDsa44KeyPair(seed);
    const signature = signMlDsa44(
      new TextEncoder().encode('hello stellar'),
      secretKey,
    );

    expect(result).toStrictEqual({
      signedMessage: bytesToBase64(signature),
      signerAddress: wallet.address,
      publicKeyHex: bytesToHex(publicKey),
    });

    // The returned signature must verify with the returned public key.
    const response = result as {
      signedMessage: string;
      publicKeyHex: string;
    };
    expect(
      verifyMlDsa44(
        base64ToBytes(response.signedMessage),
        new TextEncoder().encode('hello stellar'),
        hexToBytes(response.publicKeyHex),
      ),
    ).toBe(true);
  });

  it('uses the same confirmation view as signMessage', async () => {
    const { handler, mockAccount, renderConfirmationDialog } = setupHandler();
    renderConfirmationDialog.mockResolvedValue(true);

    await handler.handle(buildRequest(mockAccount.id));

    expect(renderConfirmationDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        interfaceKey: ConfirmationInterfaceKey.SignMessage,
        renderContext: expect.objectContaining({
          account: mockAccount,
          message: 'hello stellar',
        }),
      }),
    );
  });

  it('returns error -4 when user rejects', async () => {
    const { handler, mockAccount, wallet, renderConfirmationDialog } =
      setupHandler();
    renderConfirmationDialog.mockResolvedValue(false);

    const result = await handler.handle(buildRequest(mockAccount.id));

    expect(result).toMatchObject({
      signedMessage: '',
      signerAddress: wallet.address,
      error: { code: Sep43ErrorCode.UserRejected },
    });
  });

  it('returns error -3 when scope is testnet', async () => {
    const { handler, mockAccount, renderConfirmationDialog } = setupHandler();

    const result = await handler.handle({
      ...buildRequest(mockAccount.id),
      scope: KnownCaip2ChainId.Testnet,
    });

    expect(result).toMatchObject({
      signedMessage: '',
      signerAddress: '',
      error: { code: Sep43ErrorCode.InvalidRequest },
    });
    expect(renderConfirmationDialog).not.toHaveBeenCalled();
  });
});
