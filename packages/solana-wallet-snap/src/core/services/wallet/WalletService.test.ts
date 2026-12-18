import { SolMethod, TransactionType } from '@metamask/keyring-api';
import * as KeyringSnapSdk from '@metamask/keyring-snap-sdk';
import { DEFAULT_METAMASK_ORIGIN } from '@metamask/snap-networks-utils';
import type { AnalyticsService } from '@metamask/snap-networks-utils';
import type { Transaction } from '@solana/kit';
import type { Mock } from 'vitest';

import { Network } from '../../constants/solana';
import {
  MOCK_SOLANA_KEYRING_ACCOUNT_0,
  MOCK_SOLANA_KEYRING_ACCOUNT_1,
  MOCK_SOLANA_KEYRING_ACCOUNT_2,
  MOCK_SOLANA_KEYRING_ACCOUNT_3,
  MOCK_SOLANA_KEYRING_ACCOUNT_4,
  MOCK_SOLANA_KEYRING_ACCOUNT_5,
  MOCK_SOLANA_KEYRING_ACCOUNTS,
  MOCK_SOLANA_SEED_PHRASE_2_KEYRING_ACCOUNT_0,
} from '../../test/mocks/solana-keyring-accounts';
import {
  getBip32EntropyMock,
  getSolanaCoinTypeNodeMock,
} from '../../test/mocks/utils/getBip32Entropy';
import * as Errors from '../../utils/errors';
import { trackError } from '../../utils/errors';
import * as Bip32Entropy from '../../utils/getBip32Entropy';
import logger from '../../utils/logger';
import { createMockConnection } from '../__mocks__/mockConnection';
import type { SolanaConnection } from '../connection';
import { PackPartnerSigner } from '../pack-partner/PackPartnerSigner';
import { MOCK_EXECUTION_SCENARIOS } from '../signer/mocks/scenarios';
import type { Signer } from '../signer/Signer';
import type { SignatureMonitor } from '../subscriptions';
import type { TransactionsService } from '../transactions';
import {
  MOCK_SIGN_AND_SEND_TRANSACTION_REQUEST,
  MOCK_SIGN_IN_REQUEST,
  MOCK_SIGN_IN_RESPONSE,
  MOCK_SIGN_MESSAGE_REQUEST,
  MOCK_SIGN_MESSAGE_RESPONSE,
  MOCK_SIGN_TRANSACTION_REQUEST,
} from './mocks';
import type { SolanaWalletRequest } from './structs';
import { WalletService } from './WalletService';

