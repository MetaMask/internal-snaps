import type { Logger } from '@metamask/snap-networks-utils';

import type { KnownCaip2ChainId } from '../../api';
import { logger } from '../../utils/logger';
import { TransactionSendException } from '../network/exceptions';
import { RelaySubmitResponseStruct } from './api';

/**
 * Submits user-signed envelopes to the relay, which wraps them in a fee-bump and submits them.
 *
 * DRAFT: the endpoint and request body are placeholders (see `config.ts`, `STELLAR_RELAY_URL`).
 * Not yet wrapped in a fetch policy: `FetchPolicyService` in `@metamask/snap-networks-utils` is a
 * closed union with no relay entry, so retries and circuit-breaking are a follow-up.
 */
export class RelayClient {
  readonly #fetch: typeof globalThis.fetch;

  readonly #url: string;

  readonly #logger: Logger;

  constructor(
    { url }: { url: string },
    _fetch: typeof globalThis.fetch = globalThis.fetch,
    _logger: Logger = logger,
  ) {
    this.#fetch = _fetch;
    this.#url = url;
    this.#logger = _logger;
  }

  /**
   * Sends a signed inner transaction envelope to the relay.
   *
   * @param params - Options object.
   * @param params.transactionXdr - Base64 XDR of the user-signed envelope (not fee-bumped).
   * @param params.scope - CAIP-2 chain ID the envelope belongs to.
   * @returns The transaction hash reported by the relay.
   * @throws {TransactionSendException} When the relay request fails or its response is invalid.
   */
  async submitTransaction({
    transactionXdr,
    scope,
  }: {
    transactionXdr: string;
    scope: KnownCaip2ChainId;
  }): Promise<string> {
    try {
      const response = await this.#fetch(this.#url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // BLANK: request body contract (field names) to be agreed with the backend.
        body: JSON.stringify({ transaction: transactionXdr, scope }),
      });

      if (!response.ok) {
        throw new Error(`Relay responded with HTTP ${response.status}`);
      }

      const data: unknown = await response.json();
      const parsed = RelaySubmitResponseStruct.create(data);
      return parsed.hash;
    } catch (error: unknown) {
      this.#logger.error('Relay submission failed', error);
      throw new TransactionSendException(scope, 'relay_submit_failed', {
        cause: error,
      });
    }
  }
}
