import { resolveInterface } from '../../utils';
import type { UserInputUiEventHandler } from './userInput';

export type BooleanResolveFormNames = {
  Cancel: string;
  Confirm: string;
};

/**
 * Builds cancel/confirm handlers that resolve the interface with `false` /
 * `true`. Keeps per-flow button names while sharing the resolve logic.
 *
 * @param formNames - Unique cancel and confirm element names for the flow.
 * @returns Event handlers keyed by those element names.
 */
export function createBooleanResolveHandlers(
  formNames: BooleanResolveFormNames,
): Record<string, UserInputUiEventHandler> {
  return {
    [formNames.Cancel]: async ({ id }) => {
      await resolveInterface(id, false);
    },
    [formNames.Confirm]: async ({ id }) => {
      await resolveInterface(id, true);
    },
  };
}
