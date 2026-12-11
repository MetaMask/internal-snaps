import type { Asset } from '@metamask/assets-controller';
import { KeyringEvent } from '@metamask/keyring-api';
import type { Transaction } from '@metamask/keyring-api';
import { emitSnapKeyringEvent } from '@metamask/keyring-snap-sdk';
import type { ExtendedKeyringAccount } from '@metamask/snap-networks-utils';
import { parseCaipAssetType } from '@metamask/utils';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { TOKEN_2022_PROGRAM_ADDRESS } from '@solana-program/token-2022';
import type { Address, Commitment, Signature, Slot } from '@solana/kit';
import { address as asAddress, signature as asSignature } from '@solana/kit';
import { get, groupBy } from 'lodash';

import { MAX_SUPPORTED_TRANSACTION_VERSION } from '../../constants/solana';
import type { Network } from '../../constants/solana';
import type { SolanaTransaction } from '../../types/solana';
import { trackError } from '../../utils/errors';
import type { AccountsService } from '../accounts';
import type { AssetsService } from '../assets/AssetsService';
import type { SolanaConnection } from '../connection';
import type { TransactionMapper } from './TransactionMapper';
import type { TransactionsRepository } from './TransactionsRepository';
import { isSpam } from './utils/isSpam';

export class TransactionsService {
  readonly #transactionsRepository: TransactionsRepository;

  readonly #transactionMapper: TransactionMapper;

  readonly #accountsService: AccountsService;

  readonly #assetsService: AssetsService;

  readonly #connection: SolanaConnection;

  constructor(
    transactionsRepository: TransactionsRepository,
    transactionMapper: TransactionMapper,
    accountsService: AccountsService,
    assetsService: AssetsService,
    connection: SolanaConnection,
  ) {
    this.#transactionsRepository = transactionsRepository;
    this.#transactionMapper = transactionMapper;
    this.#accountsService = accountsService;
    this.#assetsService = assetsService;
    this.#connection = connection;
  }

