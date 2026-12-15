import {
  KeyringEvent,
  TransactionStatus,
  TransactionType,
} from '@metamask/keyring-api';
import type { Transaction as KeyringTransaction } from '@metamask/keyring-api';
import { emitSnapKeyringEvent } from '@metamask/keyring-snap-sdk';
import * as KeyringSnapSdk from '@metamask/keyring-snap-sdk';
import { hexToBytes } from '@metamask/utils';
import type { Transaction as StellarTransaction } from '@stellar/stellar-sdk';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { BigNumber } from 'bignumber.js';
import type { MockInstance } from 'vitest';

import type { KnownCaip19ClassicAssetId } from '../../api';
import { KnownCaip2ChainId } from '../../api';
import { AppConfig } from '../../config';
import { ACCOUNT_REQUIRES_MEMO, MEMO_REQUIRED_KEY } from '../../constants';
import { getSlip44AssetId, getSnapProvider } from '../../utils';
import { generateMockStellarKeyringAccounts } from '../account/__mocks__/account.fixtures';
import type { StellarKeyringAccount } from '../account/api';
import {
  USDC_CLASSIC,
  USDC_SEP41,
} from '../asset-metadata/__mocks__/assets.fixtures';
import {
  AccountNotActivatedException,
  NetworkService,
  TransactionRetryableException,
} from '../network';
import { OnChainAccount } from '../on-chain-account';
import {
  createMockAccountWithBalances,
  DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
  horizonSource,
} from '../on-chain-account/__mocks__/onChainAccount.fixtures';
import type { RelayClient } from '../relay';
import { getTestWallet } from '../wallet/__mocks__/wallet.fixtures';
import type { Wallet } from '../wallet/Wallet';
import {
  buildMockClassicTransaction,
  buildMockInvokeHostFunctionTransaction,
  createMockTransactionService,
  generateMockTransactions,
} from './__mocks__/transaction.fixtures';
import {
  InvalidAssetForCreateAccountException,
  TransactionScopeNotMatchException,
} from './exceptions';
import { KeyringTransactionType } from './KeyringTransactionBuilder';
import { TransactionBuilder } from './TransactionBuilder';

/**
 * Horizon account response fixture with optional SEP-29 `data_attr`.
 *
 * @param mockAccount - Base Horizon account.
 * @param dataAttr - Account data entries.
 * @returns Horizon-shaped account used by {@link OnChainAccount.fromHorizon}.
 */
function mockHorizonAccountResponse(
  mockAccount: ReturnType<typeof createMockAccountWithBalances>,
  dataAttr: Record<string, string>,
): Parameters<typeof OnChainAccount.fromHorizon>[0] {
  return Object.assign(mockAccount, {
    data_attr: dataAttr,
  }) as unknown as Parameters<typeof OnChainAccount.fromHorizon>[0];
}

