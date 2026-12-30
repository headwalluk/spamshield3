/** app.ts — builds the Fastify app without listening, so tests can call it with `inject()`. */

import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import type { Knex } from 'knex';
import formbody from '@fastify/formbody';
import qs from 'qs';
import type { Config } from './config.js';
import type { Logger } from './logger.js';
import type { LookupRegistry } from './lookups/index.js';
import type { Lookups } from './scoring/lookups.js';
import type { ClassifierRegistry } from './scoring/message-checker.js';
import type { IpEventLogger } from './reputation/events.js';
import { createLicenceStore, emptyLicence, resolveLicence } from './http/licence.js';
import type { LicenceStore } from './http/licence.js';
import { startTiming, type ServerInfo } from './http/responder.js';
import {
  HOME_PAGE_CSP,
  loadHomePageAssets,
  prefersHtml,
  renderHomePage,
} from './http/home-page.js';
import type { CallMeter } from './http/metering.js';
import type { MessageLogger } from './http/message-log.js';
import { registerMessageRoutes } from './http/routes/message.js';
import { registerIpRoutes, type ResetAuditEntry } from './http/routes/ip.js';
import { registerLookupRoutes } from './http/routes/lookups.js';
import type { ReputationEngine } from './reputation/engine.js';
import type { AllowListManager } from './reputation/allow-list.js';
import type { ServiceRegistry } from './http/metering.js';
import { attributeRequest, createSiteStore, type SiteStore } from './sites/attribution.js';
import { createV3KeyStore, type V3KeyStore } from './v3/auth.js';
import { createClientAddressResolver, type ClientAddressResolver } from './http/client-address.js';
import { createMetricsStore, type MetricsStore } from './metrics/daily-events.js';
import { createProvisioningService, type ProvisioningCaps } from './provisioning/service.js';
import { createProvisioningStore, type ProvisioningStore } from './provisioning/store.js';
import { isV3Path, registerV3 } from './v3/index.js';
import type { KindSpec } from './v3/kinds.js';
import { createClassificationStore, type ClassificationStore } from './v3/classifications.js';
import { packageMeta } from './package-meta.js';

/**
 * ss2's body cap, matching `express.urlencoded/json({ limit: '100kb' })`.
 * Stated in bytes because Fastify takes a number.
 */
const BODY_LIMIT_BYTES = 100 * 1024;

export interface BuildAppOptions {
  /** The loaded settings. */
  config: Config;
  /** The project logger; Fastify's own logger is off. */
  logger: Logger;
  /**
   * The database handle the default stores and the routes use. Tests pass a lazy one that
   * never connects, or a fake, for the `reset all` delete and the bad-countries query.
   */
  database: Knex;
  /**
   * The populated lookups. Optional so a test can build the app without a
   * database; the scoring routes will require it once they exist.
   */
  registry?: LookupRegistry;
  /**
   * Where licences are looked up. Defaults to the real database; a test supplies
   * a fake so the auth tiers can be exercised without one.
   */
  licenceStore?: LicenceStore;
  /** Where /v3 Bearer keys are looked up. Defaults to the real database. */
  v3KeyStore?: V3KeyStore;
  /** Where sites are found and registered. Defaults to the real database; null skips attribution. */
  siteStore?: SiteStore | null;
  /** Whether an unknown `X-Caller` domain becomes a site. Defaults to `SS3_SITE_AUTO_REGISTER`. */
  autoRegisterSites?: boolean;
  /** The kinds /v3 serves. Defaults to every kind this build has; tests supply their own. */
  v3KindSpecs?: readonly KindSpec[];
  /** Where provisioning reads and writes. Defaults to the real database. */
  provisioningStore?: ProvisioningStore;
  /** The daily caps on each provisioner. Defaults to the settings. */
  provisioningCaps?: ProvisioningCaps;
  /** How a request's client address is found. Defaults to the trusted-proxy settings. */
  clientAddress?: ClientAddressResolver;
  /** Where v3 classifications are recorded. Defaults to the real database. */
  classificationStore?: ClassificationStore;
  /** Where `/v3/metrics` reads its totals. Defaults to the real database. */
  metricsStore?: MetricsStore;
  /** The scoring dependencies. Required for `POST /message` to be registered. */
  scoring?: {
    classifiers: ClassifierRegistry;
    lookups: Lookups;
    meter: CallMeter;
    eventLogger: IpEventLogger;
    /** The client lookups `classify/registration` makes; defaults to `reputationRoutes`'. */
    reputation?: ReputationEngine;
    /**
     * Writes the `recent_messages` row. Omit to disable message logging — which
     * is what a test does, and what a deployment would do if it chose not to
     * retain message bodies at all.
     */
    messageLogger?: MessageLogger;
  };
  /** The reputation surface. Required for the `/ip/*` routes to be registered. */
  reputationRoutes?: {
    reputation: ReputationEngine;
    eventLogger: IpEventLogger;
    allowList: AllowListManager;
    meter: CallMeter;
    auditReset: (entry: ResetAuditEntry) => void;
  };
  /** The read-only surface — status, account, and the two public rule lists. */
  lookupRoutes?: {
    classifiers: ClassifierRegistry;
    services: ServiceRegistry;
    apiName: string;
    apiVersion: string;
  };
}

