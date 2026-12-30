/**
 * v3/index.ts — the /v3 route family, as one encapsulated Fastify plugin.
 *
 * See `docs/api-v3.md`. JSON bodies only; every failure is a problem response (`problems.ts`);
 * access is declared per route (`auth.ts`).
 */

import type { FastifyError, FastifyInstance, FastifyRequest } from 'fastify';
import { recordEnd } from '../http/responder.js';
import { PUBLIC, v3Access, type V3Auth } from './auth.js';
import { sendProblem, type ProblemFieldError } from './problems.js';
import { rateLimitHeaders } from './quota.js';
import { KIND_HANDLERS, KIND_SPECS, type KindSpec } from './kinds.js';
import { registerAccountRoutes } from './routes/account.js';
import { registerClassifyRoutes, type ClassifyDependencies } from './routes/classify.js';
import { registerClassifyIpRoute, type ClassifyIpDependencies } from './routes/classify-ip.js';
import { registerDiscoveryRoutes } from './routes/discovery.js';
import { registerMetricsRoute } from './routes/metrics.js';
import { registerProvisioningRoutes } from './routes/provisioning.js';
import type { MetricsStore } from '../metrics/daily-events.js';
import type { ProvisioningService } from '../provisioning/service.js';

export const V3_PREFIX = '/v3';

export interface V3Options {
  auth: V3Auth;
  serverName: string;
  serverVersion: string;
  instanceName: string;
  keySignupUrl: string;
  disabledKinds: readonly string[];
  /** Defaults to every kind this build serves. */
  kindSpecs?: readonly KindSpec[];
  /** The provisioning rules behind `/v3/provisioning/*`. */
  provisioning: ProvisioningService;
  /** The totals behind `/v3/metrics`. */
  metrics: MetricsStore;
  /** The scoring behind `/v3/classify/*`. Omitted, those routes are not registered. */
  classify?: Omit<ClassifyDependencies, 'handlers' | 'disabledKinds' | 'engineVersion'>;
  /** The reputation behind `/v3/classify/ip`. Omitted, that route is not registered. */
  classifyIp?: Omit<ClassifyIpDependencies, 'disabledKinds' | 'engineVersion'>;
}

/** Whether a request path belongs to /v3, so legacy key resolution skips it. */
export function isV3Path(url: string): boolean {
  const path = url.split('?')[0] ?? '';
  return path === V3_PREFIX || path.startsWith(`${V3_PREFIX}/`);
}

/** Whether the request carries a body, judged from its headers. */
function hasBody(request: FastifyRequest): boolean {
  const contentLength = request.headers['content-length'];
  return (
    request.headers['transfer-encoding'] !== undefined ||
    (contentLength !== undefined && contentLength !== '0')
  );
}

/** Whether a Content-Type header names JSON. */
function isJsonContentType(contentType: string | undefined): boolean {
  const mediaType = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return mediaType === 'application/json' || /^application\/[a-z0-9.+-]+\+json$/.test(mediaType);
}

/** Fastify validation errors as problem `errors`, one per failure. */
function validationErrors(error: FastifyError): ProblemFieldError[] {
  return (error.validation ?? []).map((failure) => ({
    path: failure.instancePath || '/',
    message: failure.message ?? 'is not valid',
  }));
}

/** Register the /v3 routes under their prefix. */
export function registerV3(app: FastifyInstance, options: V3Options): void {
  void app.register(
    async (v3) => {
      v3.addHook('onRequest', async (request, reply) => {
        if (hasBody(request) && !isJsonContentType(request.headers['content-type'])) {
          return sendProblem(request, reply, 'unsupported-media-type');
        }
        return undefined;
      });

      // Every authenticated response reports the quota, so clients can warn before it runs out.
      v3.addHook('onSend', async (request, reply, payload) => {
        for (const [name, value] of Object.entries(rateLimitHeaders(request.licence, new Date()))) {
          void reply.header(name, value);
        }
        return payload;
      });

      v3.setNotFoundHandler((request, reply) => {
        sendProblem(request, reply, 'not-found', {
          detail: `No route ${request.method} ${request.url.split('?')[0] ?? ''}.`,
        });
      });

      v3.setErrorHandler((error: FastifyError, request, reply) => {
        if (error.validation) {
          sendProblem(request, reply, 'validation', { errors: validationErrors(error) });
        } else if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
          sendProblem(request, reply, 'payload-too-large');
        } else if (error.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
          sendProblem(request, reply, 'unsupported-media-type');
        } else if (error.statusCode === 400) {
          sendProblem(request, reply, 'validation', {
            errors: [{ path: '/', message: error.message }],
          });
        } else {
          // Logged by the app's onError hook.
          sendProblem(request, reply, 'internal');
        }
      });

      v3.get('/ping', v3Access(options.auth, PUBLIC), async (request) => ({
        timing: recordEnd(request.timing),
        status: 'ok',
      }));

      registerDiscoveryRoutes(v3, {
        auth: options.auth,
        serverName: options.serverName,
        serverVersion: options.serverVersion,
        instanceName: options.instanceName,
        keySignupUrl: options.keySignupUrl,
        disabledKinds: options.disabledKinds,
        kindSpecs: options.kindSpecs ?? KIND_SPECS,
      });
      registerAccountRoutes(v3, options.auth);
      registerMetricsRoute(v3, options.auth, options.metrics);
      if (options.classify) {
        registerClassifyRoutes(v3, options.auth, {
          ...options.classify,
          handlers: KIND_HANDLERS,
          disabledKinds: options.disabledKinds,
          engineVersion: options.serverVersion,
        });
      }
      if (options.classifyIp) {
        registerClassifyIpRoute(v3, options.auth, {
          ...options.classifyIp,
          disabledKinds: options.disabledKinds,
          engineVersion: options.serverVersion,
        });
      }
      registerProvisioningRoutes(v3, options.auth, options.provisioning);
    },
    { prefix: V3_PREFIX },
  );
}