describe('WalletService', () => {
  let mockConnection: SolanaConnection;
  let mockSigner: Signer;
  let mockSignatureMonitor: SignatureMonitor;
  let mockAnalyticsService: AnalyticsService;
  let mockTransactionsService: TransactionsService;
  let service: WalletService;
  const mockAccounts = [...MOCK_SOLANA_KEYRING_ACCOUNTS];
  let onCommitmentReachedCallback: (params: any) => Promise<void>;
  const origin = 'https://metamask.io';

  beforeEach(() => {
    vi.spyOn(KeyringSnapSdk, 'emitSnapKeyringEvent').mockResolvedValue(
      undefined,
    );
    vi.spyOn(Errors, 'trackError').mockResolvedValue('tracked-error-id');
    vi.spyOn(Bip32Entropy, 'getBip32Entropy').mockImplementation((params) =>
      getBip32EntropyMock(params as never),
    );
    vi.spyOn(Bip32Entropy, 'getSolanaCoinTypeNode').mockImplementation(
      (entropySource) => getSolanaCoinTypeNodeMock(entropySource),
    );
    mockConnection = createMockConnection();

    mockSigner = {
      partiallySignBase64String: vi.fn(),
    } as unknown as Signer;

    mockSignatureMonitor = {
      monitor: vi.fn(),
    } as unknown as SignatureMonitor;

    // Mock the monitor method to capture the onCommitmentReached callback
    (mockSignatureMonitor.monitor as Mock).mockImplementation(
      async (params) => {
        onCommitmentReachedCallback = params.onCommitmentReached;
        return Promise.resolve();
      },
    );

    mockAnalyticsService = {
      trackTransactionSubmitted: vi.fn(),
    } as unknown as AnalyticsService;

    mockTransactionsService = {
      save: vi.fn(),
    } as unknown as TransactionsService;

    service = new WalletService(
      mockConnection,
      mockSigner,
      mockSignatureMonitor,
      mockAnalyticsService,
      mockTransactionsService,
      logger,
    );

    (globalThis as any).snap = {
      request: vi.fn(),
    };

    getBip32EntropyMock.mockClear();
    getSolanaCoinTypeNodeMock.mockClear();
  });

  describe('signPackPartnerBuyback', () => {
    it('delegates the confirmed buyback to the Pack Partner signer', async () => {
      const account = MOCK_SOLANA_KEYRING_ACCOUNT_0;
      const transaction = 'dHJhbnNhY3Rpb24=';
      const context = {
        amount: '20000000',
        assetAddress: account.address,
        expectedStandard: 'cnft-core' as const,
      };
      const signed = { signedTransaction: 'c2lnbmVk', signature: 'signature' };
      const signBuyback = vi
        .spyOn(PackPartnerSigner.prototype, 'signBuyback')
        .mockResolvedValueOnce(signed);

      try {
        const result = await service.signPackPartnerBuyback(
          account,
          transaction,
          context,
          Network.Devnet,
        );

        expect(signBuyback).toHaveBeenCalledExactlyOnceWith(
          account,
          transaction,
          context,
          Network.Devnet,
        );
        expect(result).toBe(signed);
      } finally {
        signBuyback.mockRestore();
      }
    });
  });

  describe('resolveAccountAddress', () => {
    const scope = Network.Testnet;

    it('rejects invalid requests', async () => {
      const request = {
        id: 1,
        jsonrpc: '2.0',
        method: 'invalid-method',
        params: {},
      } as unknown as SolanaWalletRequest;

      await expect(
        service.resolveAccountAddress(mockAccounts, scope, request),
      ).rejects.toThrow('Unsupported method');
    });

    it('handles SolanaSignIn with valid address', async () => {
      const request = MOCK_SIGN_IN_REQUEST;

      const result = await service.resolveAccountAddress(
        mockAccounts,
        scope,
        request,
      );
      expect(result).toBe(`${scope}:${MOCK_SOLANA_KEYRING_ACCOUNT_2.address}`);
    });

    it('rejects SolanaSignIn without address', async () => {
      const request = {
        id: 1,
        jsonrpc: '2.0',
        method: SolMethod.SignIn,
        params: {},
      } as unknown as SolanaWalletRequest;

      await expect(
        service.resolveAccountAddress(mockAccounts, scope, request),
      ).rejects.toThrow('No address');
    });

    it('handles SolanaSignAndSendTransaction with valid account', async () => {
      const request = MOCK_SIGN_AND_SEND_TRANSACTION_REQUEST;

      const result = await service.resolveAccountAddress(
        mockAccounts,
        scope,
        request,
      );
      expect(result).toBe(`${scope}:${MOCK_SOLANA_KEYRING_ACCOUNT_1.address}`);
    });

    it('handles SolanaSignMessage with valid account', async () => {
      const request = MOCK_SIGN_MESSAGE_REQUEST;

      const result = await service.resolveAccountAddress(
        mockAccounts,
        scope,
        request,
      );
      expect(result).toBe(`${scope}:${MOCK_SOLANA_KEYRING_ACCOUNT_3.address}`);
    });

    it('handles SolanaSignTransaction with valid account', async () => {
      const request = MOCK_SIGN_TRANSACTION_REQUEST;

      const result = await service.resolveAccountAddress(
        mockAccounts,
        scope,
        request,
      );
      expect(result).toBe(`${scope}:${MOCK_SOLANA_KEYRING_ACCOUNT_4.address}`);
    });

    it('rejects request with non-existent account', async () => {
      const request = {
        ...MOCK_SIGN_TRANSACTION_REQUEST,
        params: {
          ...MOCK_SIGN_TRANSACTION_REQUEST.params,
          account: {
            ...MOCK_SIGN_TRANSACTION_REQUEST.params.account,
            address: 'non-existent-address',
          },
        },
      } as unknown as SolanaWalletRequest;

      await expect(
        service.resolveAccountAddress(mockAccounts, scope, request),
      ).rejects.toThrow('Account not found');
    });

    it('rejects when no accounts match scope', async () => {
      const request = MOCK_SIGN_TRANSACTION_REQUEST;

      // Set up the keyring so that the account has a different scope
      const accounts = [
        { ...MOCK_SOLANA_KEYRING_ACCOUNT_0, scopes: [Network.Mainnet] },
      ];

      await expect(
        service.resolveAccountAddress(accounts, scope, request),
      ).rejects.toThrow('No accounts with this scope');
    });

    it('rejects a SignIn request with an address that does not belong to the keyring accounts', async () => {
      const request = {
        ...MOCK_SIGN_IN_REQUEST,
        params: {
          ...MOCK_SIGN_IN_REQUEST.params,
          address: 'non-existent-address',
        },
      } as unknown as SolanaWalletRequest;

      await expect(
        service.resolveAccountAddress(mockAccounts, scope, request),
      ).rejects.toThrow('Account not found');
    });
  });

  describe.each(MOCK_EXECUTION_SCENARIOS)(
    'transaction scenarios',
    (scenario) => {
      const {
        name,
        scope,
        fromAccount,
        transactionMessageBase64Encoded,
        signedTransaction,
        signedTransactionBase64Encoded,
        signature,
        getMultipleAccountsResponse,
      } = scenario;

      beforeEach(() => {
        vi.spyOn(mockSigner, 'partiallySignBase64String').mockResolvedValue(
          signedTransaction,
        );

        vi.spyOn(mockConnection, 'getRpc').mockReturnValue({
          ...mockConnection.getRpc(scope),
          getMultipleAccounts: vi.fn().mockReturnValue({
            send: vi
              .fn()
              .mockResolvedValue(getMultipleAccountsResponse?.result),
          }),
        });
      });

      describe(`signTransaction`, () => {
        it(`Scenario ${name}: returns the signed transaction`, async () => {
          const result = await service.signTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            origin,
          );

          expect(result).toStrictEqual({
            signedTransaction: signedTransactionBase64Encoded,
          });
        });

        it('requests byte preservation for dapp origins', async () => {
          await service.signTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            origin,
          );

          expect(mockSigner.partiallySignBase64String).toHaveBeenCalledWith(
            transactionMessageBase64Encoded,
            fromAccount,
            scope,
            undefined,
            'dapp',
          );
        });

        it('does not request byte preservation for MetaMask origin', async () => {
          await service.signTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            DEFAULT_METAMASK_ORIGIN,
          );

          expect(mockSigner.partiallySignBase64String).toHaveBeenCalledWith(
            transactionMessageBase64Encoded,
            fromAccount,
            scope,
            undefined,
            'metamask',
          );
        });

        it('starts monitoring the transaction for commitment "confirmed"', async () => {
          await service.signTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            origin,
          );

          expect(mockSignatureMonitor.monitor).toHaveBeenCalledWith(
            signature,
            fromAccount.id,
            'confirmed',
            scope,
            'https://metamask.io',
          );
        });

        it('tags signing failures with the snap RPC phase', async () => {
          vi.spyOn(
            mockSigner,
            'partiallySignBase64String',
          ).mockRejectedValueOnce(new Error('Signing failed'));

          await expect(
            service.signTransaction(
              fromAccount,
              transactionMessageBase64Encoded,
              scope,
              origin,
            ),
          ).rejects.toMatchObject({
            message: 'Signing failed',
            data: { failurePhase: 'snap_rpc' },
          });
        });
      });

      describe(`Scenario ${name}: signAndSendTransaction`, () => {
        it('returns the signature', async () => {
          const result = await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            'https://metamask.io',
          );

          expect(result).toStrictEqual({
            signature,
          });
        });

        it('tags signing failures with the snap RPC phase', async () => {
          vi.spyOn(
            mockSigner,
            'partiallySignBase64String',
          ).mockRejectedValueOnce(new Error('Signing failed'));

          await expect(
            service.signAndSendTransaction(
              fromAccount,
              transactionMessageBase64Encoded,
              scope,
              'https://metamask.io',
            ),
          ).rejects.toMatchObject({
            message: 'Signing failed',
            data: { failurePhase: 'snap_rpc' },
          });
        });

        it('tags broadcast failures with the broadcast phase', async () => {
          vi.spyOn(mockConnection, 'getRpc').mockReturnValue({
            ...mockConnection.getRpc(scope),
            sendTransaction: vi.fn().mockReturnValue({
              send: vi.fn().mockRejectedValue(new Error('Broadcast failed')),
            }),
          });

          await expect(
            service.signAndSendTransaction(
              fromAccount,
              transactionMessageBase64Encoded,
              scope,
              'https://metamask.io',
            ),
          ).rejects.toMatchObject({
            message: 'Broadcast failed',
            data: { failurePhase: 'broadcast' },
          });
        });

        it('tags a missing fee payer signature with the broadcast phase', async () => {
          vi.spyOn(
            mockSigner,
            'partiallySignBase64String',
          ).mockResolvedValueOnce({
            messageBytes: new Uint8Array(),
            signatures: [],
          } as unknown as Transaction);

          await expect(
            service.signAndSendTransaction(
              fromAccount,
              transactionMessageBase64Encoded,
              scope,
              'https://metamask.io',
            ),
          ).rejects.toMatchObject({
            message:
              "Could not determine this transaction's signature. Make sure that the transaction has been signed by its fee payer.",
            data: { failurePhase: 'broadcast' },
          });
        });

        it('requests byte preservation for dapp origins', async () => {
          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            origin,
          );

          expect(mockSigner.partiallySignBase64String).toHaveBeenCalledWith(
            transactionMessageBase64Encoded,
            fromAccount,
            scope,
            undefined,
            'dapp',
          );
        });

        it('does not request byte preservation for MetaMask origin', async () => {
          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            DEFAULT_METAMASK_ORIGIN,
          );

          expect(mockSigner.partiallySignBase64String).toHaveBeenCalledWith(
            transactionMessageBase64Encoded,
            fromAccount,
            scope,
            undefined,
            'metamask',
          );
        });

        it('starts monitoring the transaction for commitment "confirmed"', async () => {
          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            'https://metamask.io',
            {},
          );

          expect(mockSignatureMonitor.monitor).toHaveBeenCalledWith(
            signature,
            fromAccount.id,
            'confirmed',
            scope,
            'https://metamask.io',
            undefined,
            undefined,
          );
        });

        it('does not monitor with an origin-derived classification, so the on-chain type wins on finalized', async () => {
          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            DEFAULT_METAMASK_ORIGIN,
          );

          expect(mockSignatureMonitor.monitor).toHaveBeenCalledWith(
            signature,
            fromAccount.id,
            'confirmed',
            scope,
            DEFAULT_METAMASK_ORIGIN,
            undefined,
            undefined,
          );
        });

        it('emits Transaction Submitted event after broadcasting', async () => {
          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            'https://metamask.io',
          );

          expect(
            mockAnalyticsService.trackTransactionSubmitted,
          ).toHaveBeenCalledWith({
            accountType: fromAccount.type,
            chainIdCaip: scope,
            origin: 'https://metamask.io',
            transactionType: TransactionType.Unknown,
          });
        });

        it('reports the security properties passed by the caller on Submitted and monitors them for Finalized', async () => {
          const securityProperties = {
            securityAlertResponse: 'Malicious' as const,
            securityAlertReason: 'known_attacker',
            securityAlertDescription:
              "Security alert: A known attacker's account is involved in the transaction",
          };

          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            DEFAULT_METAMASK_ORIGIN,
            undefined,
            TransactionType.Send,
            securityProperties,
          );

          expect(
            mockAnalyticsService.trackTransactionSubmitted,
          ).toHaveBeenCalledWith({
            accountType: fromAccount.type,
            chainIdCaip: scope,
            origin: DEFAULT_METAMASK_ORIGIN,
            transactionType: TransactionType.Send,
            ...securityProperties,
          });
          expect(mockSignatureMonitor.monitor).toHaveBeenCalledWith(
            signature,
            fromAccount.id,
            'confirmed',
            scope,
            DEFAULT_METAMASK_ORIGIN,
            TransactionType.Send,
            securityProperties,
          );
        });

        it('reports no security properties when the caller passes none', async () => {
          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            DEFAULT_METAMASK_ORIGIN,
          );

          expect(
            mockAnalyticsService.trackTransactionSubmitted,
          ).toHaveBeenCalledWith({
            accountType: fromAccount.type,
            chainIdCaip: scope,
            origin: DEFAULT_METAMASK_ORIGIN,
            transactionType: TransactionType.Send,
          });
        });

        it('reports a MetaMask-originated transaction as a send', async () => {
          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            DEFAULT_METAMASK_ORIGIN,
          );

          expect(
            mockAnalyticsService.trackTransactionSubmitted,
          ).toHaveBeenCalledWith(
            expect.objectContaining({
              origin: DEFAULT_METAMASK_ORIGIN,
              transactionType: TransactionType.Send,
            }),
          );
        });

        it('uses a caller-supplied classification over the origin', async () => {
          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            DEFAULT_METAMASK_ORIGIN,
            undefined,
            TransactionType.TokenApprove,
          );

          expect(
            mockAnalyticsService.trackTransactionSubmitted,
          ).toHaveBeenCalledWith(
            expect.objectContaining({
              transactionType: TransactionType.TokenApprove,
            }),
          );
        });

        it('saves a pending unconfirmed transaction after broadcasting', async () => {
          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            'https://metamask.io',
          );

          expect(mockTransactionsService.save).toHaveBeenCalledTimes(1);
          expect(mockTransactionsService.save).toHaveBeenCalledWith(
            expect.objectContaining({
              id: signature,
              account: fromAccount.id,
              chain: scope,
              status: 'unconfirmed',
              type: 'unknown',
              from: [
                expect.objectContaining({
                  address: fromAccount.address,
                }),
              ],
            }),
          );
        });

        it('carries the caller classification into the pending transaction and the monitor', async () => {
          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            DEFAULT_METAMASK_ORIGIN,
            undefined,
            TransactionType.TokenApprove,
          );

          expect(mockTransactionsService.save).toHaveBeenCalledWith(
            expect.objectContaining({ type: TransactionType.TokenApprove }),
          );
          expect(mockSignatureMonitor.monitor).toHaveBeenCalledWith(
            signature,
            fromAccount.id,
            'confirmed',
            scope,
            DEFAULT_METAMASK_ORIGIN,
            TransactionType.TokenApprove,
            undefined,
          );
        });

        it('classifies a same-chain swap from the swap asset ids on submitted and finalized', async () => {
          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            DEFAULT_METAMASK_ORIGIN,
            {
              sourceAssetId:
                'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              destAssetId:
                'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
            },
          );

          expect(
            mockAnalyticsService.trackTransactionSubmitted,
          ).toHaveBeenCalledWith(
            expect.objectContaining({
              transactionType: TransactionType.Swap,
            }),
          );
          expect(mockSignatureMonitor.monitor).toHaveBeenCalledWith(
            signature,
            fromAccount.id,
            'confirmed',
            scope,
            DEFAULT_METAMASK_ORIGIN,
            TransactionType.Swap,
            undefined,
          );
        });

        it('classifies a cross-chain bridge from the swap asset ids on submitted and finalized', async () => {
          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            DEFAULT_METAMASK_ORIGIN,
            {
              sourceAssetId:
                'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              destAssetId:
                'eip155:1/erc20:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
            },
          );

          expect(
            mockAnalyticsService.trackTransactionSubmitted,
          ).toHaveBeenCalledWith(
            expect.objectContaining({
              transactionType: TransactionType.BridgeSend,
            }),
          );
          expect(mockSignatureMonitor.monitor).toHaveBeenCalledWith(
            signature,
            fromAccount.id,
            'confirmed',
            scope,
            DEFAULT_METAMASK_ORIGIN,
            TransactionType.BridgeSend,
            undefined,
          );
        });

        it('ignores flow asset ids for dApp-originated transactions', async () => {
          const dappOrigin = 'https://example.com';

          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            dappOrigin,
            {
              sourceAssetId:
                'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              destAssetId:
                'eip155:1/erc20:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
            },
          );

          expect(
            mockAnalyticsService.trackTransactionSubmitted,
          ).toHaveBeenCalledWith(
            expect.objectContaining({
              origin: dappOrigin,
              transactionType: TransactionType.Unknown,
            }),
          );
          expect(mockSignatureMonitor.monitor).toHaveBeenCalledWith(
            signature,
            fromAccount.id,
            'confirmed',
            scope,
            dappOrigin,
            undefined,
            undefined,
          );
        });

        it('prefers an explicit caller classification over the swap asset ids', async () => {
          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            DEFAULT_METAMASK_ORIGIN,
            {
              sourceAssetId:
                'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
              destAssetId:
                'eip155:1/erc20:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
            },
            TransactionType.TokenApprove,
          );

          expect(
            mockAnalyticsService.trackTransactionSubmitted,
          ).toHaveBeenCalledWith(
            expect.objectContaining({
              transactionType: TransactionType.TokenApprove,
            }),
          );
          expect(mockSignatureMonitor.monitor).toHaveBeenCalledWith(
            signature,
            fromAccount.id,
            'confirmed',
            scope,
            DEFAULT_METAMASK_ORIGIN,
            TransactionType.TokenApprove,
            undefined,
          );
        });

        it('saves the pending transaction before monitoring the signature', async () => {
          await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            'https://metamask.io',
          );

          const saveCallOrder = (mockTransactionsService.save as Mock).mock
            .invocationCallOrder[0] as number;
          const monitorCallOrder = (mockSignatureMonitor.monitor as Mock).mock
            .invocationCallOrder[0] as number;

          expect(saveCallOrder).toBeLessThan(monitorCallOrder);
        });

        it('does not fail when saving the pending transaction fails', async () => {
          (mockTransactionsService.save as Mock).mockRejectedValue(
            new Error('Failed to persist pending transaction'),
          );

          const result = await service.signAndSendTransaction(
            fromAccount,
            transactionMessageBase64Encoded,
            scope,
            'https://metamask.io',
          );

          // The transaction is already broadcast at this point, so a failure to
          // persist the pending record must not fail the request, and the
          // signature must still be monitored.
          expect(result).toStrictEqual({ signature });
          expect(mockSignatureMonitor.monitor).toHaveBeenCalledTimes(1);
          expect(trackError).toHaveBeenCalledWith(
            expect.objectContaining({
              message: 'Failed to persist pending transaction',
            }),
          );
        });
      });

      describe('signMessage', () => {
        it('returns the signed message and is properly verified', async () => {
          const account = MOCK_SOLANA_KEYRING_ACCOUNT_3;
          const { message } = MOCK_SIGN_MESSAGE_REQUEST.params;

          const result = await service.signMessage(account, message);

          expect(result).toStrictEqual(MOCK_SIGN_MESSAGE_RESPONSE);

          const verified = await service.verifySignature(
            account,
            result.signature,
            result.signedMessage,
          );

          expect(verified).toBe(true);
        });
      });

      describe('signIn', () => {
        it('returns the signed message', async () => {
          const account = MOCK_SOLANA_KEYRING_ACCOUNT_2;
          const { params } = MOCK_SIGN_IN_REQUEST;

          const result = await service.signIn(account, params);

          expect(result).toStrictEqual(MOCK_SIGN_IN_RESPONSE);
        });

        it('sanitizes control characters from sign-in parameters', async () => {
          const account = MOCK_SOLANA_KEYRING_ACCOUNT_2;
          const maliciousParams = {
            domain: 'example.com\n<script>alert(1)</script>',
            address: '5Q444645Hz4hD7AuSj5z8m6jKLd3TxoMwp4Y7UWVKGqy\r\n',
            statement: 'I accept the terms\n\r\n\nof service',
            uri: 'https://example.com/login\r\n',
            version: '1\n',
            chainId: 'solana:101\r\n',
            nonce: '32891756\n',
            issuedAt: '2024-01-01T00:00:00.000Z\r\n',
            expirationTime: '2024-01-02T00:00:00.000Z\n',
            notBefore: '2023-12-31T00:00:00.000Z\r\n',
            requestId: '123\n',
            resources: [
              'https://example.com/resource1\r\n',
              'https://example.com/resource2\n',
            ],
          };

          const result = await service.signIn(account, maliciousParams);

          // The result should still be valid, but the message will be sanitized
          expect(result).toHaveProperty('signature');
          expect(result).toHaveProperty('signedMessage');
          expect(result).toHaveProperty('signatureType', 'ed25519');
          expect(result).toHaveProperty('account');
        });

        it('handles requests with invalid parameters by sanitizing them', async () => {
          const account = MOCK_SOLANA_KEYRING_ACCOUNT_2;
          const invalidParams = {
            domain: '',
            address: 'invalid-address',
            uri: 'not-a-url',
            issuedAt: 'invalid-timestamp',
          };

          // The sanitization should handle invalid parameters gracefully
          // and the sign-in should succeed with sanitized values
          const result = await service.signIn(account, invalidParams);

          expect(result).toHaveProperty('signature');
          expect(result).toHaveProperty('signedMessage');
          expect(result).toHaveProperty('signatureType', 'ed25519');
          expect(result).toHaveProperty('account');
        });
      });

      describe('verifySignature', () => {
        it('returns true for a valid signature', async () => {
          const account = MOCK_SOLANA_KEYRING_ACCOUNT_3;

          const result = await service.verifySignature(
            account,
            MOCK_SIGN_MESSAGE_RESPONSE.signature,
            MOCK_SIGN_MESSAGE_RESPONSE.signedMessage,
          );

          expect(result).toBe(true);
        });
      });
    },
  );

  describe('signMessages', () => {
    const utf8ToBase64 = (utf8: string): string =>
      Buffer.from(utf8, 'utf8').toString('base64');

    it('signs messages with one entropy fetch for accounts sharing an entropy source', async () => {
      const message0 = utf8ToBase64('proof message 0');
      const message1 = utf8ToBase64('proof message 1');

      const results = await service.signMessages([
        { account: MOCK_SOLANA_KEYRING_ACCOUNT_0, message: message0 },
        { account: MOCK_SOLANA_KEYRING_ACCOUNT_1, message: message1 },
      ]);

      expect(getBip32EntropyMock).toHaveBeenCalledTimes(1);
      expect(getBip32EntropyMock).toHaveBeenCalledWith({
        entropySource: MOCK_SOLANA_KEYRING_ACCOUNT_0.entropySource,
        path: ['m', "44'", "501'"],
        curve: 'ed25519',
      });
      expect(results).toHaveLength(2);
      expect(results[0]).toMatchObject({
        signedMessage: message0,
        signatureType: 'ed25519',
      });
      expect(results[1]).toMatchObject({
        signedMessage: message1,
        signatureType: 'ed25519',
      });
    });

    it('fetches entropy once per entropy source', async () => {
      await service.signMessages([
        { account: MOCK_SOLANA_KEYRING_ACCOUNT_0, message: utf8ToBase64('a') },
        {
          account: MOCK_SOLANA_SEED_PHRASE_2_KEYRING_ACCOUNT_0,
          message: utf8ToBase64('b'),
        },
      ]);

      expect(getBip32EntropyMock).toHaveBeenCalledTimes(2);
    });

    it('uses account.index instead of derivationPath for batch derivation', async () => {
      const message = utf8ToBase64('proof message');
      const account = {
        ...MOCK_SOLANA_KEYRING_ACCOUNT_0,
        derivationPath: MOCK_SOLANA_KEYRING_ACCOUNT_5.derivationPath,
      };
      const coinTypeNode = await getSolanaCoinTypeNodeMock(
        account.entropySource,
      );
      const deriveMock = vi.fn(coinTypeNode.derive.bind(coinTypeNode));

      getSolanaCoinTypeNodeMock.mockClear();
      getSolanaCoinTypeNodeMock.mockResolvedValueOnce({
        derive: deriveMock,
      } as never);

      const result = await service.signMessages([
        {
          account,
          message,
        },
      ]);

      expect(deriveMock).toHaveBeenCalledWith([
        `slip10:${account.index}'`,
        `slip10:0'`,
      ]);
      expect(deriveMock).not.toHaveBeenCalledWith(["slip10:5'", "slip10:0'"]);
      expect(result[0]).toMatchObject({
        signedMessage: message,
        signatureType: 'ed25519',
      });
    });

    it('does not expose derivation error details in batch signing results', async () => {
      const sensitiveError = 'derived private key bytes: secret';
      getSolanaCoinTypeNodeMock.mockResolvedValueOnce({
        derive: vi.fn().mockRejectedValue(new Error(sensitiveError)),
      } as never);

      const result = await service.signMessages([
        { account: MOCK_SOLANA_KEYRING_ACCOUNT_0, message: utf8ToBase64('a') },
      ]);

      expect(result).toStrictEqual([
        {
          error: 'Unable to derive private key',
        },
      ]);
      expect(JSON.stringify(result)).not.toContain(sensitiveError);
    });
  });
});
