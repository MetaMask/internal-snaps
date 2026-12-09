import {
  FALLBACK_LANGUAGE,
  localeCatalogs,
} from '@metamask/snap-networks-utils';
import type { Locale } from '@metamask/snap-networks-utils';

import type { Messages, Translator } from '../entities';

export class LocalTranslatorAdapter implements Translator {
  #locale = '';

  #messages: Messages = {};

  async load(locale: string): Promise<Messages> {
    if (this.#locale === locale) {
      return this.#messages;
    }

    // Layer the locale over English so messages it lacks stay readable.
    this.#messages = {
      ...localeCatalogs[FALLBACK_LANGUAGE],
      ...localeCatalogs[locale as Locale],
    };
    this.#locale = locale;
    return this.#messages;
  }
}
