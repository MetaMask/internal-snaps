import enMessages from '../../locales/en.json';
import frMessages from '../../locales/fr.json';
import { LocalTranslatorAdapter } from './LocalTranslatorAdapter';

describe('LocalTranslatorAdapter', () => {
  it('loads the messages for the requested locale', async () => {
    const translator = new LocalTranslatorAdapter();

    const messages = await translator.load('fr');

    expect(messages).toStrictEqual(frMessages.messages);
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

    expect(messages).toStrictEqual(frMessages.messages);
  });

  it('falls back to English for an unknown locale', async () => {
    const translator = new LocalTranslatorAdapter();

    const messages = await translator.load('unknown-locale');

    expect(messages).toStrictEqual(enMessages.messages);
  });

  it('caches the fallback messages for an unknown locale', async () => {
    const translator = new LocalTranslatorAdapter();

    const first = await translator.load('unknown-locale');
    const second = await translator.load('unknown-locale');

    expect(second).toBe(first);
  });
});