/** Build the Fastify app: legacy routes, /v3 and the health probes. */
export function buildApp({
  config,
  logger,
  database,
  registry,
  scoring,
  reputationRoutes,
  lookupRoutes,
  licenceStore = createLicenceStore(database),
  v3KeyStore = createV3KeyStore(database),
  siteStore = createSiteStore(database),
  autoRegisterSites = config.sites.autoRegister,
  v3KindSpecs,
  provisioningStore = createProvisioningStore(database),
  provisioningCaps = config.provisioning,
  clientAddress = createClientAddressResolver(config.clientAddress),
  classificationStore = createClassificationStore(database, config.classifications.hashSalt),
  metricsStore = createMetricsStore(database),
}: BuildAppOptions): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: BODY_LIMIT_BYTES });
  const serverInfo: ServerInfo = {
    server: { host: config.server.host, port: config.server.port },
    isDevelopment: config.isDevelopment,
  };

  // ⚠ The WordPress plugin posts form-encoded bodies with nested names such as
  // `countryRestriction[countryCodes][0]`. Fastify parses only JSON, and `querystring` doesn't nest.
  // `plainObjects` gives null-prototype objects, so a field named `__proto__` is kept as a field.
  void app.register(formbody, {
    bodyLimit: BODY_LIMIT_BYTES,
    parser: (body: string) => qs.parse(body, { plainObjects: true, depth: 32 }),
  });

  // Set here and not with `decorateRequest`, which would share one object between all requests.
  // ⚠ Timing starts before anything can reply: the WordPress plugin discards a reply without it.
  app.addHook('onRequest', async (request) => {
    request.timing = startTiming();
    request.licence = emptyLicence();
    request.v3Key = null;
    request.site = null;
    request.attributionOutcome = null;
    request.clientAddress = clientAddress(request);
    request.logger = logger;
    request.serverInfo = config.isDevelopment ? serverInfo : null;
  });

  // Fastify's logger is off, so server errors are logged here.
  app.addHook('onError', async (request, unusedReply, error) => {
    if ((error.statusCode ?? 500) >= 500) {
      logger.error(`${request.method} ${request.url} failed`, { error });
    }
  });

  // The text of a server error is kept from the caller. Any other error is answered as Fastify would.
  app.setErrorHandler((error: FastifyError, unusedRequest, reply) => {
    const statusCode = error.statusCode ?? 500;
    if (statusCode >= 500) {
      void reply
        .code(statusCode)
        .send({ statusCode, error: 'Internal Server Error', message: 'Internal error' });
    } else {
      void reply.send(error);
    }
  });

  if (config.isDevelopment) {
    app.addHook('onResponse', async (request, reply) => {
      logger.debug(`${request.method} ${request.url} ${reply.statusCode}`, {
        responseTimeMs: Math.round(reply.elapsedTime),
      });
    });
  }

  // ss2's global response headers. A route that sets its own Cache-Control keeps it.
  app.addHook('onSend', async (unusedRequest, reply, payload) => {
    if (!reply.hasHeader('Cache-Control')) {
      void reply.header('Cache-Control', 'no-store');
    }
    return payload;
  });

  // ss2's `setLicenceInfoFromRequest`. A `preHandler` rather than `onRequest`
  // because it reads an `apikey` fallback out of the parsed body.
  // /v3 authenticates per route from `Authorization: Bearer` instead (`v3/auth.ts`).
  // Site attribution follows a matched key; it never changes the response.
  app.addHook('preHandler', async (request, reply) => {
    if (!isV3Path(request.url)) {
      const row = await resolveLicence(licenceStore, request, reply);
      if (row && siteStore && !reply.sent) {
        await attributeRequest(siteStore, request, row, { autoRegister: autoRegisterSites });
      }
    }
  });

  // ── Tier 0 — public ──────────────────────────────────────────────────────

  const homePageAssets = loadHomePageAssets();

  /** Runs `SELECT 1` against the pool; logs and returns the error on failure. */
  const checkDatabase = async (): Promise<Error | null> => {
    let failure: Error | null = null;
    try {
      await database.raw('SELECT 1');
    } catch (error) {
      failure = error as Error;
      logger.error('database health check failed', { error });
    }
    return failure;
  };

  // Liveness banner. Browsers get the HTML landing page; everything else keeps the JSON.
  app.get('/', async (request, reply) => {
    if (prefersHtml(request.headers.accept)) {
      const isDatabaseHealthy = (await checkDatabase()) === null;
      return reply
        .code(isDatabaseHealthy ? 200 : 503)
        .header('Content-Security-Policy', HOME_PAGE_CSP)
        .type('text/html; charset=utf-8')
        .send(
          renderHomePage({
            isDatabaseHealthy,
            ...(lookupRoutes ? { apiVersion: lookupRoutes.apiVersion } : {}),
          }),
        );
    }
    return {
      name: 'SpamShield 3',
      status: 'ok',
      environment: config.isDevelopment ? 'development' : 'production',
    };
  });

  // The landing page's self-hosted fonts and logo: one fixed route per file, served from memory.
  for (const [urlPath, asset] of homePageAssets) {
    app.get(urlPath, async (unusedRequest, reply) =>
      reply
        .header('Cache-Control', 'public, max-age=604800')
        .type(asset.contentType)
        .send(asset.body),
    );
  }

  // Liveness probe — no dependencies.
  app.get('/ping', async () => ({ message: 'pong' }));

  // Readiness probe — exercises the knex pool against MariaDB.
  app.get('/health/db', async (unusedRequest, reply) => {
    if ((await checkDatabase()) !== null) {
      reply.code(503);
      return { db: 'error', message: 'The database did not answer. The log says why.' };
    }
    return { db: 'ok' };
  });

  // Rule counts held in RAM. Reads no database — it reports what this worker
  // would actually score against right now, which is what makes a stalled
  // reload visible before it shows up as a drop in the spam catch rate.
  if (registry) {
    app.get('/health/lookups', async () => ({
      lookups: Object.fromEntries(
        registry.reloadables.map((lookup) => [lookup.name, lookup.size()]),
      ),
    }));
  }

  // ── Scoring ──────────────────────────────────────────────────────────────

  if (scoring) {
    registerMessageRoutes(app, {
      registry: scoring.classifiers,
      lookups: scoring.lookups,
      meter: scoring.meter,
      eventLogger: scoring.eventLogger,
      ...(scoring.messageLogger ? { messageLogger: scoring.messageLogger } : {}),
    });
  }

  // ⚠ These need the lookups, so they register only when the registry is
  // present — a test app built without one simply has no `/ip/*` routes rather
  // than routes that throw on first use.
  if (reputationRoutes && registry) {
    registerIpRoutes(app, {
      db: database,
      reputation: reputationRoutes.reputation,
      eventLogger: reputationRoutes.eventLogger,
      allowList: reputationRoutes.allowList,
      badNetworks: registry.lookups.badNetworks,
      meter: reputationRoutes.meter,
      auditReset: reputationRoutes.auditReset,
    });
  }

  if (lookupRoutes && registry) {
    registerLookupRoutes(app, {
      db: database,
      classifiers: lookupRoutes.classifiers,
      services: lookupRoutes.services,
      badFields: registry.lookups.badFields,
      countries: registry.lookups.countries,
      apiName: lookupRoutes.apiName,
      apiVersion: lookupRoutes.apiVersion,
      serverInfo,
    });
  }

  registerV3(app, {
    auth: { keyStore: v3KeyStore, siteStore, autoRegisterSites },
    serverName: config.v3.serverName,
    serverVersion: packageMeta.version,
    instanceName: config.v3.instanceName,
    keySignupUrl: config.v3.keySignupUrl,
    disabledKinds: config.v3.disabledKinds,
    ...(v3KindSpecs ? { kindSpecs: v3KindSpecs } : {}),
    provisioning: createProvisioningService(provisioningStore, provisioningCaps),
    metrics: metricsStore,
    ...(scoring
      ? {
          classify: {
            classifiers: scoring.classifiers,
            lookups: scoring.lookups,
            reputation: scoring.reputation ?? reputationRoutes?.reputation ?? null,
            meter: scoring.meter,
            eventLogger: scoring.eventLogger,
            classificationStore,
          },
        }
      : {}),
    ...(reputationRoutes
      ? {
          classifyIp: {
            reputation: reputationRoutes.reputation,
            meter: reputationRoutes.meter,
          },
        }
      : {}),
  });

  return app;
}
