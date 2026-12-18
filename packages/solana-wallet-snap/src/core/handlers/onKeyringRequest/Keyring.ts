import { SLIP10Node } from '@metamask/key-tree';
import {
  AccountCreationType,
  assertCreateAccountOptionIsSupported,
  ListAccountAssetsResponseStruct,
  SolAccountType,
  SolMethod,
  SolScope,
} from '@metamask/keyring-api';
import type {
  CreateAccountOptions,
  EntropySourceId,
  Pagination,
} from '@metamask/keyring-api';
import type {
  Balance,
  KeyringAccount,
  KeyringRequest,
  ResolvedAccountAddress,
  Transaction,
} from '@metamask/keyring-api';
import type {
  ExportAccountOptions,
  ExportedAccount,
  KeyringSnapRpc,
} from '@metamask/keyring-api/v2';
import {
  FailurePhase,
  UuidStruct,
  asStrictKeyringAccount,
} from '@metamask/snap-networks-utils';
import type {
  ExtendedKeyringAccount,
  IStateManager,
  Logger,
} from '@metamask/snap-networks-utils';
import type { CaipAssetType, JsonRpcRequest } from '@metamask/snaps-sdk';
import {
  InvalidParamsError,
  MethodNotFoundError,
  SnapError,
  UserRejectedRequestError,
} from '@metamask/snaps-sdk';
import { array, assert, is, StructError } from '@metamask/superstruct';
import type { CaipChainId } from '@metamask/utils';
import type { Signature } from '@solana/kit';
import { address as asAddress, getAddressDecoder } from '@solana/kit';
import bs58 from 'bs58';
import { sortBy } from 'lodash';

import snapManifest from '../../../../snap.manifest.json';
import type { ConfirmTransactionRequestResult } from '../../../features/confirmation/views/ConfirmTransactionRequest/types';
import { SolanaCaip19Tokens } from '../../constants/solana';
import type { Network } from '../../constants/solana';
import type {
  AccountsSynchronizer,
  AssetsService,
  TransactionsService,
} from '../../services';
import type { ConfirmationHandler } from '../../services/confirmation/ConfirmationHandler';
import type { UnencryptedStateValue } from '../../services/state/stateTypes';
import { SolanaWalletRequestStruct } from '../../services/wallet/structs';
import type {
  SolanaSignAndSendTransactionResponse,
  SolanaSignInResponse,
  SolanaSignMessageResponse,
  SolanaSignTransactionResponse,
} from '../../services/wallet/structs';
import type { WalletService } from '../../services/wallet/WalletService';
import {
  deriveSolanaKeypair,
  deriveSolanaKeypairFromCoinTypeNode,
} from '../../utils/deriveSolanaKeypair';
import { trackError } from '../../utils/errors';
import { tagFailurePhase } from '../../utils/failurePhase';
import { getBip32Entropy } from '../../utils/getBip32Entropy';
import {
  endTrace,
  listEntropySources,
  startTrace,
} from '../../utils/interface';
import {
  Base58Struct,
  DeleteAccountStruct,
  ExportAccountRequestStruct,
  GetAccounBalancesResponseStruct,
  GetAccountBalancesStruct,
  GetAccountStruct,
  ListAccountAssetsStruct,
  ListAccountTransactionsStruct,
  NetworkStruct,
} from '../../validation/structs';
import { validateRequest, validateResponse } from '../../validation/validators';
import type { SolanaKeyringRequest } from './structs';
import { SolanaKeyringRequestStruct } from './structs';

/**
 * A Solana address decoder that we can reuse across the class to avoid instantiating multiple decoders.
 */
const decoder = getAddressDecoder();

const SUPPORTED_SCOPES = snapManifest.initialPermissions['endowment:keyring']
  .capabilities.scopes as readonly Network[];

type SubmitRequestResult =
  | SolanaSignAndSendTransactionResponse
  | SolanaSignTransactionResponse
  | SolanaSignMessageResponse
  | SolanaSignInResponse;

