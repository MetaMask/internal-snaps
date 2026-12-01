export const DestinationTagEditFormNames = {
  Open: 'destinationTag-edit-open',
  Form: 'destinationTag-edit-form',
  Input: 'destinationTag-edit-input',
  Save: 'destinationTag-edit-save',
  Back: 'destinationTag-edit-back',
} as const;

export type DestinationTagEditFormNames =
  (typeof DestinationTagEditFormNames)[keyof typeof DestinationTagEditFormNames];
