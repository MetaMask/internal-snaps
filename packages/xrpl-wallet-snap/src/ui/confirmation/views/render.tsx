import type { ComponentOrElement } from '@metamask/snaps-sdk';
import type { Json } from '@metamask/utils';

import { updateInterfaceIfExists } from '../../../utils';
import type { ConfirmationBaseProps } from '../api';
import { ConfirmationInterfaceKey } from '../api';
import type { ConfirmSendTransactionProps } from './ConfirmSendTransaction/ConfirmSendTransaction';
import { ConfirmSendTransaction } from './ConfirmSendTransaction/ConfirmSendTransaction';
import type { ConfirmSignChangeMptOptInProps } from './ConfirmSignChangeMptOptIn/ConfirmSignChangeMptOptIn';
import { ConfirmSignChangeMptOptIn } from './ConfirmSignChangeMptOptIn/ConfirmSignChangeMptOptIn';
import type { ConfirmSignChangeMptOptOutProps } from './ConfirmSignChangeMptOptOut/ConfirmSignChangeMptOptOut';
import { ConfirmSignChangeMptOptOut } from './ConfirmSignChangeMptOptOut/ConfirmSignChangeMptOptOut';
import type { ConfirmSignChangeTrustOptInProps } from './ConfirmSignChangeTrustOptIn/ConfirmSignChangeTrustOptIn';
import { ConfirmSignChangeTrustOptIn } from './ConfirmSignChangeTrustOptIn/ConfirmSignChangeTrustOptIn';
import type { ConfirmSignChangeTrustOptOutProps } from './ConfirmSignChangeTrustOptOut/ConfirmSignChangeTrustOptOut';
import { ConfirmSignChangeTrustOptOut } from './ConfirmSignChangeTrustOptOut/ConfirmSignChangeTrustOptOut';
import type { ConfirmSignTransactionProps } from './ConfirmSignTransaction/ConfirmSignTransaction';
import { ConfirmSignTransaction } from './ConfirmSignTransaction/ConfirmSignTransaction';
import { MaliciousAcknowledgementScreen } from './MaliciousAcknowledgement/MaliciousAcknowledgementScreen';
import { DestinationTagEditScreen } from './PaymentReference/PaymentReferenceScreen';
// Self-import so {@link reRenderConfirmation} calls the export binding (spyable in tests).
import * as ConfirmationRender from './render';

/** Serializable props bag stored on the interface and merged into each view. */
export type ConfirmationViewProps = Record<string, Json>;

/**
 * Renders the confirmation view for an interface key and context.
 *
 * Shared by {@link ConfirmationUXController} and the malicious acknowledgement
 * event handlers so both render through the same logic. When the context marks
 * the acknowledgement or destinationTag-edit screen as active, it takes over regardless of the key.
 *
 * @param interfaceKey - The confirmation flow to render.
 * @param context - The serialized interface context (view props + flags).
 * @returns The component to render.
 */
export function renderConfirmationView(
  interfaceKey: ConfirmationInterfaceKey,
  context: ConfirmationViewProps,
): ComponentOrElement {
  const baseContext = context as ConfirmationBaseProps;
  if (baseContext.acknowledgementScreen) {
    return (
      <MaliciousAcknowledgementScreen
        locale={baseContext.locale}
        acknowledged={baseContext.acknowledged}
      />
    );
  }

  if (baseContext.destinationTagScreen) {
    return (
      <DestinationTagEditScreen
        locale={baseContext.locale}
        destinationTag={
          baseContext.destinationTagDraft ?? baseContext.destinationTag
        }
        errorKey={baseContext.destinationTagError}
      />
    );
  }

  switch (interfaceKey) {
    case ConfirmationInterfaceKey.ChangeTrustlineOptIn:
      return (
        <ConfirmSignChangeTrustOptIn
          {...(context as unknown as ConfirmSignChangeTrustOptInProps)}
        />
      );
    case ConfirmationInterfaceKey.ChangeTrustlineOptOut:
      return (
        <ConfirmSignChangeTrustOptOut
          {...(context as unknown as ConfirmSignChangeTrustOptOutProps)}
        />
      );
    case ConfirmationInterfaceKey.ChangeMptOptIn:
      return (
        <ConfirmSignChangeMptOptIn
          {...(context as unknown as ConfirmSignChangeMptOptInProps)}
        />
      );
    case ConfirmationInterfaceKey.ChangeMptOptOut:
      return (
        <ConfirmSignChangeMptOptOut
          {...(context as unknown as ConfirmSignChangeMptOptOutProps)}
        />
      );
    case ConfirmationInterfaceKey.SignTransaction:
      return (
        <ConfirmSignTransaction
          {...(context as unknown as ConfirmSignTransactionProps)}
        />
      );
    case ConfirmationInterfaceKey.ConfirmSendTransaction:
      return (
        <ConfirmSendTransaction
          {...(context as unknown as ConfirmSendTransactionProps)}
        />
      );
    default: {
      const exhaustive: never = interfaceKey;
      throw new Error(`Unsupported interface key: ${String(exhaustive)}`);
    }
  }
}

/**
 * Re-renders a confirmation interface with a patched context.
 *
 * @param id - The interface id.
 * @param context - The current interface context.
 * @param patch - The context fields to override.
 */
export async function reRenderConfirmation(
  id: string,
  context: Record<string, Json>,
  patch: Record<string, Json>,
): Promise<void> {
  const nextContext = { ...context, ...patch };
  const interfaceKey = context.interfaceKey as ConfirmationInterfaceKey;
  await updateInterfaceIfExists(
    id,
    ConfirmationRender.renderConfirmationView(interfaceKey, nextContext),
    nextContext,
  );
}
