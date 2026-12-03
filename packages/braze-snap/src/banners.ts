import type { BrazeSdk, BrazeSdkBanner } from './braze-sdk';
import { BANNERS_REFRESH_TIMEOUT_MS } from './constants';
import { abortRequests } from './network';

/**
 * Plain banner fields returned to the extension. Campaign HTML never leaves
 * the snap sandbox.
 */
export type RawBrazeBanner = {
  id: string;
  placementId: string;
  isControl: boolean;
  title: string | null;
  body: string | null;
  imageUrl: string | null;
  ctaLabel: string | null;
  deeplink: string | null;
};

function toNonEmptyString(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) {
    return null;
  }
  return trimmed;
}

function getTrimmedStringProperty(
  banner: BrazeSdkBanner,
  key: string,
): string | null {
  return toNonEmptyString(banner.getStringProperty(key));
}

/**
 * Extract plain banner fields from an SDK banner without exposing HTML.
 *
 * @param banner - The SDK banner.
 * @returns The extracted banner, or `null` when missing or lacking a body.
 */
export function toRawBrazeBanner(
  banner: BrazeSdkBanner | null | undefined,
): RawBrazeBanner | null {
  if (!banner) {
    return null;
  }

  const { id, placementId, isControl } = banner;
  if (isControl) {
    return {
      id,
      placementId,
      isControl: true,
      title: null,
      body: null,
      imageUrl: null,
      ctaLabel: null,
      deeplink: null,
    };
  }

  const body = getTrimmedStringProperty(banner, 'body');
  if (!body) {
    return null;
  }

  const imageUrl =
    toNonEmptyString(banner.getImageProperty('image_url')) ??
    getTrimmedStringProperty(banner, 'image_url');

  return {
    id,
    placementId,
    isControl: false,
    title: getTrimmedStringProperty(banner, 'title'),
    body,
    imageUrl,
    ctaLabel: getTrimmedStringProperty(banner, 'cta_label'),
    deeplink: getTrimmedStringProperty(banner, 'deeplink'),
  };
}

/**
 * Extract custom event properties for a banner interaction, matching Mobile.
 *
 * @param banner - The SDK banner.
 * @returns The event properties, or `undefined` when `campaign_name` is unset.
 */
export function getBannerEventProperties(
  banner: BrazeSdkBanner,
): Record<string, string> | undefined {
  const campaignName = getTrimmedStringProperty(banner, 'campaign_name');
  if (!campaignName) {
    return undefined;
  }

  const variantName = getTrimmedStringProperty(banner, 'variant_name');
  return {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    campaign_name: campaignName,
    // eslint-disable-next-line @typescript-eslint/naming-convention
    ...(variantName ? { variant_name: variantName } : {}),
  };
}

/**
 * Request a banners sync for `placementId` and wait until it completes, fails
 * (including synchronous `FEATURE_DISABLED` or `RATE_LIMITED` errors), or
 * reaches {@link BANNERS_REFRESH_TIMEOUT_MS}.
 *
 * @param sdk - The initialized Braze SDK.
 * @param placementId - The placement ID to refresh.
 */
export function refreshBanners(
  sdk: BrazeSdk,
  placementId: string,
): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const cleanUps: (() => void)[] = [];

    const finish = (timedOut = false): void => {
      if (done) {
        return;
      }
      done = true;
      cleanUps.forEach((cleanUp) => cleanUp());
      if (timedOut) {
        abortRequests();
      }
      resolve();
    };

    const timeout = setTimeout(() => finish(true), BANNERS_REFRESH_TIMEOUT_MS);
    cleanUps.push(() => clearTimeout(timeout));

    const subscriptionId = sdk.subscribeToBannersEvents((event) => {
      if (event.type === 'DATA_UPDATED' || event.type === 'ERROR') {
        finish();
      }
    });
    if (subscriptionId) {
      if (done) {
        sdk.removeSubscription(subscriptionId);
        return;
      }
      cleanUps.push(() => sdk.removeSubscription(subscriptionId));
    } else if (done) {
      return;
    }

    sdk.requestBannersRefresh([placementId]);
  });
}
