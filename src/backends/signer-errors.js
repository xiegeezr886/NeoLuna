const messages = Object.freeze({
  SIGNER_FAILED: 'Signer operation failed',
  SIGNER_INVALID_REQUEST: 'Signer request parameters are invalid',
  SIGNER_NETWORK_ERROR: 'Could not communicate with signer',
  SIGNER_TIMEOUT: 'Signer request timed out',
  SIGNER_REDIRECT: 'Signer redirects are forbidden',
  SIGNER_HTTP_ERROR: 'Signer returned an HTTP error',
  SIGNER_RESPONSE_TOO_LARGE: 'Signer response exceeds 64 KiB',
  SIGNER_INVALID_RESPONSE: 'Signer response is not the expected JSON object',
  SIGNER_REJECTED: 'Signer rejected the command',
  SIGNER_VERSION_MISSING: 'Legacy signer response has no version declaration',
  SIGNER_VERSION_MISMATCH: 'Signer version declaration does not match configuration',
  SIGNER_INVALID_HEX: 'Signer response contains invalid byte fields',
  SIGNER_EMPTY_SIGNATURE: 'Signer returned an empty signature'
});
export const isSignerFailureCode = code => typeof code === 'string' && Object.hasOwn(messages, code);
export class SignerError extends Error {
  constructor(code) { super(messages[code] ?? messages.SIGNER_FAILED); this.code = isSignerFailureCode(code) ? code : 'SIGNER_FAILED'; }
}
export const signerFailureCode = error => error instanceof SignerError ? error.code : 'SIGNER_FAILED';
