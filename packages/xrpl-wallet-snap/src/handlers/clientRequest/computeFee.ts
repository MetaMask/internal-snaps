import { FeeType } from '@metamask/keyring-api';
import type { Logger } from '@metamask/snap-networks-utils';
import { BigNumber } from 'bignumber.js';

import { KnownCaip19Slip44IdMap } from '../../api';
import { NATIVE_ASSET_SYMBOL } from '../../constants';
import {
  InsufficientBalanceException,
  InsufficientBalanceToCoverBaseReserveException,
  InsufficientBalanceToCoverFeeException,
} from '../../services/transaction';
import type { TransactionService } from '../../services/transaction/TransactionService';
import { isSlip44Id } from '../../utils';
import { toDisplayBalance } from '../../utils/currency';
import type {
  AccountResolver,
  ResolvedActivatedAccount,
} from '../accountResolver';
import type {
  ComputeFeeJsonRpcRequest,
  ComputeFeeJsonRpcResponse,
} from './api';
import {
  ComputeFeeJsonRpcRequestStruct,
  ComputeFeeJsonRpcResponseStruct,
} from './api';
import { BaseClientRequestHandler } from './base/base';

export class ComputeFeeHandler extends BaseClientRequestHandler<
  ComputeFeeJsonRpcRequest,
  ComputeFeeJsonRpcResponse
> {
  readonly #transactionService: TransactionService;

  constructor({
    logger,
    accountResolver,
    transactionService,
  }: {
    logger: Logger;
    accountResolver: AccountResolver;
    transactionService: TransactionService;
  }) {
    const prefixedLogger = logger.withPrefix('[💰 ComputeFeeHandler]');
    super({
      accountResolver,
      logger: prefixedLogger,
      requestStruct: ComputeFeeJsonRpcRequestStruct,
      responseStruct: ComputeFeeJsonRpcResponseStruct,
    });
    this.#transactionService = transactionService;
  }

  /**
   * Computes the fee for a swap envelope built by MetaMask CrossChain API and consumed by {@link SignAndSendTransactionHandler}.
   *
   * TODO: XRPL swaps are not supported yet; {@link TransactionService.createValidatedSwapTransaction}
   * always rejects. Kept so the RPC method remains available on this snap.
   *
   * @param resolved - The resolved activated account and wallet ({@link ResolvedActivatedAccount}).
   * @param request - The JSON-RPC request containing transaction details.
   * @param request.params.transaction - Encoded unsigned transaction.
   * @param request.params.scope - The CAIP-2 chain ID.
   * @returns Fee entries for the client ({@link ComputeFeeJsonRpcResponse}).
   */
  protected async execute(
    resolved: ResolvedActivatedAccount,
    request: ComputeFeeJsonRpcRequest,
  ): Promise<ComputeFeeJsonRpcResponse> {
    const { onChainAccount } = resolved;
    const { transaction: encodedTransaction, scope } = request.params;

    try {
      const transaction =
        await this.#transactionService.createValidatedSwapTransaction({
          transaction: encodedTransaction,
          scope,
          onChainAccount,
        });

      return [
        {
          type: FeeType.Base,
          asset: {
            unit: NATIVE_ASSET_SYMBOL,
            type: KnownCaip19Slip44IdMap[scope],
            amount: toDisplayBalance(transaction.fee),
            fungible: true as const,
          },
        },
      ];
    } catch (error) {
      if (
        (error instanceof InsufficientBalanceException &&
          isSlip44Id(error.assetId)) ||
        error instanceof InsufficientBalanceToCoverFeeException ||
        error instanceof InsufficientBalanceToCoverBaseReserveException
      ) {
        return [
          {
            type: FeeType.Base,
            asset: {
              unit: NATIVE_ASSET_SYMBOL,
              type: KnownCaip19Slip44IdMap[scope],
              // We account for the spendable balance in the returned required balance since the clients do not.
              // This is a workaround to avoid the clients failing at sign time before we actually display the reserve balance in the swaps/send UI.
              amount: toDisplayBalance(
                onChainAccount.nativeRawBalance.plus(
                  new BigNumber(error.required).minus(
                    new BigNumber(error.balance),
                  ),
                ),
              ),
              fungible: true as const,
            },
          },
        ];
      }
      throw error;
    }
  }
}
