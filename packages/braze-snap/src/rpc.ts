import type { OnClientRequestHandler } from '@metamask/snaps-sdk';
import { MethodNotFoundError } from '@metamask/snaps-sdk';

export const onClientRequest: OnClientRequestHandler = async () => {
  throw new MethodNotFoundError() as Error;
};
