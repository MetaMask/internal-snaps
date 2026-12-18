import { assert } from '@metamask/utils';

import { localeCatalogs } from './i18n';
import type { LocalizedMessage } from './i18n';
import { i18n } from './i18n';

const english: Record<string, { message: string }> = localeCatalogs.en;
const japanese: Record<string, { message: string }> = localeCatalogs.ja;
const spanishLatinAmerica: Record<string, { message: string }> =
  localeCatalogs.es_419;
const keys = Object.keys(english) as LocalizedMessage[];

/**
 * Finds a message id matching the predicate.
 *
 * @param predicate - The condition the message id must meet.
 * @returns The first matching message id.
 */
function findKey(
  predicate: (key: LocalizedMessage) => boolean,
): LocalizedMessage {
  const key = keys.find(predicate);
  assert(key, 'No message id matches the predicate');
  return key;
}

const japaneseKey = findKey((key) => japanese[key] !== undefined);
const untranslatedKey = findKey(
  (key) => spanishLatinAmerica[key] === undefined,
);
const placeholderKey = findKey((key) =>
  /^[^{]*\{\w+\}[^{]*$/u.test(english[key]?.message ?? ''),
);
const placeholder = /\{(\w+)\}/u.exec(english[placeholderKey]?.message ?? '');
assert(placeholder?.[1], 'No placeholder found');
const placeholderName = placeholder[1];

describe('localeCatalogs', () => {
  it('only contains English message ids', () => {
    for (const catalog of Object.values(localeCatalogs)) {
      for (const key of Object.keys(catalog)) {
        expect(keys).toContain(key);
      }
    }
  });

  it('has a catalog for every locale', () => {
    expect(Object.keys(localeCatalogs)).toHaveLength(17);
  });
});

describe('i18n', () => {
  it('translates a message id', () => {
    expect(i18n('ja')(japaneseKey)).toBe(japanese[japaneseKey]?.message);
  });

  it('falls back to English for a message missing from the locale', () => {
    expect(i18n('es_419')(untranslatedKey)).toBe(
      english[untranslatedKey]?.message,
    );
  });

  it('serves English for a locale without a catalog', () => {
    expect(i18n('xx')(japaneseKey)).toBe(english[japaneseKey]?.message);
  });

  it('leaves placeholders untouched without replacements', () => {
    expect(i18n('en')(placeholderKey)).toBe(english[placeholderKey]?.message);
  });

  it('replaces placeholders', () => {
    const message = i18n('en')(placeholderKey, { [placeholderName]: 'VALUE' });

    expect(message).toContain('VALUE');
    expect(message).not.toContain(`{${placeholderName}}`);
  });

  it('replaces a placeholder without a value with an empty string', () => {
    const message = i18n('en')(placeholderKey, {
      [placeholderName]: undefined as unknown as string,
    });

    expect(message).toBe(
      english[placeholderKey]?.message.replace(`{${placeholderName}}`, ''),
    );
  });

  it('returns an unknown message id as-is', () => {
    expect(i18n('en')('unknown.key' as LocalizedMessage)).toBe('unknown.key');
  });
});
