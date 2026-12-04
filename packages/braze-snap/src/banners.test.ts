import { mockBrazeBanner, mockBrazeSdk } from '../tests/braze';
import {
  getBannerEventProperties,
  refreshBanners,
  toRawBrazeBanner,
} from './banners';
import type { BrazeSdk, BrazeSdkBannersEvent } from './braze-sdk';
import { BANNERS_REFRESH_TIMEOUT_MS } from './constants';
import * as network from './network';

describe('banners', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('toRawBrazeBanner', () => {
    it('returns null when missing or missing a body', () => {
      expect(toRawBrazeBanner(null)).toBeNull();
      expect(toRawBrazeBanner(undefined)).toBeNull();
      expect(
        toRawBrazeBanner(
          mockBrazeBanner({
            properties: {
              title: { type: 'string', value: 'No body' },
              body: { type: 'string', value: '   ' },
            },
          }),
        ),
      ).toBeNull();
    });

    it('returns empty content fields for control banners', () => {
      expect(
        toRawBrazeBanner(mockBrazeBanner({ isControl: true })),
      ).toStrictEqual({
        id: 'banner-1',
        placementId: 'extension-wallet-home',
        isControl: true,
        title: null,
        body: null,
        imageUrl: null,
        ctaLabel: null,
        deeplink: null,
      });
    });

    it('extracts trimmed properties without HTML and supports string image_url', () => {
      const banner = mockBrazeBanner({
        properties: {
          title: { type: 'string', value: '  Swap  ' },
          body: { type: 'string', value: '  Try swaps  ' },
          // eslint-disable-next-line @typescript-eslint/naming-convention
          image_url: {
            type: 'string',
            value: '  https://cdn.example/str.png  ',
          },
        },
      });

      const raw = toRawBrazeBanner(banner);
      expect(raw).toStrictEqual({
        id: 'banner-1',
        placementId: 'extension-wallet-home',
        isControl: false,
        title: 'Swap',
        body: 'Try swaps',
        imageUrl: 'https://cdn.example/str.png',
        ctaLabel: null,
        deeplink: null,
      });
      expect(raw).not.toHaveProperty('html');
    });

    it('prefers image property over string image_url and reads image/cta/deeplink', () => {
      expect(toRawBrazeBanner(mockBrazeBanner())).toStrictEqual({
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
  });

  describe('getBannerEventProperties', () => {
    it('returns undefined when campaign_name is absent', () => {
      expect(
        getBannerEventProperties(
          mockBrazeBanner({
            properties: { body: { type: 'string', value: 'Hi' } },
          }),
        ),
      ).toBeUndefined();
    });

    it('includes campaign_name and optional variant_name', () => {
      expect(getBannerEventProperties(mockBrazeBanner())).toStrictEqual({
        // eslint-disable-next-line @typescript-eslint/naming-convention
        campaign_name: 'Campaign',
        // eslint-disable-next-line @typescript-eslint/naming-convention
        variant_name: 'Control',
      });

      expect(
        getBannerEventProperties(
          mockBrazeBanner({
            properties: {
              // eslint-disable-next-line @typescript-eslint/naming-convention
              campaign_name: { type: 'string', value: 'Campaign' },
            },
          }),
        ),
      ).toStrictEqual({
        // eslint-disable-next-line @typescript-eslint/naming-convention
        campaign_name: 'Campaign',
      });
    });
  });

  describe('refreshBanners', () => {
    it('ignores non-terminal events, settles on DATA_UPDATED, and removes subscription', async () => {
      const sdk = mockBrazeSdk();
      let emit!: (event: BrazeSdkBannersEvent) => void;
      sdk.subscribeToBannersEvents.mockImplementation((subscriber) => {
        emit = subscriber;
        subscriber({ type: 'CACHE_REPLAY' } as BrazeSdkBannersEvent);
        return 'sub-1';
      });
      sdk.requestBannersRefresh.mockImplementation(() => {
        emit({ type: 'DATA_UPDATED' } as BrazeSdkBannersEvent);
        // Second terminal event after settle is ignored.
        emit({ type: 'ERROR' } as BrazeSdkBannersEvent);
      });

      await refreshBanners(sdk as unknown as BrazeSdk, 'extension-wallet-home');

      expect(sdk.requestBannersRefresh).toHaveBeenCalledWith([
        'extension-wallet-home',
      ]);
      expect(sdk.removeSubscription).toHaveBeenCalledTimes(1);
      expect(sdk.removeSubscription).toHaveBeenCalledWith('sub-1');
    });

    it('fast-fails without calling requestBannersRefresh on synchronous ERROR', async () => {
      const sdk = mockBrazeSdk();
      sdk.subscribeToBannersEvents.mockImplementation((subscriber) => {
        subscriber({ type: 'ERROR' } as BrazeSdkBannersEvent);
        return 'sub-sync';
      });

      await refreshBanners(sdk as unknown as BrazeSdk, 'extension-wallet-home');

      expect(sdk.requestBannersRefresh).not.toHaveBeenCalled();
      expect(sdk.removeSubscription).toHaveBeenCalledWith('sub-sync');
    });

    it('handles synchronous ERROR when subscribeToBannersEvents returns undefined', async () => {
      const sdk = mockBrazeSdk();
      sdk.subscribeToBannersEvents.mockImplementation((subscriber) => {
        subscriber({ type: 'ERROR' } as BrazeSdkBannersEvent);
        // Unassigned string | undefined value avoids no-useless-undefined and no-unassigned-vars.
        return [''][1];
      });

      await refreshBanners(sdk as unknown as BrazeSdk, 'extension-wallet-home');

      expect(sdk.requestBannersRefresh).not.toHaveBeenCalled();
      expect(sdk.removeSubscription).not.toHaveBeenCalled();
    });

    it('settles immediately on async ERROR after requestBannersRefresh', async () => {
      vi.useFakeTimers();
      const abortSpy = vi.spyOn(network, 'abortRequests');
      const sdk = mockBrazeSdk();
      let emit!: (event: BrazeSdkBannersEvent) => void;
      sdk.subscribeToBannersEvents.mockImplementation((subscriber) => {
        emit = subscriber;
        return 'sub-async-err';
      });
      sdk.requestBannersRefresh.mockImplementation(() => {
        setTimeout(() => {
          emit({ type: 'ERROR' } as BrazeSdkBannersEvent);
        }, 50);
      });

      const pending = refreshBanners(
        sdk as unknown as BrazeSdk,
        'extension-wallet-home',
      );
      await vi.advanceTimersByTimeAsync(50);
      await pending;

      expect(sdk.removeSubscription).toHaveBeenCalledWith('sub-async-err');
      expect(abortSpy).not.toHaveBeenCalled();
    });

    it('times out after BANNERS_REFRESH_TIMEOUT_MS and aborts hanging requests', async () => {
      vi.useFakeTimers();
      const abortSpy = vi.spyOn(network, 'abortRequests');
      const sdk = mockBrazeSdk();
      sdk.subscribeToBannersEvents.mockImplementation(() => [''][1]);
      sdk.requestBannersRefresh.mockImplementation(() => {
        // Intentionally leave the refresh pending until timeout.
      });

      const pending = refreshBanners(
        sdk as unknown as BrazeSdk,
        'extension-wallet-home',
      );
      await vi.advanceTimersByTimeAsync(BANNERS_REFRESH_TIMEOUT_MS);
      await pending;

      expect(abortSpy).toHaveBeenCalledTimes(1);
      expect(sdk.removeSubscription).not.toHaveBeenCalled();
    });
  });
});
