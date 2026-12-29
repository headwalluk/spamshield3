/**
 * http/metering.ts — the daily call quota.
 *
 * ⚠ Four legacy routes need calls left, but only `GET /ip/:ipAddress` and `POST /message` use one.
 * Changing that would change what customers are charged for.
 */

import type { Knex } from 'knex';
import type { Licence } from './licence.js';

/** The call types metered against, by name. Ids come from `api_call_types`. */
export const CALL_TYPE_NAMES = [
  'ip-reputation',
  'classify-message',
  'scan-url',
  'classify-comment',
  'classify-forum-post',
  'classify-registration',
] as const;

export type CallTypeName = (typeof CALL_TYPE_NAMES)[number];

interface ServiceRow {
  id: number;
  name: string;
  description: string | null;
  is_enabled: number;
}

export interface Service {
  callTypeId: number;
  description: string | null;
  isActive: boolean;
}

/**
 * The call types, loaded once at start-up. A failure to load them is fatal, because without them no
 * call could be counted.
 */
export class ServiceRegistry {
  private services = new Map<string, Service>();

  constructor(private readonly db: Knex) {}

  async load(): Promise<void> {
    const rows = (await this.db
      .select('id', 'name', 'description', 'is_enabled')
      .from('api_call_types')) as ServiceRow[];

    for (const row of rows) {
      this.services.set(row.name, {
        callTypeId: row.id,
        description: row.description,
        isActive: row.is_enabled > 0,
      });
    }
  }

  /** The call types this build meters against that the table has no row for. */
  missingCallTypes(): CallTypeName[] {
    return CALL_TYPE_NAMES.filter((name) => !this.services.has(name));
  }

  /** ss2's `getApiCallTypeId`. Returns 0 — an invalid id — for an unknown name. */
  getApiCallTypeId(name: string): number {
    return this.services.get(name)?.callTypeId ?? 0;
  }

  /** The services as `GET /status` reports them, without their internal ids. */
  describe(): Record<string, { isActive: boolean; description: string | null }> {
    return Object.fromEntries(
      [...this.services.entries()].map(([name, service]) => [
        name,
        { isActive: service.isActive, description: service.description },
      ]),
    );
  }

  get size(): number {
    return this.services.size;
  }
}

/**
 * Record one metered call.
 *
 * ⚠ The primary key is the licence and the time in microseconds, so two calls can collide. Callers log
 * the failure and still send their answer.
 */
export async function logApiCall(
  db: Knex,
  services: ServiceRegistry,
  licence: Licence,
  callTypeName: CallTypeName,
): Promise<void> {
  const callTypeId = services.getApiCallTypeId(callTypeName);

  if (callTypeId <= 0) {
    throw new Error(`Bad call API call type: ${callTypeName} (id: ${callTypeId})`);
  }

  if (licence.id <= 0) {
    throw new Error('Bad call API licence id');
  }

  if (licence.apiKeyId === undefined || licence.apiKeyId <= 0) {
    throw new Error('Bad call API licence API Key id');
  }

  // `call_time` defaults to NOW(6) and `call_date` is generated from it, so
  // neither is supplied — the database derives both.
  await db('api_call_log').insert({
    licence_id: licence.id,
    api_key_id: licence.apiKeyId,
    call_type_id: callTypeId,
  });
}

/** Records a metered call. An interface, so tests can supply a fake. */
export interface CallMeter {
  record(licence: Licence, callTypeName: CallTypeName): Promise<void>;
}

/** The production `CallMeter`. */
export function createCallMeter(db: Knex, services: ServiceRegistry): CallMeter {
  return {
    record: (licence, callTypeName) => logApiCall(db, services, licence, callTypeName),
  };
}
