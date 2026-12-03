import type { JsonRpcRequest } from '@metamask/utils';

import { mockBrazeBanner, mockBrazeSdk } from '../tests/braze';
import { stubSnap } from '../tests/snap';
import { BANNER_CUSTOM_EVENTS, SESSION_TIMEOUT_SECONDS } from './constants';
import { BrazeMethod, onClientRequest } from './rpc';
import { resetRuntime } from './runtime';
import { resetStorage } from './storage';

const PARAMS = {
  profileId: 'profile-id',
  config: {
    apiKey: '00000000-0000-0000-0000-000000000000',
    endpoint: 'sdk.iad-01.braze.com',
    appVersion: '13.0.0',
  },
};

/**
 * Call the client request handler.
 *
 * @param method - The method.
 * @param params - The params.
 * @returns The handler result.
 */
async function call(method: string, params: unknown): Promise<unknown> {
  return onClientRequest({
    request: {
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    } as JsonRpcRequest,
  });
}

describe('onClientRequest', () => {
  beforeEach(() => {
    resetRuntime();
    resetStorage();
    stubSnap();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('rejects unknown methods', async () => {
    await expect(call('wipeData', {})).rejects.toThrow(
      'The method does not exist / is not available.',
    );
  });

  describe('syncUser', () => {
    it('changes the user when it differs from the current one', async () => {
      const { changeUser } = mockBrazeSdk('other-profile-id');

      expect(await call(BrazeMethod.SyncUser, PARAMS)).toStrictEqual({
        flushed: true,
      });
      expect(changeUser).toHaveBeenCalledWith('profile-id');
    });

    it('returns flushed: false when the flush does not succeed', async () => {
      const { requestImmediateDataFlush } = mockBrazeSdk('profile-id');
      requestImmediateDataFlush.mockImplementation((onFlushed) =>
        onFlushed?.(false),
      );

      expect(await call(BrazeMethod.SyncUser, PARAMS)).toStrictEqual({
        flushed: false,
      });
    });

    it('keeps the current user when it is the same and flushes to renew sessions', async () => {
      const { changeUser, requestImmediateDataFlush } =
        mockBrazeSdk('profile-id');

      await call(BrazeMethod.SyncUser, PARAMS);

      expect(changeUser).not.toHaveBeenCalled();
      expect(requestImmediateDataFlush).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['missing params', undefined],
      ['an empty profile ID', { ...PARAMS, profileId: '' }],
      ['an empty language', { ...PARAMS, language: '' }],
      [
        'an endpoint with a path or scheme',
        {
          ...PARAMS,
          config: {
            ...PARAMS.config,
            endpoint: 'https://sdk.iad-01.braze.com/evil',
          },
        },
      ],
      [
        'an endpoint with credentials',
        {
          ...PARAMS,
          config: {
            ...PARAMS.config,
            endpoint: 'user:pass@sdk.iad-01.braze.com',
          },
        },
      ],
      [
        'an endpoint with invalid host syntax',
        {
          ...PARAMS,
          config: {
            ...PARAMS.config,
            endpoint: '[invalid',
          },
        },
      ],
      ['unknown fields', { ...PARAMS, extra: true }],
    ])('rejects %s', async (_, params) => {
      const { changeUser } = mockBrazeSdk();

      await expect(call(BrazeMethod.SyncUser, params)).rejects.toThrow(
        expect.objectContaining({ code: -32602 }),
      );
      expect(changeUser).not.toHaveBeenCalled();
    });

    describe('language', () => {
      it('sets the language before changeUser when there is no current user', async () => {
        const { setLanguage, changeUser } = mockBrazeSdk();

        await call(BrazeMethod.SyncUser, { ...PARAMS, language: 'fr' });

        expect(setLanguage).toHaveBeenCalledWith('fr');
        expect(setLanguage.mock.invocationCallOrder[0]).toBeLessThan(
          changeUser.mock.invocationCallOrder[0] as number,
        );
      });

      it('sets the language after changeUser when switching users', async () => {
        const { setLanguage, changeUser } = mockBrazeSdk('other-profile-id');

        await call(BrazeMethod.SyncUser, { ...PARAMS, language: 'fr' });

        expect(setLanguage).toHaveBeenCalledWith('fr');
        expect(changeUser.mock.invocationCallOrder[0]).toBeLessThan(
          setLanguage.mock.invocationCallOrder[0] as number,
        );
      });

      it('does not set the same language again while the session is active, and slides the window', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        const { setLanguage } = mockBrazeSdk();

        await call(BrazeMethod.SyncUser, { ...PARAMS, language: 'fr' });
        vi.advanceTimersByTime((SESSION_TIMEOUT_SECONDS - 60) * 1000);
        await call(BrazeMethod.SyncUser, { ...PARAMS, language: 'fr' });
        vi.advanceTimersByTime((SESSION_TIMEOUT_SECONDS - 60) * 1000);
        await call(BrazeMethod.SyncUser, { ...PARAMS, language: 'fr' });

        expect(setLanguage).toHaveBeenCalledTimes(1);
      });

      it('re-sets the language once the session window expires', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000_000);
        const { setLanguage } = mockBrazeSdk();

        await call(BrazeMethod.SyncUser, { ...PARAMS, language: 'fr' });
        vi.advanceTimersByTime(SESSION_TIMEOUT_SECONDS * 1000);
        await call(BrazeMethod.SyncUser, { ...PARAMS, language: 'fr' });

        expect(setLanguage).toHaveBeenCalledTimes(2);
      });

      it('re-sets the language on retry if the flush did not succeed', async () => {
        const { setLanguage, requestImmediateDataFlush } = mockBrazeSdk();
        requestImmediateDataFlush.mockImplementationOnce((onFlushed) =>
          onFlushed?.(false),
        );

        await call(BrazeMethod.SyncUser, { ...PARAMS, language: 'fr' });
        await call(BrazeMethod.SyncUser, { ...PARAMS, language: 'fr' });

        expect(setLanguage).toHaveBeenCalledTimes(2);
      });

      it('sets a changed language', async () => {
        const { setLanguage } = mockBrazeSdk();

        await call(BrazeMethod.SyncUser, { ...PARAMS, language: 'fr' });
        await call(BrazeMethod.SyncUser, { ...PARAMS, language: 'de' });

        expect(setLanguage.mock.calls).toStrictEqual([['fr'], ['de']]);
      });

      it('sets the language again for another user', async () => {
        const { setLanguage } = mockBrazeSdk();

        await call(BrazeMethod.SyncUser, { ...PARAMS, language: 'fr' });
        await call(BrazeMethod.SyncUser, {
          ...PARAMS,
          profileId: 'other-profile-id',
          language: 'fr',
        });

        expect(setLanguage).toHaveBeenCalledTimes(2);
      });

      it('tries again when the SDK does not accept the language', async () => {
        const { setLanguage } = mockBrazeSdk();
        setLanguage.mockReturnValueOnce(false);

        await call(BrazeMethod.SyncUser, { ...PARAMS, language: 'fr' });
        await call(BrazeMethod.SyncUser, { ...PARAMS, language: 'fr' });

        expect(setLanguage).toHaveBeenCalledTimes(2);
      });

      it('leaves the language unchanged when none is given', async () => {
        const { setLanguage } = mockBrazeSdk();

        await call(BrazeMethod.SyncUser, PARAMS);

        expect(setLanguage).not.toHaveBeenCalled();
      });
    });

    it('accepts custom endpoints, non-UUID test keys, and the logging flag', async () => {
      const { changeUser } = mockBrazeSdk();

      await call(BrazeMethod.SyncUser, {
        ...PARAMS,
        config: {
          ...PARAMS.config,
          apiKey: 'synthetic-test-key',
          endpoint: 'localhost:8080',
          enableLogging: true,
        },
      });

      expect(changeUser).toHaveBeenCalledWith('profile-id');
    });
  });

  describe('getBanner', () => {
    const bannerParams = {
      placementId: 'extension-wallet-home',
      profileId: 'profile-id',
      config: PARAMS.config,
    };

    it('returns null without refreshing when the SDK user does not match profileId', async () => {
      const sdk = mockBrazeSdk('other-profile');

      expect(await call(BrazeMethod.GetBanner, bannerParams)).toBeNull();
      expect(sdk.requestBannersRefresh).not.toHaveBeenCalled();
    });

    it('returns null when the user has not been identified yet', async () => {
      const sdk = mockBrazeSdk();

      expect(await call(BrazeMethod.GetBanner, bannerParams)).toBeNull();
      expect(sdk.requestBannersRefresh).not.toHaveBeenCalled();
    });

    it('refreshes and returns sanitized banner fields without HTML', async () => {
      const sdk = mockBrazeSdk('profile-id');
      sdk.getBanner.mockReturnValue(mockBrazeBanner());

      const banner = await call(BrazeMethod.GetBanner, bannerParams);

      expect(sdk.requestBannersRefresh).toHaveBeenCalledWith([
        'extension-wallet-home',
      ]);
      expect(banner).toStrictEqual({
        id: 'banner-1',
        placementId: 'extension-wallet-home',
        isControl: false,
        title: 'Swap',
        body: 'Try swaps',
        imageUrl: 'https://cdn.example/banner.png',
        ctaLabel: 'Open',
        deeplink: 'https://link.metamask.io/swap',
      });
    });

    it('rejects invalid getBanner params', async () => {
      await expect(
        call(BrazeMethod.GetBanner, { ...bannerParams, placementId: '' }),
      ).rejects.toThrow(expect.objectContaining({ code: -32602 }));
    });
  });

  describe('logBannerInteraction', () => {
    const interactionParams = {
      placementId: 'extension-wallet-home',
      bannerId: 'banner-1',
      profileId: 'profile-id',
      interaction: 'impression' as const,
      config: PARAMS.config,
    };

    it('returns logged: false when user does not match', async () => {
      const noUser = mockBrazeSdk();
      expect(
        await call(BrazeMethod.LogBannerInteraction, interactionParams),
      ).toStrictEqual({ logged: false, flushed: false });
      expect(noUser.logBannerImpressions).not.toHaveBeenCalled();
    });

    it('returns logged: false when banner is missing or bannerId differs', async () => {
      const noBanner = mockBrazeSdk('profile-id');
      expect(
        await call(BrazeMethod.LogBannerInteraction, interactionParams),
      ).toStrictEqual({ logged: false, flushed: false });
      expect(noBanner.logBannerImpressions).not.toHaveBeenCalled();

      noBanner.getBanner.mockReturnValue(
        mockBrazeBanner({ id: 'different-banner' }),
      );
      expect(
        await call(BrazeMethod.LogBannerInteraction, interactionParams),
      ).toStrictEqual({ logged: false, flushed: false });
      expect(noBanner.logBannerImpressions).not.toHaveBeenCalled();
    });

    it('logs impression, click, and dismiss with custom events and flushes when SDK accepts', async () => {
      const sdk = mockBrazeSdk('profile-id');
      const banner = mockBrazeBanner();
      sdk.getBanner.mockReturnValue(banner);

      expect(
        await call(BrazeMethod.LogBannerInteraction, {
          ...interactionParams,
          interaction: 'impression',
        }),
      ).toStrictEqual({ logged: true, flushed: true });
      expect(sdk.logBannerImpressions).toHaveBeenCalledWith([
        'extension-wallet-home',
      ]);
      expect(sdk.logCustomEvent).toHaveBeenLastCalledWith(
        BANNER_CUSTOM_EVENTS.impression,
        {
          // eslint-disable-next-line @typescript-eslint/naming-convention
          campaign_name: 'Campaign',
          // eslint-disable-next-line @typescript-eslint/naming-convention
          variant_name: 'Control',
        },
      );

      expect(
        await call(BrazeMethod.LogBannerInteraction, {
          ...interactionParams,
          interaction: 'click',
        }),
      ).toStrictEqual({ logged: true, flushed: true });
      expect(sdk.logBannerClick).toHaveBeenCalledWith(banner);
      expect(sdk.logCustomEvent).toHaveBeenLastCalledWith(
        BANNER_CUSTOM_EVENTS.click,
        {
          // eslint-disable-next-line @typescript-eslint/naming-convention
          campaign_name: 'Campaign',
          // eslint-disable-next-line @typescript-eslint/naming-convention
          variant_name: 'Control',
        },
      );

      expect(
        await call(BrazeMethod.LogBannerInteraction, {
          ...interactionParams,
          interaction: 'dismiss',
        }),
      ).toStrictEqual({ logged: true, flushed: true });
      expect(sdk.dismissBanner).toHaveBeenCalledWith(banner);
      expect(sdk.logCustomEvent).toHaveBeenLastCalledWith(
        BANNER_CUSTOM_EVENTS.dismiss,
        {
          // eslint-disable-next-line @typescript-eslint/naming-convention
          campaign_name: 'Campaign',
          // eslint-disable-next-line @typescript-eslint/naming-convention
          variant_name: 'Control',
        },
      );
      expect(sdk.requestImmediateDataFlush).toHaveBeenCalledTimes(3);
    });

    it('skips custom event and flush when SDK rejects duplicate interaction', async () => {
      const sdk = mockBrazeSdk('profile-id');
      sdk.getBanner.mockReturnValue(mockBrazeBanner());
      sdk.logBannerImpressions.mockReturnValue(false);

      expect(
        await call(BrazeMethod.LogBannerInteraction, interactionParams),
      ).toStrictEqual({ logged: false, flushed: false });
      expect(sdk.logCustomEvent).not.toHaveBeenCalled();
      expect(sdk.requestImmediateDataFlush).not.toHaveBeenCalled();
    });

    it('skips custom event for control banners while flushing the SDK impression', async () => {
      const sdk = mockBrazeSdk('profile-id');
      sdk.getBanner.mockReturnValue(mockBrazeBanner({ isControl: true }));

      expect(
        await call(BrazeMethod.LogBannerInteraction, interactionParams),
      ).toStrictEqual({ logged: true, flushed: true });
      expect(sdk.logBannerImpressions).toHaveBeenCalledTimes(1);
      expect(sdk.logCustomEvent).not.toHaveBeenCalled();
      expect(sdk.requestImmediateDataFlush).toHaveBeenCalledTimes(1);
    });

    it('skips custom event when campaign_name is absent while still flushing', async () => {
      const sdk = mockBrazeSdk('profile-id');
      sdk.getBanner.mockReturnValue(
        mockBrazeBanner({
          properties: { body: { type: 'string', value: 'Hello' } },
        }),
      );

      expect(
        await call(BrazeMethod.LogBannerInteraction, interactionParams),
      ).toStrictEqual({ logged: true, flushed: true });
      expect(sdk.logCustomEvent).not.toHaveBeenCalled();
      expect(sdk.requestImmediateDataFlush).toHaveBeenCalledTimes(1);
    });

    it('returns logged: true and flushed: false when flush fails after interaction', async () => {
      const sdk = mockBrazeSdk('profile-id');
      sdk.getBanner.mockReturnValue(mockBrazeBanner());
      sdk.requestImmediateDataFlush.mockImplementation((onFlushed) =>
        onFlushed?.(false),
      );

      expect(
        await call(BrazeMethod.LogBannerInteraction, interactionParams),
      ).toStrictEqual({ logged: true, flushed: false });
    });

    it('rejects invalid interaction types', async () => {
      await expect(
        call(BrazeMethod.LogBannerInteraction, {
          ...interactionParams,
          interaction: 'hover',
        }),
      ).rejects.toThrow(expect.objectContaining({ code: -32602 }));
    });
  });
});
