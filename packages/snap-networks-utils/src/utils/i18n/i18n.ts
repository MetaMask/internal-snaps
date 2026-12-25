import de from '../../locales/de.json';
import el from '../../locales/el.json';
import en from '../../locales/en.json';
import es from '../../locales/es.json';
import es419 from '../../locales/es_419.json';
import fr from '../../locales/fr.json';
import hi from '../../locales/hi.json';
import indonesian from '../../locales/id.json';
import ja from '../../locales/ja.json';
import ko from '../../locales/ko.json';
import pt from '../../locales/pt.json';
import ru from '../../locales/ru.json';
import tl from '../../locales/tl.json';
import tr from '../../locales/tr.json';
import vi from '../../locales/vi.json';
import zh from '../../locales/zh.json';
import zhCN from '../../locales/zh_CN.json';

/**
 * Every locale's messages, keyed by locale.
 */
export const localeCatalogs = {
  de: de.messages,
  el: el.messages,
  en: en.messages,
  es: es.messages,
  es_419: es419.messages,
  fr: fr.messages,
  hi: hi.messages,
  id: indonesian.messages,
  ja: ja.messages,
  ko: ko.messages,
  pt: pt.messages,
  ru: ru.messages,
  tl: tl.messages,
  tr: tr.messages,
  vi: vi.messages,
  zh: zh.messages,
  zh_CN: zhCN.messages,
};

export type Locale = keyof typeof localeCatalogs;

export type LocalizedMessage = keyof typeof en.messages;

export const FALLBACK_LANGUAGE: Locale = 'en';

/**
 * Creates a translate function for the user's locale. Messages the locale
 * lacks, and locales without a catalog, fall back to English.
 *
 * @param locale - The user's preferred locale.
 * @returns A function that gets the translation for a message id, replacing
 * `{placeholder}` values. Unknown message ids are returned as-is.
 */
export function i18n(locale: string) {
  const messages: Record<string, { message: string }> = {
    ...en.messages,
    ...localeCatalogs[locale as Locale],
  };

  return (id: LocalizedMessage, replaces?: Record<string, string>): string => {
    let message = messages[id]?.message ?? id;

    if (replaces) {
      for (const key of Object.keys(replaces)) {
        message = message.replace(
          new RegExp(`\\{${key}\\}`, 'gu'),
          replaces[key] ?? '',
        );
      }
    }

    return message;
  };
}
