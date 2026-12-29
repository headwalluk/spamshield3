/** reputation/errors.ts — an error the caller caused, and may be shown. */

/** The request can't be carried out as asked. Its message is safe to send to the caller. */
export class InvalidIpRequestError extends Error {
  override readonly name = 'InvalidIpRequestError';
}
