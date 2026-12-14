import { FALLBACK_LANGUAGE, i18n, locales } from './i18n';
import type { Locale, LocalizedMessage } from './i18n';

describe('i18n', () => {
  it('returns the translated message for the requested locale', () => {
    const translate = i18n('en');

    expect(translate('confirmation.origin')).toBe('Request from');
  });

  it('replaces placeholders in translated messages', () => {
    const translate = i18n('en');

    expect(
      translate('confirmation.simulationErrorSubtitle', { reason: 'reverted' }),
    ).toBe('reverted');
  });

  it('leaves the placeholder untouched when no replacements are provided', () => {
    const translate = i18n('en');

    expect(translate('confirmation.simulationErrorSubtitle')).toBe('{reason}');
  });

  it('falls back to the message id for unknown keys', () => {
    const translate = i18n('en');

    expect(translate('unknown.key' as LocalizedMessage)).toBe('unknown.key');
  });

  it('falls back to the default language for unknown locales', () => {
    const translate = i18n('unknown' as Locale);

    expect(translate('confirmation.origin')).toBe(
      locales[FALLBACK_LANGUAGE]['confirmation.origin']?.message,
    );
  });

  it('substitutes an empty string for a missing replacement value', () => {
    const translate = i18n('en');

    expect(
      translate('confirmation.simulationErrorSubtitle', {
        reason: undefined as unknown as string,
      }),
    ).toBe('');
  });
});