  async fetchBySignature(
    signature: string,
    account: ExtendedKeyringAccount,
    scope: Network,
  ): Promise<Transaction | null> {
    const transactionData = await this.#connection
      .getRpc(scope)
      .getTransaction(asSignature(signature), {
        encoding: 'json',
        maxSupportedTransactionVersion: MAX_SUPPORTED_TRANSACTION_VERSION,
      })
      .send();

    if (!transactionData) {
      return null;
    }

    return this.#transactionMapper.mapRpcTransaction(
      transactionData as SolanaTransaction,
      account,
      scope,
    );
  }

  /**
   * Fetches the transactions for the given assets.
   * Only fetches the transactions that are not already in the state.
   *
   * @param assets - The assets to fetch the transactions for.
   * @param options - The options for the fetch.
   * @param options.limit - The maximum number of transactions to fetch.
   * @returns The transactions for the given assets.
   */
  async fetchAssetsTransactions(
    assets: { accountId: string; asset: Asset }[],
    options?: {
      limit?: number;
    },
  ): Promise<Transaction[]> {
    const assetTypes = assets.map(({ asset }) => asset.id);

    const [accounts, assetsMetadata, savedTransactions] = await Promise.all([
      this.#accountsService.getAll(),
      this.#assetsService.getAssetsMetadata(assetTypes),
      this.#transactionsRepository.getAll(),
    ]);

    const findAccountById = (id: string): ExtendedKeyringAccount | undefined =>
      accounts.find((account) => account.id === id);

    const findLatestTransactionForAsset = async (
      accountId: string,
      asset: Asset,
    ): Promise<Transaction | null> => {
      const existingTransaction = savedTransactions
        .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
        .find(
          (tx) =>
            tx.account === accountId &&
            (tx.from.some((from) => asset.id === get(from, 'asset.type')) ||
              tx.to.some((to) => asset.id === get(to, 'asset.type'))),
        );

      if (!existingTransaction) {
        return null;
      }

      return existingTransaction;
    };

    const tokenAccountsByOwnerAndNetwork = new Map<
      string,
      Promise<Map<string, Address[]>>
    >();

    const getTokenAccounts = async (
      account: ExtendedKeyringAccount,
      network: Network,
    ): Promise<Map<string, Address[]>> => {
      const key = `${account.id}:${network}`;
      const cached = tokenAccountsByOwnerAndNetwork.get(key);
      if (cached) {
        return cached;
      }

      const request: Promise<Map<string, Address[]>> = (async () => {
        const rpc = this.#connection.getRpc(network);
        const responses = await Promise.allSettled(
          [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS].map(
            async (tokenProgram) =>
              rpc
                .getTokenAccountsByOwner(
                  asAddress(account.address),
                  { programId: tokenProgram },
                  { encoding: 'jsonParsed' },
                )
                .send(),
          ),
        );

        const accountsByMint = new Map<string, Address[]>();
        for (const response of responses) {
          if (response.status === 'rejected') {
            await trackError(response.reason);
            continue;
          }

          const { value } = response.value;
          for (const tokenAccount of value) {
            const { mint } = tokenAccount.account.data.parsed.info;
            const accountsForMint = accountsByMint.get(mint) ?? [];
            accountsForMint.push(tokenAccount.pubkey);
            accountsByMint.set(mint, accountsForMint);
          }
        }

        return accountsByMint;
      })();

      tokenAccountsByOwnerAndNetwork.set(key, request);
      return request;
    };

    type SignatureWithAsset = {
      signatureResponse: {
        signature: Signature;
        blockTime: number;
      };
      accountId: string;
      asset: Asset;
    };

    const fetchSignaturesForAsset = async ({
      accountId,
      asset,
    }: {
      accountId: string;
      asset: Asset;
    }): Promise<SignatureWithAsset[]> => {
      const network = asset.chainId as Network;
      const account = findAccountById(accountId);

      if (!account) {
        return [];
      }

      const { assetNamespace, assetReference } = parseCaipAssetType(asset.id);
      let addresses: Address[];
      if (assetNamespace === 'slip44') {
        addresses = [asAddress(account.address)];
      } else if (assetNamespace === 'token') {
        addresses =
          (await getTokenAccounts(account, network)).get(assetReference) ?? [];
      } else {
        // Unsupported asset namespaces (e.g. `nft`) have no signature source.
        return [];
      }

      const latestTransaction = await findLatestTransactionForAsset(
        accountId,
        asset,
      );

      const latestSignature = latestTransaction
        ? asSignature(latestTransaction.id)
        : undefined;

      const responses = await Promise.allSettled(
        addresses.map(async (address) => {
          const response = await this.#connection
            .getRpc(network)
            .getSignaturesForAddress(address, {
              limit: 5,
              ...(latestSignature ? { until: latestSignature } : {}),
            })
            .send();
          return response.map((item) => ({
            signatureResponse: {
              signature: item.signature,
              blockTime: Number(item.blockTime ?? 0),
            },
            accountId,
            asset,
          }));
        }),
      );

      const signatureResponses: SignatureWithAsset[][] = [];
      for (const response of responses) {
        if (response.status === 'rejected') {
          await trackError(response.reason);
          continue;
        }
        signatureResponses.push(response.value);
      }

      return signatureResponses.flat();
    };

    const signatures = (
      await Promise.all(assets.map(fetchSignaturesForAsset))
    ).flat();

    // If limit is provided, only fetch the most recent signatures with the limit
    const uniqueSignatures = [
      ...new Map(
        signatures.map(
          (item) =>
            [
              `${item.accountId}:${item.asset.chainId}:${item.signatureResponse.signature}`,
              item,
            ] as const,
        ),
      ).values(),
    ];

    const signaturesToFetch = options?.limit
      ? uniqueSignatures
          .sort(
            (a, b) =>
              (b.signatureResponse.blockTime ?? 0) -
              (a.signatureResponse.blockTime ?? 0),
          )
          .slice(0, options.limit)
      : uniqueSignatures;

    type TransactionWithAsset = {
      transaction: SolanaTransaction | null;
      accountId: string;
      asset: Asset;
    };

    const fetchTransaction = async (
      signatureWithAsset: SignatureWithAsset,
    ): Promise<TransactionWithAsset | null> => {
      try {
        const { signatureResponse, accountId, asset } = signatureWithAsset;
        const transaction = await this.#connection
          .getRpc(asset.chainId as Network)
          .getTransaction(asSignature(signatureResponse.signature), {
            encoding: 'json',
            maxSupportedTransactionVersion: MAX_SUPPORTED_TRANSACTION_VERSION,
          })
          .send();
        return {
          transaction: transaction as SolanaTransaction | null,
          accountId,
          asset,
        };
      } catch (error) {
        await trackError(error);
        return null;
      }
    };

    const transactions = (
      await Promise.all(signaturesToFetch.map(fetchTransaction))
    ).filter((item) => item !== null);

    const mapTransaction = async (
      transactionWithAsset: TransactionWithAsset,
    ): Promise<Transaction | null> => {
      const { transaction, accountId, asset } = transactionWithAsset;
      if (!transaction) {
        return null;
      }
      const account = findAccountById(accountId);
      if (!account) {
        return null;
      }
      return this.#transactionMapper.mapRpcTransaction(
        transaction,
        account,
        asset.chainId as Network,
        assetsMetadata,
      );
    };

    const mappedTransactions = (
      await Promise.all(transactions.map(mapTransaction))
    )
      .filter((item) => item !== null)
      .filter((item) => {
        const account = findAccountById(item.account);
        if (!account) {
          return false;
        }
        return !isSpam(item, account);
      });

    return mappedTransactions;
  }

  async fetchLatestSignatures(
    scope: Network,
    address: Address,
    config?: {
      /** start searching backwards from this transaction signature. If not provided the search starts from the top of the highest max confirmed block. */
      before?: Signature;
      commitment?: Exclude<Commitment, 'processed'>;
      /** maximum transaction signatures to return (between 1 and 1,000). Default: 1000 */
      limit?: number;
      /** The minimum slot that the request can be evaluated at */
      minContextSlot?: Slot;
      /** search until this transaction signature, if found before limit reached */
      until?: Signature;
    },
  ): Promise<Signature[]> {
    const signatureResponses = await this.#connection
      .getRpc(scope)
      .getSignaturesForAddress(address, config)
      .send();
    const signatures = signatureResponses.map(({ signature }) => signature);

    return signatures;
  }

  async findByAccounts(
    accounts: ExtendedKeyringAccount[],
  ): Promise<Transaction[]> {
    const transactions = await Promise.all(
      accounts.map(async (account) =>
        this.#transactionsRepository.findByAccountId(account.id),
      ),
    );

    return transactions.flat();
  }

  async save(transaction: Transaction): Promise<void> {
    await this.saveMany([transaction]);
  }

  async saveMany(transactions: Transaction[]): Promise<void> {
    await this.#transactionsRepository.saveMany(transactions);

    const transactionsByAccountId = groupBy(transactions, 'account');

    await emitSnapKeyringEvent(snap, KeyringEvent.AccountTransactionsUpdated, {
      transactions: transactionsByAccountId,
    });
  }
}
