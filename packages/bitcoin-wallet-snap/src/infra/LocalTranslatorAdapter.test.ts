import { localeCatalogs } from '@metamask/snap-networks-utils';
import { assert } from '@metamask/utils';

import { LocalTranslatorAdapter } from './LocalTranslatorAdapter';

describe('LocalTranslatorAdapter', () => {
  it('falls back to English for messages the locale lacks', async () => {
    const translator = new LocalTranslatorAdapter();
    const korean = new Set(Object.keys(localeCatalogs.ko));
    const missing = Object.keys(localeCatalogs.en).filter(
      (key) => !korean.has(key),
    );

    const messages = await translator.load('ko');

    expect(missing.length).toBeGreaterThan(0);
    for (const key of missing) {
      expect(messages[key]).toStrictEqual(
        localeCatalogs.en[key as keyof typeof localeCatalogs.en],
      );
    }
  });

  it('serves every catalog locale', async () => {
    const translator = new LocalTranslatorAdapter();
    const chinese: Record<string, unknown> = localeCatalogs.zh;
    const zhKey = Object.keys(chinese)[0] as keyof typeof localeCatalogs.en;

    const messages = await translator.load('zh');

    expect(messages[zhKey]).toStrictEqual(chinese[zhKey]);
  });

  it('loads the messages for the requested locale', async () => {
    const translator = new LocalTranslatorAdapter();

    const messages = await translator.load('fr');

    expect(messages).toStrictEqual({
      ...localeCatalogs.en,
      ...localeCatalogs.fr,
    });
  });

  it('returns the cached messages when the locale has not changed', async () => {
    const translator = new LocalTranslatorAdapter();

    const first = await translator.load('en');
    const second = await translator.load('en');

    expect(second).toBe(first);
  });

  it('loads another locale after the cached one changes', async () => {
    const translator = new LocalTranslatorAdapter();

    await translator.load('en');
    const messages = await translator.load('fr');

    expect(messages).toStrictEqual({
      ...localeCatalogs.en,
      ...localeCatalogs.fr,
    });
  });

  it('falls back to English for an unknown locale', async () => {
    const translator = new LocalTranslatorAdapter();

    const messages = await translator.load('unknown-locale');

    expect(messages).toStrictEqual(localeCatalogs.en);
  });

  it('resolves every English message id in every locale', async () => {
    const translator = new LocalTranslatorAdapter();
    const english = Object.keys(localeCatalogs.en);

    for (const locale of Object.keys(localeCatalogs)) {
      const messages = await translator.load(locale);
      const missing = english.filter((key) => !messages[key]?.message);
      assert(
        missing.length === 0,
        `locale ${locale} is missing: ${missing.join(', ')}`,
      );
    }
  });

  it('caches the fallback messages for an unknown locale', async () => {
    const translator = new LocalTranslatorAdapter();

    const first = await translator.load('unknown-locale');
    const second = await translator.load('unknown-locale');

    expect(second).toBe(first);
  });
});
