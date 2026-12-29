/** fastify.d.ts — what each legacy request carries: its timing and its licence. */

import type { ServerInfo, Timing } from '../http/responder.js';
import type { Logger } from '../logger.js';
import type { Licence } from '../http/licence.js';
import type { AttributionOutcome, SiteRef } from '../sites/attribution.js';
import type { V3KeyDetails } from '../v3/auth.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** ss2's `res.locals.timing`. Set once, on every request, before routing. */
    timing: Timing;
    /**
     * ss2's `res.locals.licence`. Always an object — an unauthenticated request
     * carries the id-0 empty licence, never null.
     */
    licence: Licence;
    /** The /v3 key's details; null until a /v3 route authenticates the request. */
    v3Key: V3KeyDetails | null;
    /** The site the request is attributed to; null when none could be. */
    site: SiteRef | null;
    /** How attribution decided `site`; null when it did not run or failed. */
    attributionOutcome: AttributionOutcome | null;
    /** The client's address, through trusted proxies only (`http/client-address.ts`). */
    clientAddress: string;
    /** The project logger. */
    logger: Logger;
    /** The development-only `diagnostics` block's server details; null in production. */
    serverInfo: ServerInfo | null;
  }
}