export class SolanaKeyring implements KeyringSnapRpc {
  readonly #state: IStateManager<UnencryptedStateValue>;

  readonly #logger: Logger;

  readonly #transactionsService: TransactionsService;

  readonly #assetsService: AssetsService;

  readonly #walletService: WalletService;

  readonly #confirmationHandler: ConfirmationHandler;

  readonly #accountsSynchronizer: AccountsSynchronizer;

  readonly #traceNameBatch: string = 'Create Solana Account Batch';

  constructor({
    state,
    logger,
    transactionsService,
    assetsService,
    walletService,
    confirmationHandler,
    accountsSynchronizer,
  }: {
    state: IStateManager<UnencryptedStateValue>;
    logger: Logger;
    transactionsService: TransactionsService;
    assetsService: AssetsService;
    walletService: WalletService;
    confirmationHandler: ConfirmationHandler;
    accountsSynchronizer: AccountsSynchronizer;
  }) {
    this.#state = state;
    this.#logger = logger.withPrefix('[🔑 Keyring]');
    this.#transactionsService = transactionsService;
    this.#assetsService = assetsService;
    this.#walletService = walletService;
    this.#confirmationHandler = confirmationHandler;
    this.#accountsSynchronizer = accountsSynchronizer;
  }

  async #listAccounts(): Promise<ExtendedKeyringAccount[]> {
    try {
      const keyringAccounts =
        (await this.#state.getKey<UnencryptedStateValue['keyringAccounts']>(
          'keyringAccounts',
        )) ?? {};

