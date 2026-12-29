/**
 * server.ts — process bootstrap: load the rules, build the app, bind the port,
 * shut down cleanly.
 */

import { buildApp } from './app.js';
import { loadConfigFromEnvironment, type LoadedConfig } from './config.js';
import { EXIT_CONFIG, migrationError, operatorError } from './config/problems.js';
import { createDatabase } from './db.js';
import { createLogger } from './logger.js';
import { createLookupRegistry } from './lookups/index.js';
import { createClassifierRegistry } from './scoring/message-checker.js';
import { createReputationEngine } from './reputation/engine.js';
import { createGeoIpLookup } from './reputation/geoip.js';
import { createIpEventLogger } from './reputation/events.js';
import { createAllowListManager } from './reputation/allow-list.js';
import { createConfiguredTrustedProviders } from './reputation/configured-providers.js';
import { ServiceRegistry, createCallMeter } from './http/metering.js';
import { createMessageLogger } from './http/message-log.js';
import { packageMeta } from './package-meta.js';

/** Load the settings, or print every problem and exit with EX_CONFIG. */
function loadSettingsOrExit(): LoadedConfig {
  let loaded: LoadedConfig;
  try {
    loaded = loadConfigFromEnvironment();
  } catch (error) {
    const forOperator = operatorError(error);
    if (forOperator === null) {
      throw error;
    }
    console.error(forOperator.message);
    process.exit(EXIT_CONFIG);
  }
  return loaded;
}

/** Load the rules, build the app and listen; refuse to start on anything missing. */
async function start(): Promise<void> {
  const { config, warnings } = loadSettingsOrExit();
  const logger = createLogger({ level: config.logLevel, tag: 'server' });
  for (const warning of warnings) {
    logger.warn(warning);
  }
  const db = createDatabase(config.db, logger.child('db'));

  // The worker index offsets this process's reload schedule from its siblings: docs/rule-lookups.md.
  const registry = createLookupRegistry(db, {
    logger: logger.child('lookups'),
    workerIndex: config.workerIndex,
  });

  try {
    // Load the rules before opening the port, or messages would be scored against none. See
    // `docs/parity.md` (*Cold start*).
    await registry.loadAll();

    // Same reasoning for the service table: every metered call would error
    // without it, so a failure here is fatal rather than logged.
    const services = new ServiceRegistry(db);
    await services.load();

    // A call type with no row is not metered at all: every call logs an error and counts
    // against nothing. Migration `012` adds any that are missing.
    const missingCallTypes = services.missingCallTypes();
    if (missingCallTypes.length > 0) {
      throw migrationError([`api_call_types has no row for ${missingCallTypes.join(', ')}.`]);
    }

    const { lookups } = registry;

    // ⚠ Trusted networks load before the reputation engine that reads them. The GeoIP files are opened once.
    const trustedProviders = createConfiguredTrustedProviders(config, logger.child('providers'));
    await trustedProviders.load();

    const reputationLogger = logger.child('reputation');
    const geoip = createGeoIpLookup({ countries: lookups.countries, logger: reputationLogger });
    const reputation = createReputationEngine({
      db,
      geoip,
      trustedProviders,
      badNetworks: lookups.badNetworks,
      datacenterAsns: lookups.datacenterAsns,
      logger: reputationLogger,
    });

    const classifiers = createClassifierRegistry(lookups, { reputation });

    // Refuse to serve with a stand-in classifier: known spammers and blocked countries would go unscored.
    if (classifiers.pendingClassifiers.length > 0) {
      throw new Error(
        `Refusing to serve traffic: ${classifiers.pendingClassifiers.length} classifier(s) are ` +
          `placeholders and would under-score every message — ` +
          `${classifiers.pendingClassifiers.join(', ')}`,
      );
    }

    const meter = createCallMeter(db, services);
    const eventLogger = createIpEventLogger({ db, geoip });

    const app = buildApp({
      config,
      logger,
      database: db,
      registry,
      scoring: {
        classifiers,
        lookups,
        reputation,
        meter,
        eventLogger,
        messageLogger: createMessageLogger(db, (error: unknown) => {
          logger.error('Failed to log message', { error });
        }),
      },
      reputationRoutes: {
        reputation,
        eventLogger,
        allowList: createAllowListManager({ db, reputation }),
        meter,
        // ⚠ A reset clears the address for every account and can't be undone, so it is logged as a warning.
        auditReset: (entry) => {
          logger.warn(
            `RESET ip_log for ${entry.ipAddress} by licence ${entry.licenceId} ` +
              `(${entry.clientHostName || 'unknown caller'}) — ${entry.rowsDeleted} row(s) ` +
              `deleted at ${entry.at.toISOString()}`,
          );
        },
      },
      lookupRoutes: {
        classifiers,
        services,
        apiName: packageMeta.name,
        apiVersion: packageMeta.version,
      },
    });

    // Timers only once everything above has succeeded.
    registry.start();
    trustedProviders.start();

    // Stop the timers, close the HTTP server and drain the knex pool on shutdown.
    const shutdown = async (signal: string): Promise<void> => {
      logger.info(`${signal} received, shutting down`);
      registry.stop();
      trustedProviders.stop();
      await app.close();
      await db.destroy();
      process.exit(0);
    };

    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.on(signal, () => {
        void shutdown(signal);
      });
    }

    await app.listen({ host: config.server.host, port: config.server.port });
  } catch (error) {
    // An operator-fixable problem is printed plainly; anything else keeps its stack trace.
    const forOperator = operatorError(error);
    if (forOperator === null) {
      logger.error('Start-up failed', { error });
    } else {
      console.error(forOperator.message);
    }
    registry.stop();
    await db.destroy().catch((closeError: unknown) => {
      logger.error('Failed to close the database pool', { error: closeError });
    });
    process.exit(forOperator === null ? 1 : EXIT_CONFIG);
  }
}

void start();
