import type { Logger } from '@metamask/snap-networks-utils';
import type { Struct } from '@metamask/superstruct';
import type { Json } from '@metamask/utils';
import { ensureError } from '@metamask/utils';

import type { KnownCaip2ChainId } from '../../api';
import { trackError } from '../../utils/errors';
import { validateRequest, validateResponse } from '../../utils/requestResponse';
import type {
  AccountResolver,
  ResolvedKeyringAndWalletOnly,
} from '../accountResolver';
import { RESOLVE_ACCOUNT_KEYRING_AND_WALLET } from '../accountResolver';
import { BaseHandler } from '../base';

/** Handles one keyring JSON-RPC method. */
export type IKeyringRequestHandler = {
  handle: (request: Json) => Promise<Json>;
};

/**
 * Loads the account and wallet, then runs the handler.
 * A failure is returned as `{ error }` instead of being thrown.
 */
export abstract class BaseKeyringHandler<
  Request extends Json & {
    scope: KnownCaip2ChainId;
    account: string;
    origin: string;
    request: { params: Json };
  },
  Response extends Json,
>
  extends BaseHandler<Request, Response>
  implements IKeyringRequestHandler
{
  readonly #accountResolver: AccountResolver;

  constructor({
    logger,
    accountResolver,
    loggerPrefix,
    requestStruct,
    responseStruct,
  }: {
    logger: Logger;
    accountResolver: AccountResolver;
    loggerPrefix: string;
    requestStruct: Struct<Request>;
    responseStruct: Struct<Response>;
  }) {
    super({
      logger: logger.withPrefix(loggerPrefix),
      requestStruct,
      responseStruct,
    });
    this.#accountResolver = accountResolver;
  }

  override async handle(rawRequest: Json): Promise<Response> {
    try {
      const request = validateRequest(rawRequest, this.requestStruct);
      const { account, wallet } = await this.resolveAccount(request);
      const result = await this.execute(request, { account, wallet });
      validateResponse(result, this.responseStruct);
      return result;
    } catch (error: unknown) {
      await trackError(error);
      return {
        error: ensureError(error).message,
      } as unknown as Response;
    }
  }

  protected async handleRequest(request: Request): Promise<Response> {
    const { account, wallet } = await this.resolveAccount(request);
    return await this.execute(request, { account, wallet });
  }

  protected abstract execute(
    request: Request,
    resolved: ResolvedKeyringAndWalletOnly,
  ): Promise<Response>;

  protected async resolveAccount(
    request: Request,
  ): Promise<ResolvedKeyringAndWalletOnly> {
    const { account: accountId } = request;
    return await this.#accountResolver.resolveAccount({
      accountId,
      options: RESOLVE_ACCOUNT_KEYRING_AND_WALLET,
    });
  }
}
