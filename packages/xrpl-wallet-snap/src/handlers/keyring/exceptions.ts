import { XrplSnapException } from '../../utils/errors';

/** Base error for keyring failures. */
export class KeyringException extends XrplSnapException {}

/** Thrown when exporting an account secret fails. The message never includes the secret. */
export class ExportAccountException extends KeyringException {}
