/**
 * v3/problems.ts — RFC 9457 problem responses for every /v3 failure, plus `timing`.
 *
 * See `docs/api-v3.md` (*Errors*).
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import { recordEnd } from '../http/responder.js';

/** Where each problem type is documented. */
const PROBLEM_TYPE_BASE = 'https://spamshield.cloud/problems/';

/** The problem types /v3 sends, with their status and title. */
export const PROBLEMS = {
  validation: { status: 400, title: 'The request is not valid' },
  'missing-credentials': { status: 401, title: 'No API key was sent' },
  'invalid-credentials': { status: 401, title: 'The API key is not recognised or not active' },
  'insufficient-scope': { status: 403, title: 'The API key lacks the scope this route needs' },
  'source-not-allowed': {
    status: 403,
    title: 'The API key may not be used from this address',
  },
  'account-on-hold': { status: 403, title: 'The account is on hold' },
  'account-blocked': { status: 403, title: 'The account is blocked' },
  'not-found': { status: 404, title: 'Not found' },
  'domain-taken': { status: 409, title: 'Another account owns this domain' },
  'email-taken': { status: 409, title: 'Another account has this email address' },
  'plan-locked': { status: 409, title: 'The account is on a custom plan' },
  'limit-reached': { status: 409, title: "The account is at its plan's limit" },
  'payload-too-large': { status: 413, title: 'The request body is too large' },
  'unsupported-media-type': { status: 415, title: 'Request bodies must be application/json' },
  'plan-not-provisionable': { status: 422, title: 'No provisionable plan has that name' },
  'quota-exhausted': { status: 429, title: 'The daily call quota is used up' },
  'provisioning-cap': { status: 429, title: "Today's provisioning cap is reached" },
  internal: { status: 500, title: 'Internal error' },
  unavailable: { status: 503, title: 'Temporarily unavailable' },
  'kind-disabled': { status: 503, title: 'This server has switched the kind off' },
} as const;

export type ProblemName = keyof typeof PROBLEMS;

/** One entry in a validation problem's `errors`. */
export interface ProblemFieldError {
  path: string;
  message: string;
}

/** Extra members a problem may carry, such as `detail`, `errors` or `requiredScope`. */
export type ProblemExtensions = Record<string, unknown> & {
  detail?: string;
  errors?: ProblemFieldError[];
};

/** The problem body, without sending it. */
export function buildProblem(
  request: FastifyRequest,
  name: ProblemName,
  extensions: ProblemExtensions = {},
): Record<string, unknown> {
  const problem = PROBLEMS[name];
  return {
    timing: recordEnd(request.timing),
    type: `${PROBLEM_TYPE_BASE}${name}`,
    title: problem.title,
    status: problem.status,
    ...extensions,
  };
}

/** Send a problem response as `application/problem+json`. */
export function sendProblem(
  request: FastifyRequest,
  reply: FastifyReply,
  name: ProblemName,
  extensions: ProblemExtensions = {},
): FastifyReply {
  return reply
    .code(PROBLEMS[name].status)
    .type('application/problem+json; charset=utf-8')
    .send(buildProblem(request, name, extensions));
}
