import { TransactionType } from '@metamask/keyring-api';
import {
  TransactionSecurityPropertiesStruct,
  UuidStruct,
} from '@metamask/snap-networks-utils';
import { InternalError } from '@metamask/snaps-sdk';
import type { OnCronjobHandler } from '@metamask/snaps-sdk';
import {
  assert,
  enums,
  literal,
  object,
  optional,
  string,
} from '@metamask/superstruct';

import { analyticsService, keyring } from '../../../../snapContext';
import logger from '../../../utils/logger';
import { NetworkStruct } from '../../../validation/structs';
import { ScheduleBackgroundEventMethod } from './ScheduleBackgroundEventMethod';

export const OnTransactionRejectedRequestStruct = object({
  id: string(),
  jsonrpc: literal('2.0'),
  method: literal(ScheduleBackgroundEventMethod.OnTransactionRejected),
  params: object({
    accountId: UuidStruct,
    metadata: object({
      scope: NetworkStruct,
      origin: string(),
      transactionType: enums(Object.values(TransactionType)),
      securityProperties: optional(TransactionSecurityPropertiesStruct),
    }),
  }),
});

/**
 * Handles side effects that need to happen when user rejects a transaction (= does not confirm it).
 *
 * @param args - The arguments object.
 * @param args.request - The request object containing transaction details.
 * @returns A promise that resolves when the side effects are complete.
 */
export const onTransactionRejected: OnCronjobHandler = async ({ request }) => {
  try {
    logger.info('[onTransactionRejected] Cronjob triggered', request);

    assert(request, OnTransactionRejectedRequestStruct);

    const { accountId, metadata } = request.params;

    // Resolve the account so an unknown account id still fails the cronjob.
    await keyring.getAccountOrThrow(accountId);

    await analyticsService.trackTransactionRejected({
      origin: metadata.origin,
      chainIdCaip: metadata.scope,
      transactionType: metadata.transactionType,
      ...metadata.securityProperties,
    });
  } catch (error) {
    logger.error(error);
    throw new InternalError(error as string) as Error;
  }
};
