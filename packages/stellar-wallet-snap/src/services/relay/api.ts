import { object, string } from '@metamask/superstruct';

/**
 * Response of the relay submit endpoint.
 * DRAFT / BLANK: the real relay response contract is not defined yet; only `hash` is assumed.
 */
export const RelaySubmitResponseStruct = object({
  hash: string(),
});

export type RelaySubmitResponse = typeof RelaySubmitResponseStruct.TYPE;
