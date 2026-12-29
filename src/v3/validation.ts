/**
 * v3/validation.ts — the /v3 request validator: every error listed, no type coercion.
 *
 * See `docs/api-v3.md` (*Errors*). Applied per route; the provisioning routes still use Fastify's
 * default compiler.
 */

import { Ajv, type AnySchema, type ValidateFunction } from 'ajv';
import { parseAddress } from '../auth/networks.js';

/** An IPv4 or IPv6 address, strictly parsed, with no surrounding whitespace. */
export const IP_ADDRESS_FORMAT = 'ip-address';

/** Whether a string is a strict IP address with nothing around it. */
function isIpAddress(value: string): boolean {
  return value === value.trim() && parseAddress(value) !== null;
}

/** A Fastify `validatorCompiler` for /v3 request bodies. */
export function createV3ValidatorCompiler(): (route: { schema: AnySchema }) => ValidateFunction {
  const ajv = new Ajv({
    allErrors: true,
    coerceTypes: false,
    removeAdditional: false,
    useDefaults: false,
    allowUnionTypes: true,
  });
  ajv.addFormat(IP_ADDRESS_FORMAT, { type: 'string', validate: isIpAddress });

  return ({ schema }) => ajv.compile(schema);
}
