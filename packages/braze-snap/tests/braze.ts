import type { Mock } from 'vitest';

import type {
  BrazeSdk,
  BrazeSdkBanner,
  BrazeSdkBannersEvent,
} from '../src/braze-sdk';
import { brazeSdkLoader } from '../src/braze-sdk';

export type FakeBrazeSdk = {
  DeviceProperties: Record<string, string>;
  isInitialized: Mock<() => boolean>;
  initialize: Mock<(apiKey: string, options: object) => boolean>;
  destroy: Mock<() => void>;
  requestImmediateDataFlush: Mock<
    (callback?: (success: boolean) => void) => void
  >;
  getUser: Mock<
    () =>
      | {
          getUserId: () => string | null;
          setLanguage: (language: string) => boolean;
        }
      | undefined
  >;
  changeUser: Mock<(userId: string) => void>;
  setLanguage: Mock<(language: string) => boolean>;
  getBanner: Mock<(placementId: string) => BrazeSdkBanner | null | undefined>;
  requestBannersRefresh: Mock<(placementIds: string[]) => void>;
  subscribeToBannersEvents: Mock<
    (subscriber: (event: BrazeSdkBannersEvent) => void) => string | undefined
  >;
  removeSubscription: Mock<(subscriptionId: string) => void>;
  logBannerImpressions: Mock<(placementIds: string[]) => boolean | undefined>;
  logBannerClick: Mock<(banner: BrazeSdkBanner) => boolean | undefined>;
  dismissBanner: Mock<(banner: BrazeSdkBanner) => boolean | undefined>;
  logCustomEvent: Mock<(eventName: string, properties?: object) => boolean>;
};

/**
 * Create a minimal fake Braze SDK banner.
 *
 * @param overrides - Field and property overrides.
 * @returns The fake banner.
 */
export function mockBrazeBanner(
  overrides: {
    id?: string;
    placementId?: string;
    isControl?: boolean;
    html?: string;
    properties?: Record<string, { type: 'string' | 'image'; value: string }>;
  } = {},
): BrazeSdkBanner {
  const properties = overrides.properties ?? {
    title: { type: 'string', value: 'Swap' },
    body: { type: 'string', value: 'Try swaps' },
    // eslint-disable-next-line @typescript-eslint/naming-convention
    image_url: { type: 'image', value: 'https://cdn.example/banner.png' },
    // eslint-disable-next-line @typescript-eslint/naming-convention
    cta_label: { type: 'string', value: 'Open' },
    deeplink: { type: 'string', value: 'https://link.metamask.io/swap' },
    // eslint-disable-next-line @typescript-eslint/naming-convention
    campaign_name: { type: 'string', value: 'Campaign' },
    // eslint-disable-next-line @typescript-eslint/naming-convention
    variant_name: { type: 'string', value: 'Control' },
  };

  return {
    id: overrides.id ?? 'banner-1',
    placementId: overrides.placementId ?? 'extension-wallet-home',
    html: overrides.html ?? '<script>alert(1)</script>',
    isControl: overrides.isControl ?? false,
    getStringProperty: (key: string) =>
      properties[key]?.type === 'string' ? properties[key].value : null,
    getImageProperty: (key: string) =>
      properties[key]?.type === 'image' ? properties[key].value : null,
  } as unknown as BrazeSdkBanner;
}

/**
 * Make the SDK loader return a fake SDK.
 *
 * @param userId - The ID of the current user, if any.
 * @returns The fake SDK.
 */
export function mockBrazeSdk(userId?: string): FakeBrazeSdk {
  let initialized = false;
  let currentUserId = userId;
  let bannerSubscriber: ((event: BrazeSdkBannersEvent) => void) | undefined;

  const sdk: FakeBrazeSdk = {
    DeviceProperties: {
      BROWSER: 'browser',
      OS: 'os',
      LANGUAGE: 'language',
      TIME_ZONE: 'time_zone',
    },
    isInitialized: vi.fn(() => initialized),
    initialize: vi.fn(() => {
      initialized = true;
      return true;
    }),
    destroy: vi.fn(() => {
      initialized = false;
      bannerSubscriber = undefined;
    }),
    requestImmediateDataFlush: vi.fn((onFlushed) => onFlushed?.(true)),
    getUser: vi.fn(() =>
      initialized
        ? {
            getUserId: () => currentUserId ?? null,
            setLanguage: sdk.setLanguage,
          }
        : undefined,
    ),
    changeUser: vi.fn((id) => {
      currentUserId = id;
    }),
    setLanguage: vi.fn(() => true),
    getBanner: vi.fn(() => null),
    requestBannersRefresh: vi.fn(() => {
      bannerSubscriber?.({
        type: 'DATA_UPDATED',
      } as BrazeSdkBannersEvent);
    }),
    subscribeToBannersEvents: vi.fn((subscriber) => {
      bannerSubscriber = subscriber;
      return 'banners-sub';
    }),
    removeSubscription: vi.fn(() => {
      bannerSubscriber = undefined;
    }),
    logBannerImpressions: vi.fn(() => true),
    logBannerClick: vi.fn(() => true),
    dismissBanner: vi.fn(() => true),
    logCustomEvent: vi.fn(() => true),
  };

  vi.spyOn(brazeSdkLoader, 'load').mockResolvedValue(
    sdk as unknown as BrazeSdk,
  );
  return sdk;
}
