import { TransactionType } from '@metamask/keyring-api';
import { InternalError } from '@metamask/snaps-sdk';

import { analyticsService, keyring } from '../../../../snapContext';
import { Network } from '../../../constants/solana';
import { MOCK_SOLANA_KEYRING_ACCOUNT_0 } from '../../../test/mocks/solana-keyring-accounts';
import { onTransactionAdded } from './onTransactionAdded';
import { onTransactionApproved } from './onTransactionApproved';
import { onTransactionRejected } from './onTransactionRejected';
import { ScheduleBackgroundEventMethod } from './ScheduleBackgroundEventMethod';

describe('transaction background events', () => {
  const origin = 'https://example.com';
  const account = MOCK_SOLANA_KEYRING_ACCOUNT_0;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(keyring, 'getAccountOrThrow').mockResolvedValue(account);
    vi.spyOn(analyticsService, 'trackTransactionAdded');
    vi.spyOn(analyticsService, 'trackTransactionApproved');
    vi.spyOn(analyticsService, 'trackTransactionRejected');
  });

  it.each([
    {
      handler: onTransactionApproved,
      method: ScheduleBackgroundEventMethod.OnTransactionApproved,
      track: 'trackTransactionApproved',
    },
    {
      handler: onTransactionRejected,
      method: ScheduleBackgroundEventMethod.OnTransactionRejected,
      track: 'trackTransactionRejected',
    },
  ] as const)(
    'forwards the security properties carried by $method',
    async ({ handler, method, track }) => {
      const securityProperties = {
        securityAlertResponse: 'Warning',
        securityAlertReason: 'honeypot',
        securityAlertDescription:
          'Security alert: The account invests funds in a token that is part of an orchestrated honeypot scheme',
      };

      await handler({
        request: {
          id: '1',
          jsonrpc: '2.0',
          method,
          params: {
            accountId: account.id,
            metadata: {
              scope: Network.Mainnet,
              origin,
              transactionType: TransactionType.Send,
              securityProperties,
            },
          },
        },
      });

      expect(analyticsService[track]).toHaveBeenCalledWith({
        origin,
        accountType: account.type,
        chainIdCaip: Network.Mainnet,
        transactionType: TransactionType.Send,
        ...securityProperties,
      });
    },
  );

  it.each([
    {
      handler: onTransactionAdded,
      method: ScheduleBackgroundEventMethod.OnTransactionAdded,
      track: 'trackTransactionAdded',
    },
    {
      handler: onTransactionApproved,
      method: ScheduleBackgroundEventMethod.OnTransactionApproved,
      track: 'trackTransactionApproved',
    },
    {
      handler: onTransactionRejected,
      method: ScheduleBackgroundEventMethod.OnTransactionRejected,
      track: 'trackTransactionRejected',
    },
  ] as const)('tracks $method', async ({ handler, method, track }) => {
    await handler({
      request: {
        id: '1',
        jsonrpc: '2.0',
        method,
        params: {
          accountId: account.id,
          metadata: {
            scope: Network.Mainnet,
            origin,
            transactionType: TransactionType.Send,
          },
        },
      },
    });

    expect(keyring.getAccountOrThrow).toHaveBeenCalledWith(account.id);
    expect(analyticsService[track]).toHaveBeenCalledWith({
      origin,
      accountType: account.type,
      chainIdCaip: Network.Mainnet,
      transactionType: TransactionType.Send,
    });
  });

  it.each([
    {
      handler: onTransactionAdded,
      method: ScheduleBackgroundEventMethod.OnTransactionAdded,
      track: 'trackTransactionAdded',
    },
    {
      handler: onTransactionApproved,
      method: ScheduleBackgroundEventMethod.OnTransactionApproved,
      track: 'trackTransactionApproved',
    },
    {
      handler: onTransactionRejected,
      method: ScheduleBackgroundEventMethod.OnTransactionRejected,
      track: 'trackTransactionRejected',
    },
  ] as const)(
    'wraps $method failures in an internal error',
    async ({ handler, method, track }) => {
      vi.spyOn(keyring, 'getAccountOrThrow').mockRejectedValue(
        new Error('account not found'),
      );

      await expect(
        handler({
          request: {
            id: '1',
            jsonrpc: '2.0',
            method,
            params: {
              accountId: account.id,
              metadata: {
                scope: Network.Mainnet,
                origin,
                transactionType: TransactionType.Send,
              },
            },
          },
        }),
      ).rejects.toBeInstanceOf(InternalError);

      expect(analyticsService[track]).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      handler: onTransactionAdded,
      method: ScheduleBackgroundEventMethod.OnTransactionAdded,
    },
    {
      handler: onTransactionApproved,
      method: ScheduleBackgroundEventMethod.OnTransactionApproved,
    },
    {
      handler: onTransactionRejected,
      method: ScheduleBackgroundEventMethod.OnTransactionRejected,
    },
  ] as const)(
    'rejects a malformed $method request',
    async ({ handler, method }) => {
      await expect(
        handler({
          request: {
            id: '1',
            jsonrpc: '2.0',
            method,
            params: { accountId: 'not-a-uuid' },
          } as never,
        }),
      ).rejects.toBeInstanceOf(InternalError);

      expect(keyring.getAccountOrThrow).not.toHaveBeenCalled();
    },
  );
});