      return sortBy(Object.values(keyringAccounts), ['entropySource', 'index']);
    } catch (error: any) {
      // Note: we intentionally do not log here. The public callers
      // (`getAccounts`, `createAccounts`, etc.) wrap calls to this helper in
      // their own try/catch with a function-level log call, so logging here
      // would produce duplicate `'Error listing accounts'` entries on every
      // failure. We still rewrite to a stable error message so existing
      // consumers keep their current observable behavior. The
      // original error is attached as `cause` to preserve the underlying
      // stack/details for debugging.
      throw new Error('Error listing accounts', { cause: error });
    }
  }

  async getAccount(accountId: string): Promise<KeyringAccount> {
    try {
      validateRequest({ accountId }, GetAccountStruct);

      const account = await this.getAccountOrThrow(accountId);

      return asStrictKeyringAccount(account);
    } catch (error: any) {
      this.#logger.error({ error }, 'Error getting account');
      throw new SnapError(error);
    }
  }

  /**
   * Gets all accounts from the state.
   *
   * @returns The accounts.
   */
  async getAccounts(): Promise<KeyringAccount[]> {
    try {
      return (await this.#listAccounts()).map(asStrictKeyringAccount);
    } catch (error: any) {
      this.#logger.error({ error }, 'Error listing accounts');
      throw new SnapError(error);
    }
  }

  async getAccountOrThrow(accountId: string): Promise<ExtendedKeyringAccount> {
    const account = await this.#getAccount(accountId);
    if (!account) {
      throw new Error(`Account "${accountId}" not found`);
    }

    return account;
  }

  async #getAccount(
    accountId: string,
  ): Promise<ExtendedKeyringAccount | undefined> {
    return this.#state.getKey<ExtendedKeyringAccount>(
      `keyringAccounts.${accountId}`,
    );
  }

  #getDefaultDerivationPath(index: number): `m/${string}` {
    return `m/44'/501'/${index}'/0'`;
  }

  async #getDefaultEntropySource(): Promise<EntropySourceId> {
    const entropySources = await listEntropySources();
    const defaultEntropySource = entropySources.find(({ primary }) => primary);

    if (!defaultEntropySource) {
      throw new Error(
        'No default entropy source found - this can never happen',
      );
    }

    return defaultEntropySource.id;
  }

  #buildKeyringAccount({
    id,
    entropySource,
    derivationPath,
    index,
    publicKeyBytes,
  }: {
    id: string;
    entropySource: EntropySourceId;
    derivationPath: `m/${string}`;
    index: number;
    publicKeyBytes: Uint8Array;
  }): ExtendedKeyringAccount {
    const address = decoder.decode(publicKeyBytes.slice(1));

    return {
      id,
      entropySource,
      derivationPath,
      index,
      type: SolAccountType.DataAccount,
      address,
      scopes: [SolScope.Mainnet, SolScope.Testnet, SolScope.Devnet],
      options: {
        entropySource,
        derivationPath,
        index,
      },
      methods: [
        SolMethod.SignAndSendTransaction,
        SolMethod.SignTransaction,
        SolMethod.SignMessage,
        SolMethod.SignIn,
      ],
    };
  }

  async createAccounts(
    options: CreateAccountOptions,
  ): Promise<KeyringAccount[]> {
    try {
      assertCreateAccountOptionIsSupported(options, [
        `${AccountCreationType.Bip44DeriveIndex}`,
        `${AccountCreationType.Bip44DeriveIndexRange}`,
        `${AccountCreationType.Bip44Discover}`,
      ]);

      await startTrace(this.#traceNameBatch);

      // Get entropy source
      const entropySource =
        options.entropySource ?? (await this.#getDefaultEntropySource());

      // Fetch coin-type entropy and list existing accounts in parallel.
      // For Bip44Discover this also eliminates the previous double-entropy fetch:
      // the activity-check address is derived locally from the coin-type node
      // instead of making a separate snap_getBip32Entropy call at the full path.
      const [coinTypeNodeJson, allAccountsList] = await Promise.all([
        getBip32Entropy({
          entropySource,
          path: ['m', "44'", "501'"],
          curve: 'ed25519',
        }),
        this.#listAccounts(),
      ]);
      const coinTypeNode = await SLIP10Node.fromJSON(coinTypeNodeJson);

      // For discovery, only create the account if it has on-chain activity. No
      // activity means we've reached the end of the discoverable accounts, so we
      // return nothing and the client stops discovering.
      if (
        options.type === AccountCreationType.Bip44Discover &&
        !(await this.#hasOnChainActivity(coinTypeNode, options.groupIndex))
      ) {
        await endTrace(this.#traceNameBatch);
        return [];
      }

      // Map existing accounts by group index
      const allAccounts = new Map<number, ExtendedKeyringAccount>();
      for (const account of allAccountsList) {
        if (account.entropySource === entropySource) {
          allAccounts.set(account.index, account);
        }
      }

      // Create a range of group indexes to create accounts for
      let range;
      if (options.type === AccountCreationType.Bip44DeriveIndexRange) {
        range = options.range;
      } else {
        // Bip44DeriveIndex | Bip44Discover — a single group index. Ranges are
        // inclusive, so `from` and `to` are the same.
        range = { from: options.groupIndex, to: options.groupIndex };
      }

      // Create new accounts in memory, then flush all to state in one call
      let createdCount = 0;
      const newAccounts: Record<string, ExtendedKeyringAccount> = {};
      for (let groupIndex = range.from; groupIndex <= range.to; groupIndex++) {
        if (!allAccounts.has(groupIndex)) {
          const id = globalThis.crypto.randomUUID();
          const derivationPath = this.#getDefaultDerivationPath(groupIndex);

          // Derive keypair locally using key-tree (no additional snap API call)
          const { publicKeyBytes } = await deriveSolanaKeypairFromCoinTypeNode({
            coinTypeNode,
            accountIndex: groupIndex,
          });

          const solanaKeyringAccount = this.#buildKeyringAccount({
            id,
            entropySource,
            derivationPath,
            index: groupIndex,
            publicKeyBytes,
          });

          // Keep track of the new account in our local map to be able to return the full list
          // of accounts at the end, sorted by group index.
          allAccounts.set(groupIndex, solanaKeyringAccount);

          // Save the account in the snap state (defer actual saving until the end of the
          // loop to minimize state writes).
          newAccounts[id] = solanaKeyringAccount;

          createdCount += 1;
        }
      }

      // Single state write for all new accounts
      await this.#state.setKeyWith<Record<string, ExtendedKeyringAccount>>(
        'keyringAccounts',
        (accounts) => ({
          ...accounts,
          ...newAccounts,
        }),
      );

      await endTrace(this.#traceNameBatch);

      // Assemble final result: all accounts sorted by group index
      const result: KeyringAccount[] = [];
      for (let groupIndex = range.from; groupIndex <= range.to; groupIndex++) {
        const account = allAccounts.get(groupIndex);
        if (account) {
          result.push(asStrictKeyringAccount(account));
        }
      }

      this.#logger.info(
        `Created ${createdCount} new accounts, returned ${result.length} total accounts`,
      );

      return result;
    } catch (error: any) {
      this.#logger.error({ error }, 'Error creating accounts batch');
      throw new SnapError(error);
    }
  }

  async #deleteAccountFromState(accountId: string): Promise<void> {
    await this.#state.deleteKeys([
      `keyringAccounts.${accountId}`,
      `transactions.${accountId}`,
    ]);
  }

  async deleteAccount(accountId: string): Promise<void> {
    try {
      validateRequest({ accountId }, DeleteAccountStruct);

      await this.#deleteAccountFromState(accountId);
    } catch (error: any) {
      this.#logger.error({ error }, 'Error deleting account');
      throw new SnapError(error);
    }
  }

  /**
   * Returns the list of assets for the given account in all Solana networks.
   * Fetches live data from the RPC nodes: it is the fallback path used when
   * the AssetsController cannot serve the client.
   *
   * @param accountId - The id of the account.
   * @returns CAIP-19 assets ids.
   */
  async getAccountAssets(accountId: string): Promise<CaipAssetType[]> {
    try {
      validateRequest({ accountId }, ListAccountAssetsStruct);

      const account = await this.getAccountOrThrow(accountId);

      const assets =
        await this.#assetsService.fetchAccountAssetsFromRpc(account);

      const result = assets
        // Remove token assets with zero balance
        .filter(
          (asset) =>
            asset.id.endsWith(SolanaCaip19Tokens.SOL) ||
            Number(asset.balance.amount) > 0,
        )
        .map((asset) => asset.id);

      validateResponse(result, ListAccountAssetsResponseStruct);
      return result;
    } catch (error: any) {
      this.#logger.error({ error }, 'Error listing account assets');
      throw new SnapError(error);
    }
  }

  /**
   * Returns the balances and metadata of the given account for the given assets.
   * Fetches live data from the RPC nodes: it is the fallback path used when
   * the AssetsController cannot serve the client.
   *
   * @param accountId - The id of the account.
   * @param assets - The assets to get the balances for (CAIP-19 ids).
   * @returns The balances and metadata of the account for the given assets.
   */
  async getAccountBalances(
    accountId: string,
    assets: CaipAssetType[],
  ): Promise<Record<CaipAssetType, Balance>> {
    try {
      validateRequest({ accountId, assets }, GetAccountBalancesStruct);

      const account = await this.getAccountOrThrow(accountId);

      const assetsList =
        await this.#assetsService.fetchAccountAssetsFromRpc(account);

      const assetsToUse = assetsList
        .filter((asset) => assets.includes(asset.id))
        // Remove token assets with zero balance
        .filter(
          (asset) =>
            asset.id.endsWith(SolanaCaip19Tokens.SOL) ||
            Number(asset.balance.amount) > 0,
        );

      const result = assetsToUse.reduce<Record<CaipAssetType, Balance>>(
        (acc, asset) => {
          acc[asset.id] = {
            unit: asset.metadata.symbol,
            amount: asset.balance.amount,
          };
          return acc;
        },
        {},
      );

      validateResponse(result, GetAccounBalancesResponseStruct);
      return result;
    } catch (error: any) {
      this.#logger.error({ error }, 'Error getting account balances');
      throw new SnapError(error);
    }
  }

  async submitRequest(request: KeyringRequest): Promise<SubmitRequestResult> {
    const { request: solanaRequest, account } =
      await this.#validateSubmitRequest(request);

    const context = await this.#confirmSubmitRequest(solanaRequest, account);

    const { method, params } = solanaRequest.request;

    // Failures the wallet service does not tag itself, e.g. from pre-sign
    // steps or response assembly, fall back to the snap RPC phase. Errors the
    // wallet service already tagged, such as broadcast failures, pass through.
    try {
      switch (method) {
        case SolMethod.SignAndSendTransaction: {
          const { transaction: base64EncodedTransaction, options } = params;
          return await this.#walletService.signAndSendTransaction(
            account,
            base64EncodedTransaction,
            solanaRequest.scope,
            solanaRequest.origin,
            options,
            undefined,
            context?.securityProperties,
          );
        }
        case SolMethod.SignTransaction: {
          this.#validateAccountAddress(account, solanaRequest);
          const { transaction, options } = params;
          return await this.#walletService.signTransaction(
            account,
            transaction,
            solanaRequest.scope,
            solanaRequest.origin,
            options,
          );
        }
        case SolMethod.SignMessage: {
          this.#validateAccountAddress(account, solanaRequest);
          const { message } = params;
          return await this.#walletService.signMessage(account, message);
        }
        case SolMethod.SignIn:
          return await this.#walletService.signIn(account, params);
        default:
          throw new MethodNotFoundError(
            `Unsupported method: ${method}`,
          ) as unknown as Error;
      }
    } catch (error) {
      throw tagFailurePhase(error, FailurePhase.SnapRpc);
    }
  }

  /**
   * Validates a keyring request before it is confirmed and executed.
   *
   * Failures are tagged with the validation phase, so clients can tell
   * malformed requests, unknown accounts and unauthorized scopes or methods
   * apart from failures in later stages of a dApp transaction.
   *
   * @param request - The keyring request to validate.
   * @returns The validated request and the account it targets.
   */
  async #validateSubmitRequest(request: KeyringRequest): Promise<{
    request: SolanaKeyringRequest;
    account: ExtendedKeyringAccount;
  }> {
    try {
      assert(request, SolanaKeyringRequestStruct);

      const {
        request: { method, params },
        scope,
        account: accountId,
      } = request;

      const account = await this.getAccountOrThrow(accountId);

      if (!account.scopes.includes(scope)) {
        throw new Error(`Scope "${scope}" is not allowed for this account`);
      }

      if (!account.methods.includes(method)) {
        throw new Error(`Method "${method}" is not allowed for this account`);
      }

      if ('scope' in params && scope !== params.scope) {
        throw new Error(
          `Scope "${scope}" does not match "${params.scope}" in request.params`,
        );
      }

      assert(scope, NetworkStruct);

      return { request, account };
    } catch (error) {
      throw tagFailurePhase(error, FailurePhase.Validation);
    }
  }

  /**
   * Confirms the request with the user before it is executed.
   *
   * Failures are tagged with the confirmation phase, so clients can tell
   * confirmation problems apart from failures in other stages of a dApp
   * transaction. A rejection is rethrown with its original 4001 code and
   * message, tagged as a confirmation failure.
   *
   * The confirmation handlers validate the request payload once more before
   * showing the dialog; such a struct failure means a malformed payload, so it
   * is tagged with the validation phase instead.
   *
   * @param request - The validated keyring request.
   * @param account - The account the request targets.
   * @returns The confirmation context, carrying the security verdict the user
   * saw, if any.
   */
  async #confirmSubmitRequest(
    request: SolanaKeyringRequest,
    account: ExtendedKeyringAccount,
  ): Promise<ConfirmTransactionRequestResult['context'] | undefined> {
    try {
      const { confirmed, context } =
        await this.#confirmationHandler.handleKeyringRequest(request, account);

      if (!confirmed) {
        throw new UserRejectedRequestError() as unknown as Error;
      }

      return context;
    } catch (error) {
      if (error instanceof StructError) {
        throw tagFailurePhase(error, FailurePhase.Validation);
      }

      throw tagFailurePhase(error, FailurePhase.Confirmation);
    }
  }

  /**
   * Validates that the account address in the request parameters matches the signing account.
   * This prevents unauthorized account usage and authorization bypass.
   *
   * Failures are tagged with the validation phase, so clients can tell address
   * problems apart from failures in later stages of a dApp transaction.
   *
   * @param account - The account used for signing.
   * @param request - The request containing the account address to validate.
   * @throws If the account address is invalid or doesn't match the signing account.
   */
  #validateAccountAddress(
    account: ExtendedKeyringAccount,
    request: KeyringRequest,
  ): void {
    const { address } = account;

    const { account: requestAccount } = request.request.params as {
      account: { address: string };
    };

    try {
      asAddress(requestAccount.address);
    } catch {
      throw tagFailurePhase(
        new Error('Invalid Solana address format'),
        FailurePhase.Validation,
      );
    }

    // Check that the account address in the request parameters matches the account used for signing
    // If it doesn't match, throw the same error MM throws when the account is not authorized
    if (requestAccount.address !== address) {
      throw tagFailurePhase(
        new Error(
          'The requested account and/or method has not been authorized by the user.',
        ),
        FailurePhase.Validation,
      );
    }
  }

  /**
   * Bootstrap the transactions for the given account.
   *
   * @param accountId - The id of the account.
   * @param pagination - The pagination options.
   * @param pagination.limit - The limit of the transactions to fetch.
   * @param pagination.next - The next signature to fetch from.
   * @returns The transactions for the given account.
   */
  async getAccountTransactions(
    accountId: string,
    pagination: Pagination,
  ): Promise<{
    data: Transaction[];
    next: Signature | null;
  }> {
    try {
      validateRequest({ accountId, pagination }, ListAccountTransactionsStruct);
      const { limit, next } = pagination;

      const keyringAccount = await this.#getAccount(accountId);

      if (!keyringAccount) {
        throw new Error('Account not found');
      }

      const transactions = await this.#transactionsService.findByAccounts([
        keyringAccount,
      ]);

      // Find the starting index based on the 'next' signature
      const startIndex = next
        ? transactions.findIndex((tx) => tx.id === next)
        : 0;

      // Get transactions from startIndex to startIndex + limit
      const accountTransactions = transactions.slice(
        startIndex,
        startIndex + limit,
      );

      // Determine the next signature for pagination
      const hasMore = startIndex + pagination.limit < transactions.length;
      const nextSignature = hasMore
        ? ((transactions[startIndex + pagination.limit]?.id as Signature) ??
          null)
        : null;

      return {
        data: accountTransactions,
        next: nextSignature,
      };
    } catch (error: any) {
      this.#logger.error({ error }, 'Error listing account transactions');
      throw new SnapError(error);
    }
  }

  /**
   * Resolves the address of an account from a signing request.
   *
   * This is required by the routing system of MetaMask to dispatch
   * incoming non-EVM dapp signing requests.
   *
   * @param scope - Request's scope (CAIP-2).
   * @param request - Signing request object.
   * @returns A Promise that resolves to the account address that must
   * be used to process this signing request, or null if none candidates
   * could be found.
   */
  async resolveAccountAddress(
    scope: CaipChainId,
    request: JsonRpcRequest,
  ): Promise<ResolvedAccountAddress | null> {
    try {
      assert(scope, NetworkStruct);
      const { method, params } = request;

      const requestWithoutCommonHeader = { method, params };
      assert(requestWithoutCommonHeader, SolanaWalletRequestStruct);

      const allAccounts = await this.#listAccounts();

      const caip10Address = await this.#walletService.resolveAccountAddress(
        allAccounts,
        scope,
        requestWithoutCommonHeader,
      );

      return { address: caip10Address };
    } catch (error: any) {
      await trackError(error);
      this.#logger.error({ error }, 'Error resolving account address');
      return null;
    }
  }

  /**
   * Checks whether the account at the given BIP-44 group index has any on-chain
   * activity across the supported scopes. Drives `bip44:discover` account
   * creation in {@link createAccounts}.
   *
   * The address is derived locally from the pre-fetched coin-type node, avoiding
   * a second `snap_getBip32Entropy` call for the full derivation path.
   *
   * @param coinTypeNode - The SLIP-10 node at `m/44'/501'`, already fetched by the caller.
   * @param groupIndex - The group index to check for on-chain activity.
   * @returns `true` if the derived address has at least one signature on any
   * supported scope, `false` otherwise.
   */
  async #hasOnChainActivity(
    coinTypeNode: SLIP10Node,
    groupIndex: number,
  ): Promise<boolean> {
    const { publicKeyBytes } = await deriveSolanaKeypairFromCoinTypeNode({
      coinTypeNode,
      accountIndex: groupIndex,
    });
    const address = decoder.decode(publicKeyBytes.slice(1));

    const scopeSignatures = await Promise.all(
      SUPPORTED_SCOPES.map(async (scope) =>
        this.#transactionsService.fetchLatestSignatures(scope, address, {
          limit: 1,
        }),
      ),
    );

    return scopeSignatures.some((signatures) => signatures.length > 0);
  }

  /**
   * Endpoint that the client can use to inform the snap that certain accounts are selected.
   *
   * @param accountIds - The ids of the accounts to set as selected.
   */
  async setSelectedAccounts(accountIds: string[]): Promise<void> {
    validateRequest(accountIds, array(UuidStruct));

    const accounts = await this.#listAccounts();
    const existingIds = new Set(accounts.map((account) => account.id));
    if (!accountIds.every((id) => existingIds.has(id))) {
      throw new InvalidParamsError(
        'Account IDs were not part of existing accounts.',
      );
    }

    try {
      await this.#accountsSynchronizer.synchronize(
        accounts.filter((account) => accountIds.includes(account.id)),
      );
    } catch (error) {
      // Sync runs in the background: its failure must not fail the selection.
      this.#logger.error({ error }, 'Error synchronizing selected accounts');
    }
  }

  /**
   * Exports an account from the state. This is used to export the private key of an account.
   * This method is only triggered by the client when the user requests to export the private key of an account.
   *
   * @param accountId - The id of the account to export.
   * @param options - The options for the export.
   * @returns The exported account.
   */
  async exportAccount(
    accountId: string,
    options?: ExportAccountOptions,
  ): Promise<ExportedAccount> {
    validateRequest({ accountId, options }, ExportAccountRequestStruct);

    const account = await this.getAccountOrThrow(accountId);

    const encoding = options?.encoding ?? 'base58';
    if (encoding !== 'base58') {
      throw new Error('Only base58 private key export is supported');
    }

    try {
      const { privateKeyBytes, publicKeyBytes } = await deriveSolanaKeypair({
        entropySource: account.entropySource,
        derivationPath: account.derivationPath,
      });

      // Solana convention: 64-byte secret key = seed(32) || publicKey(32).
      // publicKeyBytes is 33 bytes due to the SLIP-10 0x00 prefix; strip it.
      const secretKey = new Uint8Array(64);

      secretKey.set(privateKeyBytes, 0);
      secretKey.set(publicKeyBytes.slice(1), 32);

      const privateKey = bs58.encode(secretKey);

      // SECURITY: Use a boolean `is` check rather than an asserting validator
      // here. A `StructError` thrown on failure would embed the offending value
      // — the private key itself — in its message, leaking it into logs and to
      // the caller. `is` returns a boolean, so we throw a value-free message.
      if (!is(privateKey, Base58Struct)) {
        throw new Error('Derived private key failed encoding validation');
      }

      return {
        type: 'private-key',
        encoding,
        privateKey,
      };
    } catch (error: any) {
      const errorMsg = 'Error exporting account';
      this.#logger.error(errorMsg);
      throw new SnapError(errorMsg);
    }
  }
}