describe('TransactionService', () => {
  beforeEach(() => {
    vi.spyOn(KeyringSnapSdk, 'emitSnapKeyringEvent').mockResolvedValue(
      undefined,
    );
  });

  describe('savePendingKeyringTransaction', () => {
    it('creates and saves a pending send transaction', async () => {
      const { transactionService, transactionRepositorySaveManySpy } =
        createMockTransactionService();
      const [fromAccount, toAccount] = generateMockStellarKeyringAccounts(
        2,
        'test-entropy',
      ) as [StellarKeyringAccount, StellarKeyringAccount];

      const transaction =
        await transactionService.savePendingKeyringTransaction({
          type: KeyringTransactionType.Send,
          request: {
            txId: 'test-tx-id',
            account: fromAccount,
            scope: KnownCaip2ChainId.Mainnet,
            toAddress: toAccount.address,
            asset: {
              type: getSlip44AssetId(KnownCaip2ChainId.Mainnet),
              unit: 'XLM',
              amount: '10000000',
              fungible: true as const,
            },
          },
        });

      const expectedTransaction = {
        type: TransactionType.Send,
        id: 'test-tx-id',
        from: [
          {
            address: fromAccount.address,
            asset: {
              type: getSlip44AssetId(KnownCaip2ChainId.Mainnet),
              unit: 'XLM',
              amount: '10000000',
              fungible: true,
            },
          },
        ],
        to: [
          {
            address: toAccount.address,
            asset: {
              type: getSlip44AssetId(KnownCaip2ChainId.Mainnet),
              unit: 'XLM',
              amount: '10000000',
              fungible: true,
            },
          },
        ],
        events: [
          {
            status: TransactionStatus.Unconfirmed,
            timestamp: expect.any(Number),
          },
        ],
        chain: KnownCaip2ChainId.Mainnet,
        status: TransactionStatus.Unconfirmed,
        account: fromAccount.id,
        timestamp: expect.any(Number),
        fees: [],
      };

      expect(transaction).toStrictEqual(expectedTransaction);
      expect(transactionRepositorySaveManySpy).toHaveBeenCalledWith([
        expectedTransaction,
      ]);
      expect(emitSnapKeyringEvent).toHaveBeenCalledTimes(1);
      expect(emitSnapKeyringEvent).toHaveBeenCalledWith(
        getSnapProvider(),
        KeyringEvent.AccountTransactionsUpdated,
        {
          transactions: {
            [fromAccount.id]: [expectedTransaction],
          },
        },
      );
    });
  });

  describe('createValidatedSwapTransaction', () => {
    const seed = hexToBytes(
      '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
    );
    const scope = KnownCaip2ChainId.Mainnet;
    let testWalletWithSigner: Wallet;
    let testOnChainAccount: OnChainAccount;

    const buildFundedOnChainAccount = (
      accountId: string,
      sequenceNumber: string,
    ): OnChainAccount => {
      const account = createMockAccountWithBalances(accountId, sequenceNumber, {
        ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
        nativeBalance: 500,
      });

      return new OnChainAccount(account, scope, horizonSource(account, scope));
    };

    beforeEach(() => {
      testWalletWithSigner = getTestWallet({ seed });
      testOnChainAccount = buildFundedOnChainAccount(
        testWalletWithSigner.address,
        '1',
      );
    });

    it('validates a classic path payment swap transaction with trustline setup', async () => {
      const { transactionService } = createMockTransactionService();
      const trustlineAsset = {
        code: 'USDC',
        issuer: getTestWallet().address,
      } as const;
      const loadOnChainAccountsSpy = vi.spyOn(
        NetworkService.prototype,
        'loadOnChainAccountsSafe',
      );
      loadOnChainAccountsSpy.mockResolvedValue([]);
      const simulateTransactionSpy = vi.spyOn(
        NetworkService.prototype,
        'simulateTransaction',
      );
      const transaction = buildMockClassicTransaction(
        [
          {
            type: 'changeTrust',
            params: {
              asset: trustlineAsset,
              limit: '1000',
            },
          },
          {
            type: 'pathPaymentStrictSend',
            params: {
              sendAsset: 'native',
              sendAmount: '10',
              destination: testWalletWithSigner.address,
              destAsset: trustlineAsset,
              destMin: '5',
            },
          },
        ],
        {
          networkPassphrase: Networks.PUBLIC,
          source: {
            accountId: testWalletWithSigner.address,
            sequence: testOnChainAccount.sequenceNumber,
          },
        },
      );

      const result = await transactionService.createValidatedSwapTransaction({
        onChainAccount: testOnChainAccount,
        scope,
        xdr: transaction.getRaw().toXdr(),
      });

      expect(result.getRaw().toXdr()).toBe(transaction.getRaw().toXdr());
      expect(simulateTransactionSpy).not.toHaveBeenCalled();
      expect(loadOnChainAccountsSpy).toHaveBeenCalledWith([], scope);
    });

    it('validates a Soroban invoke swap transaction', async () => {
      const { transactionService } = createMockTransactionService();
      const loadOnChainAccountsSpy = vi.spyOn(
        NetworkService.prototype,
        'loadOnChainAccountsSafe',
      );
      loadOnChainAccountsSpy.mockResolvedValue([]);
      const simulateTransactionSpy = vi.spyOn(
        NetworkService.prototype,
        'simulateTransaction',
      );
      const transaction = buildMockInvokeHostFunctionTransaction('swap', [], {
        networkPassphrase: Networks.PUBLIC,
        source: {
          accountId: testWalletWithSigner.address,
          sequence: testOnChainAccount.sequenceNumber,
        },
      });
      simulateTransactionSpy.mockResolvedValue(transaction);

      const result = await transactionService.createValidatedSwapTransaction({
        onChainAccount: testOnChainAccount,
        scope,
        xdr: transaction.getRaw().toXdr(),
      });

      expect(result.getRaw().toXdr()).toBe(transaction.getRaw().toXdr());
      expect(simulateTransactionSpy).toHaveBeenCalledTimes(1);
      expect(loadOnChainAccountsSpy).toHaveBeenCalledWith([], scope);
    });
  });

  describe('savePendingKeyringTransactionSafe', () => {
    it('returns saved transaction when savePendingKeyringTransaction succeeds', async () => {
      const { transactionService } = createMockTransactionService();
      const [account] = generateMockStellarKeyringAccounts(
        1,
        'safe-save-entropy',
      ) as [StellarKeyringAccount];

      const txId =
        '7d4b0c5ef7498b223f45a10f461060fb64f53eb13caf18e8dc7de95a8cf9c0e1';
      const savePendingKeyringTransactionSpy = vi
        .spyOn(transactionService, 'savePendingKeyringTransaction')
        .mockResolvedValue(
          generateMockTransactions(1, {
            id: txId,
            account: account.id,
            scope: KnownCaip2ChainId.Mainnet,
          })[0] as KeyringTransaction,
        );

      const result = await transactionService.savePendingKeyringTransactionSafe(
        {
          type: KeyringTransactionType.Send,
          request: {
            txId,
            account,
            scope: KnownCaip2ChainId.Mainnet,
            toAddress: account.address,
            asset: {
              type: getSlip44AssetId(KnownCaip2ChainId.Mainnet),
              unit: 'XLM',
              amount: '1',
              fungible: true as const,
            },
          },
        },
      );

      expect(savePendingKeyringTransactionSpy).toHaveBeenCalledTimes(1);
      expect(result).toStrictEqual(
        expect.objectContaining({
          id: txId,
          account: account.id,
        }),
      );
    });

    it('returns null when savePendingKeyringTransaction throws', async () => {
      const { transactionService } = createMockTransactionService();
      const [account] = generateMockStellarKeyringAccounts(
        1,
        'safe-save-error-entropy',
      ) as [StellarKeyringAccount];

      vi.spyOn(
        transactionService,
        'savePendingKeyringTransaction',
      ).mockRejectedValue(new Error('save failed'));

      const result = await transactionService.savePendingKeyringTransactionSafe(
        {
          type: KeyringTransactionType.Send,
          request: {
            txId: '7d4b0c5ef7498b223f45a10f461060fb64f53eb13caf18e8dc7de95a8cf9c0e1',
            account,
            scope: KnownCaip2ChainId.Mainnet,
            toAddress: account.address,
            asset: {
              type: getSlip44AssetId(KnownCaip2ChainId.Mainnet),
              unit: 'XLM',
              amount: '1',
              fungible: true as const,
            },
          },
        },
      );

      expect(result).toBeNull();
    });
  });

  describe('sendTransaction', () => {
    const seed = hexToBytes(
      '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
    );
    let testWalletWithSigner: Wallet;
    let testOnChainAccount: OnChainAccount;
    let testAsset: KnownCaip19ClassicAssetId;
    let scope: KnownCaip2ChainId;

    const getNetworkServiceSpies = (): {
      getAccountSpy: MockInstance<NetworkService['getAccount']>;
    } => ({
      getAccountSpy: vi.spyOn(NetworkService.prototype, 'getAccount'),
    });

    const getTransactionBuilderSpies = (): {
      rebuildTxnWithNewSeqSpy: MockInstance<
        TransactionBuilder['rebuildTxnWithNewSeq']
      >;
    } => ({
      rebuildTxnWithNewSeqSpy: vi.spyOn(
        TransactionBuilder.prototype,
        'rebuildTxnWithNewSeq',
      ),
    });

    beforeEach(() => {
      testWalletWithSigner = getTestWallet({ seed });
      const acc = createMockAccountWithBalances(
        testWalletWithSigner.address,
        '1',
        DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
      );
      testOnChainAccount = new OnChainAccount(
        acc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(acc, KnownCaip2ChainId.Mainnet),
      );
      testAsset =
        'stellar:pubnet/asset:USDC-GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
      scope = KnownCaip2ChainId.Mainnet;
    });

    it('returns hash when send succeeds on first attempt', async () => {
      const { transactionService, transactionBuilder } =
        createMockTransactionService();
      const sendSpy = vi.spyOn(NetworkService.prototype, 'send');
      sendSpy.mockResolvedValue('abc123hash');

      const testTransaction = transactionBuilder.changeTrust({
        baseFee: '100',
        scope,
        assetId: testAsset,
        onChainAccount: testOnChainAccount,
      });
      testWalletWithSigner.signTransaction(testTransaction);

      const result = await transactionService.sendTransaction({
        wallet: testWalletWithSigner,
        onChainAccount: testOnChainAccount,
        scope,
        transaction: testTransaction,
      });

      expect(result).toBe('abc123hash');
      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(sendSpy).toHaveBeenCalledWith({
        transaction: testTransaction,
        scope,
        pollTransaction: false,
      });
    });

    describe('relay routing', () => {
      type MutableSponsorship = {
        gasEnabled: boolean;
        trustlinesEnabled: boolean;
        sponsorAccountId: string;
      };
      const sponsorship = AppConfig.sponsorship as MutableSponsorship;
      const originalSponsorship = { ...sponsorship };
      const sponsorId = Keypair.random().publicKey();

      afterEach(() => {
        Object.assign(sponsorship, originalSponsorship);
      });

      const buildRelayMock = (): {
        submitTransaction: ReturnType<typeof vi.fn>;
      } => ({
        submitTransaction: vi.fn().mockResolvedValue('relayHash'),
      });

      it('sends a plain transaction directly to the network when gas sponsorship is off', async () => {
        sponsorship.gasEnabled = false;
        const relayClient = buildRelayMock();
        const { transactionService, transactionBuilder } =
          createMockTransactionService({
            relayClient: relayClient as unknown as RelayClient,
          });
        const sendSpy = vi
          .spyOn(NetworkService.prototype, 'send')
          .mockResolvedValue('directHash');
        const tx = transactionBuilder.changeTrust({
          baseFee: '100',
          scope,
          assetId: testAsset,
          onChainAccount: testOnChainAccount,
        });
        testWalletWithSigner.signTransaction(tx);

        const result = await transactionService.sendTransaction({
          wallet: testWalletWithSigner,
          onChainAccount: testOnChainAccount,
          scope,
          transaction: tx,
        });

        expect(result).toBe('directHash');
        expect(sendSpy).toHaveBeenCalledTimes(1);
        expect(relayClient.submitTransaction).not.toHaveBeenCalled();
      });

      it('routes a sponsored trustline through the relay even when gas sponsorship is off', async () => {
        sponsorship.gasEnabled = false;
        sponsorship.trustlinesEnabled = true;
        sponsorship.sponsorAccountId = sponsorId;
        const relayClient = buildRelayMock();
        const { transactionService, transactionBuilder } =
          createMockTransactionService({
            relayClient: relayClient as unknown as RelayClient,
          });
        const sendSpy = vi.spyOn(NetworkService.prototype, 'send');
        const tx = transactionBuilder.changeTrust({
          baseFee: '100',
          scope,
          assetId: testAsset,
          onChainAccount: testOnChainAccount,
        });
        testWalletWithSigner.signTransaction(tx);

        const result = await transactionService.sendTransaction({
          wallet: testWalletWithSigner,
          onChainAccount: testOnChainAccount,
          scope,
          transaction: tx,
        });

        expect(result).toBe('relayHash');
        expect(relayClient.submitTransaction).toHaveBeenCalledWith({
          transactionXdr: tx.getRaw().toXDR(),
          scope,
          payFee: 'user',
        });
        expect(sendSpy).not.toHaveBeenCalled();
      });

      it('routes every transaction through the relay when gas sponsorship is on', async () => {
        sponsorship.gasEnabled = true;
        const relayClient = buildRelayMock();
        const { transactionService, transactionBuilder } =
          createMockTransactionService({
            relayClient: relayClient as unknown as RelayClient,
          });
        const tx = transactionBuilder.changeTrust({
          baseFee: '100',
          scope,
          assetId: testAsset,
          onChainAccount: testOnChainAccount,
        });
        testWalletWithSigner.signTransaction(tx);

        const result = await transactionService.sendTransaction({
          wallet: testWalletWithSigner,
          onChainAccount: testOnChainAccount,
          scope,
          transaction: tx,
        });

        expect(result).toBe('relayHash');
        expect(relayClient.submitTransaction).toHaveBeenCalledWith(
          expect.objectContaining({ payFee: 'sponsor' }),
        );
      });
    });

    it('throws TransactionScopeNotMatchException when transaction scope does not match params.scope', async () => {
      const { transactionService, transactionBuilder } =
        createMockTransactionService();
      const testnetUsdc: KnownCaip19ClassicAssetId =
        'stellar:testnet/asset:USDC-GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

      const testTransaction = transactionBuilder.changeTrust({
        baseFee: '100',
        scope: KnownCaip2ChainId.Testnet,
        assetId: testnetUsdc,
        onChainAccount: testOnChainAccount,
      });
      testWalletWithSigner.signTransaction(testTransaction);

      await expect(
        transactionService.sendTransaction({
          wallet: testWalletWithSigner,
          onChainAccount: testOnChainAccount,
          scope: KnownCaip2ChainId.Mainnet,
          transaction: testTransaction,
        }),
      ).rejects.toThrow(TransactionScopeNotMatchException);
    });

    it('resigns and retries once when send fails with txBadSeq', async () => {
      const { transactionService, transactionBuilder } =
        createMockTransactionService();
      const sendSpy = vi.spyOn(NetworkService.prototype, 'send');
      sendSpy
        .mockRejectedValueOnce(
          new TransactionRetryableException(scope, 'txBadSeq'),
        )
        .mockResolvedValueOnce('retry-hash');

      const { getAccountSpy } = getNetworkServiceSpies();
      getAccountSpy.mockResolvedValue(testOnChainAccount);

      const testTransaction = transactionBuilder.changeTrust({
        baseFee: '100',
        scope,
        assetId: testAsset,
        onChainAccount: testOnChainAccount,
      });
      testWalletWithSigner.signTransaction(testTransaction);

      const resignedTx = transactionBuilder.changeTrust({
        baseFee: '100',
        scope,
        assetId: testAsset,
        onChainAccount: testOnChainAccount,
      });
      const { rebuildTxnWithNewSeqSpy } = getTransactionBuilderSpies();
      rebuildTxnWithNewSeqSpy.mockReturnValue(resignedTx);

      const result = await transactionService.sendTransaction({
        wallet: testWalletWithSigner,
        onChainAccount: testOnChainAccount,
        scope,
        transaction: testTransaction,
      });

      expect(result).toBe('retry-hash');
      expect(sendSpy).toHaveBeenCalledTimes(2);
      const secondSendArgs = sendSpy.mock.calls[1];
      expect(secondSendArgs).toBeDefined();
      expect(secondSendArgs?.[0].transaction).toStrictEqual(resignedTx);
      expect(rebuildTxnWithNewSeqSpy).toHaveBeenCalledWith({
        transaction: testTransaction,
        sequenceNumber: testOnChainAccount.sequenceNumber,
      });
    });

    it('rethrows txBadSeq when transaction source is not the wallet account', async () => {
      const { transactionService, transactionBuilder } =
        createMockTransactionService();
      const sendSpy = vi.spyOn(NetworkService.prototype, 'send');
      sendSpy.mockRejectedValue(
        new TransactionRetryableException(scope, 'txBadSeq'),
      );

      const otherSeed = hexToBytes(
        'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
      );
      const sourceWallet = getTestWallet({ seed: otherSeed });
      const sourceAcc = createMockAccountWithBalances(
        sourceWallet.address,
        '1',
        DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
      );
      const sourceOnChainAccount = new OnChainAccount(
        sourceAcc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(sourceAcc, KnownCaip2ChainId.Mainnet),
      );
      const wrongWallet = getTestWallet({ seed });

      const testTransaction = transactionBuilder.changeTrust({
        baseFee: '100',
        scope,
        assetId: testAsset,
        onChainAccount: sourceOnChainAccount,
      });
      sourceWallet.signTransaction(testTransaction);

      const { getAccountSpy, rebuildTxnWithNewSeqSpy } = {
        ...getNetworkServiceSpies(),
        ...getTransactionBuilderSpies(),
      };

      await expect(
        transactionService.sendTransaction({
          wallet: wrongWallet,
          onChainAccount: testOnChainAccount,
          scope,
          transaction: testTransaction,
        }),
      ).rejects.toThrow(TransactionRetryableException);

      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(getAccountSpy).not.toHaveBeenCalled();
      expect(rebuildTxnWithNewSeqSpy).not.toHaveBeenCalled();
    });
  });

  describe('createValidatedSponsoredAccountTransaction', () => {
    type MutableSponsorship = { sponsorAccountId: string };
    const sponsorship = AppConfig.sponsorship as MutableSponsorship;
    const originalSponsorAccountId = sponsorship.sponsorAccountId;

    afterEach(() => {
      sponsorship.sponsorAccountId = originalSponsorAccountId;
    });

    it('builds an unsigned sponsored account creation with the sponsor as source', async () => {
      const sponsorId = Keypair.random().publicKey();
      sponsorship.sponsorAccountId = sponsorId;
      const newAccountId = getTestWallet().address;
      const sponsorRaw = createMockAccountWithBalances(sponsorId, '1', {
        ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
        nativeBalance: 100,
      });
      const sponsorOnChain = new OnChainAccount(
        sponsorRaw,
        KnownCaip2ChainId.Mainnet,
        horizonSource(sponsorRaw, KnownCaip2ChainId.Mainnet),
      );
      vi.spyOn(NetworkService.prototype, 'getAccount').mockResolvedValue(
        sponsorOnChain,
      );
      vi.spyOn(NetworkService.prototype, 'getBaseFee').mockResolvedValue(
        new BigNumber('100'),
      );
      const { transactionService } = createMockTransactionService();

      const tx =
        await transactionService.createValidatedSponsoredAccountTransaction({
          scope: KnownCaip2ChainId.Mainnet,
          newAccountId,
        });
      const raw = tx.getRaw() as StellarTransaction;

      expect(tx.sourceAccount).toBe(sponsorId);
      expect(raw.operations.map((op) => op.type)).toStrictEqual([
        'beginSponsoringFutureReserves',
        'createAccount',
        'endSponsoringFutureReserves',
      ]);
      // Only the new account has signed so far; the relay adds the sponsor signature.
      expect(raw.signatures).toHaveLength(0);
    });
  });

  describe('createValidatedActivatingChangeTrustTransaction', () => {
    type MutableSponsorship = { sponsorAccountId: string };
    const sponsorship = AppConfig.sponsorship as MutableSponsorship;
    const originalSponsorAccountId = sponsorship.sponsorAccountId;

    afterEach(() => {
      sponsorship.sponsorAccountId = originalSponsorAccountId;
    });

    it('builds an unsigned activating trustline with the sponsor as source', async () => {
      const sponsorId = Keypair.random().publicKey();
      sponsorship.sponsorAccountId = sponsorId;
      const newAccountId = getTestWallet().address;
      const sponsorRaw = createMockAccountWithBalances(sponsorId, '1', {
        ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
        nativeBalance: 100,
      });
      const sponsorOnChain = new OnChainAccount(
        sponsorRaw,
        KnownCaip2ChainId.Mainnet,
        horizonSource(sponsorRaw, KnownCaip2ChainId.Mainnet),
      );
      vi.spyOn(NetworkService.prototype, 'getAccount').mockResolvedValue(
        sponsorOnChain,
      );
      vi.spyOn(NetworkService.prototype, 'getBaseFee').mockResolvedValue(
        new BigNumber('100'),
      );
      const { transactionService } = createMockTransactionService();
      const usdc =
        'stellar:pubnet/asset:USDC-GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

      const tx =
        await transactionService.createValidatedActivatingChangeTrustTransaction(
          {
            scope: KnownCaip2ChainId.Mainnet,
            newAccountId,
            assetId: usdc,
          },
        );
      const raw = tx.getRaw() as StellarTransaction;

      expect(tx.sourceAccount).toBe(sponsorId);
      expect(raw.operations.map((op) => op.type)).toStrictEqual([
        'beginSponsoringFutureReserves',
        'createAccount',
        'changeTrust',
        'endSponsoringFutureReserves',
      ]);
      expect(raw.signatures).toHaveLength(0);
    });
  });

  describe('createValidatedSendTransaction', () => {
    it('returns a payment transaction for native XLM to an activated destination', async () => {
      const { transactionService } = createMockTransactionService();
      const sourceWallet = getTestWallet();
      const destWallet = getTestWallet();

      const sourceAcc = createMockAccountWithBalances(
        sourceWallet.address,
        '1',
        { ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES, nativeBalance: 500 },
      );
      const sourceOnChain = new OnChainAccount(
        sourceAcc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(sourceAcc, KnownCaip2ChainId.Mainnet),
      );

      const destAcc = createMockAccountWithBalances(destWallet.address, '1', {
        ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
        nativeBalance: 50,
      });
      const destOnChain = new OnChainAccount(
        destAcc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(destAcc, KnownCaip2ChainId.Mainnet),
      );

      vi.spyOn(
        NetworkService.prototype,
        'loadOnChainAccount',
      ).mockResolvedValue(destOnChain);
      vi.spyOn(NetworkService.prototype, 'getBaseFee').mockResolvedValue(
        new BigNumber('100'),
      );

      const tx = await transactionService.createValidatedSendTransaction({
        onChainAccount: sourceOnChain,
        amount: new BigNumber('1000000'),
        scope: KnownCaip2ChainId.Mainnet,
        assetId: getSlip44AssetId(KnownCaip2ChainId.Mainnet),
        destination: destWallet.address,
      });

      expect(tx.transactionOperations).toHaveLength(1);
      expect(tx.transactionOperations[0]?.type).toBe('payment');
    });

    it('attaches memo on a classic native send', async () => {
      const { transactionService } = createMockTransactionService();
      const sourceWallet = getTestWallet();
      const destWallet = getTestWallet();

      const sourceAcc = createMockAccountWithBalances(
        sourceWallet.address,
        '1',
        { ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES, nativeBalance: 500 },
      );
      const sourceOnChain = new OnChainAccount(
        sourceAcc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(sourceAcc, KnownCaip2ChainId.Mainnet),
      );

      const destAcc = createMockAccountWithBalances(destWallet.address, '1', {
        ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
        nativeBalance: 50,
      });
      const destOnChain = new OnChainAccount(
        destAcc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(destAcc, KnownCaip2ChainId.Mainnet),
      );

      vi.spyOn(
        NetworkService.prototype,
        'loadOnChainAccount',
      ).mockResolvedValue(destOnChain);
      vi.spyOn(NetworkService.prototype, 'getBaseFee').mockResolvedValue(
        new BigNumber('100'),
      );

      const tx = await transactionService.createValidatedSendTransaction({
        onChainAccount: sourceOnChain,
        amount: new BigNumber('1000000'),
        scope: KnownCaip2ChainId.Mainnet,
        assetId: getSlip44AssetId(KnownCaip2ChainId.Mainnet),
        destination: destWallet.address,
        memo: 'deposit-ref',
      });

      expect(tx.getMemo()).toBe('deposit-ref');
    });

    it('returns a createAccount transaction for native XLM to an unfunded destination', async () => {
      const { transactionService } = createMockTransactionService();
      const sourceWallet = getTestWallet();
      const unfundedDestination = getTestWallet().address;

      const sourceAcc = createMockAccountWithBalances(
        sourceWallet.address,
        '1',
        { ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES, nativeBalance: 500 },
      );
      const sourceOnChain = new OnChainAccount(
        sourceAcc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(sourceAcc, KnownCaip2ChainId.Mainnet),
      );

      vi.spyOn(
        NetworkService.prototype,
        'loadOnChainAccount',
      ).mockRejectedValue(
        new AccountNotActivatedException(
          unfundedDestination,
          KnownCaip2ChainId.Mainnet,
        ),
      );
      vi.spyOn(NetworkService.prototype, 'getBaseFee').mockResolvedValue(
        new BigNumber('100'),
      );

      const tx = await transactionService.createValidatedSendTransaction({
        onChainAccount: sourceOnChain,
        amount: new BigNumber('20000000'),
        scope: KnownCaip2ChainId.Mainnet,
        assetId: getSlip44AssetId(KnownCaip2ChainId.Mainnet),
        destination: unfundedDestination,
      });

      expect(tx.hasCreateAccount).toBe(true);
    });

    it('returns a SEP-41 transfer transaction when destination is activated', async () => {
      const { transactionService } = createMockTransactionService();
      const sourceWallet = getTestWallet();
      const destWallet = getTestWallet();

      const sourceAcc = createMockAccountWithBalances(
        sourceWallet.address,
        '1',
        { ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES, nativeBalance: 500 },
      );
      const sourceOnChain = new OnChainAccount(
        sourceAcc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(sourceAcc, KnownCaip2ChainId.Mainnet),
      );

      const destAcc = createMockAccountWithBalances(destWallet.address, '1', {
        ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
        nativeBalance: 50,
      });
      const destOnChain = new OnChainAccount(
        destAcc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(destAcc, KnownCaip2ChainId.Mainnet),
      );

      vi.spyOn(
        NetworkService.prototype,
        'loadOnChainAccount',
      ).mockResolvedValue(destOnChain);
      vi.spyOn(NetworkService.prototype, 'getBaseFee').mockResolvedValue(
        new BigNumber('100'),
      );
      vi.spyOn(
        NetworkService.prototype,
        'simulateTransaction',
      ).mockImplementation(async (transaction) => transaction);
      vi.spyOn(
        NetworkService.prototype,
        'getSep41AssetBalances',
      ).mockResolvedValue({
        [sourceWallet.address]: {
          [USDC_SEP41]: new BigNumber(1_000_000),
        },
      });

      const tx = await transactionService.createValidatedSendTransaction({
        onChainAccount: sourceOnChain,
        amount: new BigNumber('100'),
        scope: KnownCaip2ChainId.Mainnet,
        assetId: USDC_SEP41,
        destination: destWallet.address,
      });

      expect(tx.hasInvokeHostFunction).toBe(true);
    });

    it('throws InvalidAssetForCreateAccountException when sending a classic asset to an unfunded destination', async () => {
      const { transactionService } = createMockTransactionService();
      const sourceWallet = getTestWallet();
      const unfundedDestination = getTestWallet().address;

      const sourceAcc = createMockAccountWithBalances(
        sourceWallet.address,
        '1',
        {
          ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
          nativeBalance: 500,
          assets: [
            {
              assetType: 'credit_alphanum4',
              assetCode: 'USDC',
              assetIssuer:
                'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
              balance: 1000,
            },
          ],
        },
      );
      const sourceOnChain = new OnChainAccount(
        sourceAcc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(sourceAcc, KnownCaip2ChainId.Mainnet),
      );

      vi.spyOn(
        NetworkService.prototype,
        'loadOnChainAccount',
      ).mockRejectedValue(
        new AccountNotActivatedException(
          unfundedDestination,
          KnownCaip2ChainId.Mainnet,
        ),
      );

      const error = await transactionService
        .createValidatedSendTransaction({
          onChainAccount: sourceOnChain,
          amount: new BigNumber('1000000'),
          scope: KnownCaip2ChainId.Mainnet,
          assetId: USDC_CLASSIC,
          destination: unfundedDestination,
        })
        .then(
          () => {
            throw new Error('expected rejection');
          },
          (rejection: unknown) => rejection,
        );

      expect(error).toBeInstanceOf(InvalidAssetForCreateAccountException);
      expect(
        (error as InvalidAssetForCreateAccountException).message,
      ).toContain(USDC_CLASSIC);
    });

    it('throws InvalidAssetForCreateAccountException when sending SEP-41 to an unfunded destination', async () => {
      const { transactionService } = createMockTransactionService();
      const sourceWallet = getTestWallet();
      const unfundedDestination = getTestWallet().address;

      const sourceAcc = createMockAccountWithBalances(
        sourceWallet.address,
        '1',
        { ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES, nativeBalance: 500 },
      );
      const sourceOnChain = new OnChainAccount(
        sourceAcc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(sourceAcc, KnownCaip2ChainId.Mainnet),
      );

      vi.spyOn(
        NetworkService.prototype,
        'loadOnChainAccount',
      ).mockRejectedValue(
        new AccountNotActivatedException(
          unfundedDestination,
          KnownCaip2ChainId.Mainnet,
        ),
      );

      const error = await transactionService
        .createValidatedSendTransaction({
          onChainAccount: sourceOnChain,
          amount: new BigNumber('100'),
          scope: KnownCaip2ChainId.Mainnet,
          assetId: USDC_SEP41,
          destination: unfundedDestination,
        })
        .then(
          () => {
            throw new Error('expected rejection');
          },
          (rejection: unknown) => rejection,
        );

      expect(error).toBeInstanceOf(InvalidAssetForCreateAccountException);
      expect(
        (error as InvalidAssetForCreateAccountException).message,
      ).toContain(USDC_SEP41);
    });
  });

  describe('createDraftSendTransactionForConfirm', () => {
    it('returns requiresMemoRecovery false when the destination does not require a memo', async () => {
      const { transactionService } = createMockTransactionService();
      const sourceWallet = getTestWallet();
      const destWallet = getTestWallet();

      const sourceAcc = createMockAccountWithBalances(
        sourceWallet.address,
        '1',
        { ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES, nativeBalance: 500 },
      );
      const sourceOnChain = new OnChainAccount(
        sourceAcc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(sourceAcc, KnownCaip2ChainId.Mainnet),
      );

      const destAcc = createMockAccountWithBalances(destWallet.address, '1', {
        ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
        nativeBalance: 50,
      });
      const destOnChain = new OnChainAccount(
        destAcc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(destAcc, KnownCaip2ChainId.Mainnet),
      );

      vi.spyOn(
        NetworkService.prototype,
        'loadOnChainAccount',
      ).mockResolvedValue(destOnChain);
      vi.spyOn(NetworkService.prototype, 'getBaseFee').mockResolvedValue(
        new BigNumber('100'),
      );

      const result =
        await transactionService.createDraftSendTransactionForConfirm({
          onChainAccount: sourceOnChain,
          amount: new BigNumber('1000000'),
          scope: KnownCaip2ChainId.Mainnet,
          assetId: getSlip44AssetId(KnownCaip2ChainId.Mainnet),
          destination: destWallet.address,
        });

      expect(result.requiresMemoRecovery).toBe(false);
      expect(result.transaction.transactionOperations[0]?.type).toBe('payment');
    });

    it('returns requiresMemoRecovery true when the destination requires a memo and none is attached', async () => {
      const { transactionService } = createMockTransactionService();
      const sourceWallet = getTestWallet();
      const destWallet = getTestWallet();

      const sourceAcc = createMockAccountWithBalances(
        sourceWallet.address,
        '1',
        { ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES, nativeBalance: 500 },
      );
      const sourceOnChain = new OnChainAccount(
        sourceAcc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(sourceAcc, KnownCaip2ChainId.Mainnet),
      );

      const destAcc = createMockAccountWithBalances(destWallet.address, '1', {
        ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
        nativeBalance: 50,
      });
      const destOnChain = OnChainAccount.fromHorizon(
        mockHorizonAccountResponse(destAcc, {
          [MEMO_REQUIRED_KEY]: ACCOUNT_REQUIRES_MEMO,
        }),
        KnownCaip2ChainId.Mainnet,
      );

      vi.spyOn(
        NetworkService.prototype,
        'loadOnChainAccount',
      ).mockResolvedValue(destOnChain);
      vi.spyOn(NetworkService.prototype, 'getBaseFee').mockResolvedValue(
        new BigNumber('100'),
      );

      const result =
        await transactionService.createDraftSendTransactionForConfirm({
          onChainAccount: sourceOnChain,
          amount: new BigNumber('1000000'),
          scope: KnownCaip2ChainId.Mainnet,
          assetId: getSlip44AssetId(KnownCaip2ChainId.Mainnet),
          destination: destWallet.address,
        });

      expect(result.requiresMemoRecovery).toBe(true);
      expect(result.transaction.getMemo()).toBeNull();
    });

    it('returns requiresMemoRecovery true for a SEP-37 directory destination without SEP-29', async () => {
      const { transactionService } = createMockTransactionService();
      const sourceWallet = getTestWallet();
      // Coinbase Deposits — listed in the hardcoded SEP-37 directory.
      const directoryDestination =
        'GDS2WFLIJID6BDM64FGUD7MNOVZUEWHJ5VJPO2GQ32KOZCYIYIRIQTG6';

      const sourceAcc = createMockAccountWithBalances(
        sourceWallet.address,
        '1',
        { ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES, nativeBalance: 500 },
      );
      const sourceOnChain = new OnChainAccount(
        sourceAcc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(sourceAcc, KnownCaip2ChainId.Mainnet),
      );

      const destAcc = createMockAccountWithBalances(directoryDestination, '1', {
        ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
        nativeBalance: 50,
      });
      const destOnChain = OnChainAccount.fromHorizon(
        mockHorizonAccountResponse(destAcc, {}),
        KnownCaip2ChainId.Mainnet,
      );

      vi.spyOn(
        NetworkService.prototype,
        'loadOnChainAccount',
      ).mockResolvedValue(destOnChain);
      vi.spyOn(NetworkService.prototype, 'getBaseFee').mockResolvedValue(
        new BigNumber('100'),
      );

      const result =
        await transactionService.createDraftSendTransactionForConfirm({
          onChainAccount: sourceOnChain,
          amount: new BigNumber('1000000'),
          scope: KnownCaip2ChainId.Mainnet,
          assetId: getSlip44AssetId(KnownCaip2ChainId.Mainnet),
          destination: directoryDestination,
        });

      expect(destOnChain.requiresMemo).toBe(true);
      expect(result.requiresMemoRecovery).toBe(true);
      expect(result.transaction.getMemo()).toBeNull();
    });

    it('returns requiresMemoRecovery false when a memo is already attached', async () => {
      const { transactionService } = createMockTransactionService();
      const sourceWallet = getTestWallet();
      const destWallet = getTestWallet();

      const sourceAcc = createMockAccountWithBalances(
        sourceWallet.address,
        '1',
        { ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES, nativeBalance: 500 },
      );
      const sourceOnChain = new OnChainAccount(
        sourceAcc,
        KnownCaip2ChainId.Mainnet,
        horizonSource(sourceAcc, KnownCaip2ChainId.Mainnet),
      );

      const destAcc = createMockAccountWithBalances(destWallet.address, '1', {
        ...DEFAULT_MOCK_ACCOUNT_WITH_BALANCES,
        nativeBalance: 50,
      });
      const destOnChain = OnChainAccount.fromHorizon(
        mockHorizonAccountResponse(destAcc, {
          [MEMO_REQUIRED_KEY]: ACCOUNT_REQUIRES_MEMO,
        }),
        KnownCaip2ChainId.Mainnet,
      );

      vi.spyOn(
        NetworkService.prototype,
        'loadOnChainAccount',
      ).mockResolvedValue(destOnChain);
      vi.spyOn(NetworkService.prototype, 'getBaseFee').mockResolvedValue(
        new BigNumber('100'),
      );

      const result =
        await transactionService.createDraftSendTransactionForConfirm({
          onChainAccount: sourceOnChain,
          amount: new BigNumber('1000000'),
          scope: KnownCaip2ChainId.Mainnet,
          assetId: getSlip44AssetId(KnownCaip2ChainId.Mainnet),
          destination: destWallet.address,
          memo: 'exchange-ref',
        });

      expect(result.requiresMemoRecovery).toBe(false);
      expect(result.transaction.getMemo()).toBe('exchange-ref');
    });
  });
});
