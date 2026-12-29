/**
 * provisioning/service.ts — the rules for what a provisioner may do to the accounts it owns.
 *
 * See `docs/accounts-sites-and-keys.md` (*Provisioners*). Routes call these and map the outcome to
 * a response; every change is written to `provisioning_log`, which the daily caps count.
 */

import {
  DEFAULT_KEY_SCOPES,
  EMAIL_PATTERN,
  apiKeyHint,
  generateLegacyApiKey,
  generatePrefixedApiKey,
  hashApiKey,
  PREFIXED_KEY_PREFIX,
} from '../auth/api-keys.js';
import { MAX_NETWORKS_PER_KEY, normaliseNetworkList } from '../auth/networks.js';
import { siteDomainFrom } from '../sites/domains.js';
import type { ProblemExtensions, ProblemFieldError, ProblemName } from '../v3/problems.js';
import type {
  AccountColumns,
  PlanRecord,
  ProvisionedAccount,
  ProvisionedKey,
  ProvisioningAction,
  ProvisioningStore,
} from './store.js';

/** The longest label a key may carry: the width of `api_keys.notes`. */
export const MAX_LABEL_LENGTH = 100;

/** The daily caps on each provisioner, from `.env`. */
export interface ProvisioningCaps {
  maxAccountsPerDay: number;
  maxChangesPerDay: number;
  maxKeysPerDay: number;
}

/** Who is provisioning, from where, on which UTC day. */
export interface ProvisioningContext {
  provisionerAccountId: number;
  apiKeyId: number;
  sourceAddress: string;
  today: string;
}

/** A success with its HTTP status, or a problem to send. */
export type ProvisioningOutcome<Value> =
  | { ok: true; status: 200 | 201; value: Value }
  | { ok: false; problem: ProblemName; extensions?: ProblemExtensions };

/** A key as the shop sees it. The value itself is only ever in the mint response. */
export interface KeyView {
  id: number;
  hint: string | null;
  mode: 'website' | 'custom';
  label: string | null;
  site: { id: number; domain: string } | null;
  allowedNetworks: string[];
  isLegacy: boolean;
}

/** An account as the shop sees it. */
export interface AccountView {
  ref: string;
  id: number;
  email: string | null;
  name: string | null;
  plan: { name: string; title: string; isCustom: boolean };
  limits: { dailyQuota: number; maxSites: number | null; maxKeys: number | null };
  state: 'active' | 'on-hold';
  /** True when the operator has deactivated or blocked the account. */
  isSuspended: boolean;
  usage: { today: string; usedToday: number };
  sites: Array<{ id: number; domain: string }>;
  keys: KeyView[];
}

/** A plan as the shop sees it. */
export interface PlanView {
  name: string;
  title: string;
  dailyQuota: number | null;
  maxSites: number | null;
  maxKeys: number | null;
}

export interface AccountRequest {
  email?: string;
  name?: string | null;
  plan?: string;
}

export interface MintRequest {
  mode: 'website' | 'custom';
  url?: string;
  label?: string;
  legacy?: boolean;
  allowedNetworks?: string[];
}

export interface KeyChangeRequest {
  label?: string;
  allowedNetworks?: string[];
}

/** Actions counted against the daily change cap. Revoking is never capped. */
const CHANGE_ACTIONS: readonly ProvisioningAction[] = [
  'account-updated',
  'plan-changed',
  'state-changed',
  'key-updated',
];

const CUSTOM_PLAN: PlanView & { isCustom: true } = {
  name: 'custom',
  title: 'Custom',
  dailyQuota: null,
  maxSites: null,
  maxKeys: null,
  isCustom: true,
};

function problem<Value>(
  name: ProblemName,
  extensions?: ProblemExtensions,
): ProvisioningOutcome<Value> {
  return extensions === undefined
    ? { ok: false, problem: name }
    : { ok: false, problem: name, extensions };
}

function invalid<Value>(errors: ProblemFieldError[]): ProvisioningOutcome<Value> {
  return problem('validation', { errors });
}

function keyViewFrom(key: ProvisionedKey): KeyView {
  return {
    id: key.id,
    hint: key.hint,
    mode: key.siteId === null ? 'custom' : 'website',
    label: key.label,
    site: key.siteId === null ? null : { id: key.siteId, domain: key.siteDomain ?? '' },
    allowedNetworks: key.networks,
    isLegacy: key.hint !== null && !key.hint.startsWith(PREFIXED_KEY_PREFIX),
  };
}

/** Validate a label: trimmed, non-empty, within the column width. */
function labelErrors(label: string, path: string): ProblemFieldError[] {
  const trimmed = label.trim();
  const errors: ProblemFieldError[] = [];
  if (trimmed === '') {
    errors.push({ path, message: 'must not be empty' });
  } else if (trimmed.length > MAX_LABEL_LENGTH) {
    errors.push({ path, message: `must be at most ${MAX_LABEL_LENGTH} characters` });
  }
  return errors;
}

/** Normalise a requested network list, or the validation errors it raises. */
function networksFrom(values: readonly string[]): {
  networks: string[];
  errors: ProblemFieldError[];
} {
  const { networks, invalid: invalidEntries } = normaliseNetworkList(values);
  const errors = invalidEntries.map((entry) => ({
    path: '/allowedNetworks',
    message: `"${entry}" is not an address or CIDR`,
  }));
  if (networks.length > MAX_NETWORKS_PER_KEY) {
    errors.push({ path: '/allowedNetworks', message: `at most ${MAX_NETWORKS_PER_KEY} networks` });
  }
  return { networks, errors };
}

/** The provisioning operations, over a store, with the daily caps. */
export function createProvisioningService(store: ProvisioningStore, caps: ProvisioningCaps) {
  const planById = async (planId: number | null): Promise<PlanRecord | undefined> =>
    planId === null ? undefined : (await store.listPlans()).find((plan) => plan.id === planId);

  /** The account, if this provisioner owns one with this reference. */
  const ownedAccount = (context: ProvisioningContext, ref: string) =>
    store.findAccount(context.provisionerAccountId, ref);

  /** A cap problem when today's count for `actions` has reached `maximum`, else null. */
  const capProblem = async (
    context: ProvisioningContext,
    actions: readonly ProvisioningAction[],
    maximum: number,
  ): Promise<ProvisioningOutcome<never> | null> => {
    const count = await store.countActions(context.provisionerAccountId, actions, context.today);
    return count >= maximum
      ? problem('provisioning-cap', {
          detail: `This provisioner has reached its daily cap of ${maximum} for ${actions.join(', ')}.`,
          cap: maximum,
        })
      : null;
  };

  const record = (
    context: ProvisioningContext,
    accountId: number | null,
    action: ProvisioningAction,
    detail: unknown,
  ): Promise<void> =>
    store.log({
      provisionerAccountId: context.provisionerAccountId,
      apiKeyId: context.apiKeyId,
      accountId,
      action,
      sourceAddress: context.sourceAddress,
      detail,
      actionDate: context.today,
    });

  const accountView = async (
    context: ProvisioningContext,
    account: ProvisionedAccount,
  ): Promise<AccountView> => {
    const plan = await planById(account.planId);
    return {
      ref: account.externalRef,
      id: account.id,
      email: account.email,
      name: account.name,
      plan:
        plan && plan.isProvisionable
          ? { name: plan.name, title: plan.title, isCustom: false }
          : { name: CUSTOM_PLAN.name, title: CUSTOM_PLAN.title, isCustom: true },
      limits: {
        dailyQuota: account.dailyQuota,
        maxSites: account.maxSites,
        maxKeys: account.maxKeys,
      },
      state: account.isPaused ? 'on-hold' : 'active',
      isSuspended: !account.isActive || account.isBlocked,
      usage: { today: context.today, usedToday: await store.callsToday(account.id, context.today) },
      sites: await store.listSites(account.id),
      keys: (await store.listKeys(account.id)).map(keyViewFrom),
    };
  };

  /** Reload and present an account after a change. */
  const reloaded = async (
    context: ProvisioningContext,
    ref: string,
    status: 200 | 201,
  ): Promise<ProvisioningOutcome<AccountView>> => {
    const account = await ownedAccount(context, ref);
    if (!account) {
      throw new Error(`provisioned account ${ref} vanished after a change`);
    }
    return { ok: true, status, value: await accountView(context, account) };
  };

  return {
    /** The plans a provisioner may apply. */
    async listPlans(): Promise<PlanView[]> {
      return (await store.listPlans())
        .filter((plan) => plan.isProvisionable)
        .map((plan) => ({
          name: plan.name,
          title: plan.title,
          dailyQuota: plan.dailyQuota,
          maxSites: plan.maxSites,
          maxKeys: plan.maxKeys,
        }));
    },

    async getAccount(
      context: ProvisioningContext,
      ref: string,
    ): Promise<ProvisioningOutcome<AccountView>> {
      const account = await ownedAccount(context, ref);
      return account
        ? { ok: true, status: 200, value: await accountView(context, account) }
        : problem('not-found', { detail: `No account with reference ${ref}.` });
    },

    /** Create the account on a plan, or bring an existing one's email, name and plan up to date. */
    async putAccount(
      context: ProvisioningContext,
      ref: string,
      request: AccountRequest,
    ): Promise<ProvisioningOutcome<AccountView>> {
      const existing = await ownedAccount(context, ref);
      const email = request.email?.trim().toLowerCase();
      const name = request.name === undefined ? undefined : request.name?.trim() || null;
      const errors: ProblemFieldError[] = [];

      if (email !== undefined && !EMAIL_PATTERN.test(email)) {
        errors.push({ path: '/email', message: 'must be an email address' });
      }
      if (!existing && email === undefined) {
        errors.push({ path: '/email', message: 'is required to create an account' });
      }
      if (!existing && request.plan === undefined) {
        errors.push({ path: '/plan', message: 'is required to create an account' });
      }
      if (errors.length > 0) {
        return invalid(errors);
      }

      const plans = await store.listPlans();
      const currentPlan = existing ? plans.find((plan) => plan.id === existing.planId) : undefined;
      const isCurrentlyCustom = existing !== undefined && !currentPlan?.isProvisionable;
      const requestedPlan = plans.find(
        (plan) => plan.name === request.plan && plan.isProvisionable,
      );

      // A custom account may name its own plan (a no-op); any other plan is the operator's call.
      if (isCurrentlyCustom && request.plan !== undefined && request.plan !== CUSTOM_PLAN.name) {
        return problem('plan-locked', {
          detail:
            'A custom plan is changed by the operator only. The account can still be put on hold.',
        });
      }
      if (!isCurrentlyCustom && request.plan !== undefined && !requestedPlan) {
        return problem('plan-not-provisionable', {
          detail: `"${request.plan}" is not a plan this provisioner may apply. See GET /v3/provisioning/plans.`,
        });
      }
      const isPlanChange = requestedPlan !== undefined && requestedPlan.id !== existing?.planId;

      if (email !== undefined && email !== existing?.email) {
        const holder = await store.findAccountIdByEmail(email);
        if (holder !== undefined && holder !== existing?.id) {
          return problem('email-taken');
        }
      }

      let outcome: ProvisioningOutcome<AccountView>;

      if (!existing) {
        const plan = requestedPlan as PlanRecord;
        const cap = await capProblem(context, ['account-created'], caps.maxAccountsPerDay);
        if (cap) {
          return cap;
        }
        const columns: AccountColumns = {
          email: email as string,
          name: name ?? null,
          planId: plan.id,
          dailyQuota: plan.dailyQuota ?? 0,
          maxSites: plan.maxSites,
          maxKeys: plan.maxKeys,
          isPaused: false,
        };
        const accountId = await store.createAccount(context.provisionerAccountId, ref, columns);
        await record(context, accountId, 'account-created', { ref, after: columns });
        outcome = await reloaded(context, ref, 201);
      } else {
        const changes: Partial<AccountColumns> = {};
        if (email !== undefined && email !== existing.email) {
          changes.email = email;
        }
        if (name !== undefined && name !== existing.name) {
          changes.name = name;
        }
        if (isPlanChange && requestedPlan) {
          changes.planId = requestedPlan.id;
          changes.dailyQuota = requestedPlan.dailyQuota ?? 0;
          changes.maxSites = requestedPlan.maxSites;
          changes.maxKeys = requestedPlan.maxKeys;
        }

        if (Object.keys(changes).length > 0) {
          const cap = await capProblem(context, CHANGE_ACTIONS, caps.maxChangesPerDay);
          if (cap) {
            return cap;
          }
          const before = Object.fromEntries(
            Object.keys(changes).map((column) => [
              column,
              existing[column as keyof ProvisionedAccount],
            ]),
          );
          await store.updateAccount(existing.id, changes);
          await record(context, existing.id, isPlanChange ? 'plan-changed' : 'account-updated', {
            before,
            after: changes,
          });
        }
        outcome = await reloaded(context, ref, 200);
      }

      return outcome;
    },

    async setState(
      context: ProvisioningContext,
      ref: string,
      state: 'active' | 'on-hold',
    ): Promise<ProvisioningOutcome<AccountView>> {
      const account = await ownedAccount(context, ref);
      if (!account) {
        return problem('not-found', { detail: `No account with reference ${ref}.` });
      }

      const isPaused = state === 'on-hold';
      if (isPaused !== account.isPaused) {
        const cap = await capProblem(context, CHANGE_ACTIONS, caps.maxChangesPerDay);
        if (cap) {
          return cap;
        }
        await store.updateAccount(account.id, { isPaused });
        await record(context, account.id, 'state-changed', {
          before: account.isPaused ? 'on-hold' : 'active',
          after: state,
        });
      }

      return reloaded(context, ref, 200);
    },

    /** Mint a key on the account. The response is the only place its value ever appears. */
    async mintKey(
      context: ProvisioningContext,
      ref: string,
      request: MintRequest,
    ): Promise<ProvisioningOutcome<{ key: KeyView & { value: string } }>> {
      const account = await ownedAccount(context, ref);
      if (!account) {
        return problem('not-found', { detail: `No account with reference ${ref}.` });
      }
      if (!account.isActive || account.isBlocked) {
        return problem('account-blocked');
      }
      if (account.isPaused) {
        return problem('account-on-hold', {
          detail: 'Keys cannot be minted while the account is on hold.',
        });
      }

      const errors: ProblemFieldError[] = [];
      const domain = request.mode === 'website' ? siteDomainFrom(request.url) : null;
      if (request.mode === 'website' && domain === null) {
        errors.push({
          path: '/url',
          message: "must be the site's address, such as https://example.com/",
        });
      }
      if (request.mode === 'custom' && request.label === undefined) {
        errors.push({ path: '/label', message: 'is required for a custom key' });
      }
      if (request.label !== undefined) {
        errors.push(...labelErrors(request.label, '/label'));
      }
      const { networks, errors: networkErrors } = networksFrom(request.allowedNetworks ?? []);
      errors.push(...networkErrors);
      if (errors.length > 0) {
        return invalid(errors);
      }

      const keys = await store.listKeys(account.id);
      if (account.maxKeys !== null && keys.length >= account.maxKeys) {
        return problem('limit-reached', { limit: 'keys', maximum: account.maxKeys });
      }

      const existingSite = domain === null ? undefined : await store.findSiteByDomain(domain);
      if (existingSite && existingSite.accountId !== account.id) {
        return problem('domain-taken', { domain });
      }
      if (
        domain !== null &&
        !existingSite &&
        account.maxSites !== null &&
        (await store.countSites(account.id)) >= account.maxSites
      ) {
        return problem('limit-reached', { limit: 'sites', maximum: account.maxSites });
      }
      const cap = await capProblem(context, ['key-minted'], caps.maxKeysPerDay);
      if (cap) {
        return cap;
      }

      const site =
        domain === null
          ? undefined
          : (existingSite ?? (await store.createSite(account.id, domain)));
      // Another account may have created the site in the same instant; the first owner keeps it.
      if (site && site.accountId !== account.id) {
        return problem('domain-taken', { domain });
      }
      const siteId = site?.id ?? null;

      const value = request.legacy ? generateLegacyApiKey() : generatePrefixedApiKey();
      const label = request.label?.trim() ?? (domain as string).slice(0, MAX_LABEL_LENGTH);
      const keyId = await store.createKey({
        accountId: account.id,
        siteId,
        keyHash: hashApiKey(value),
        keyHint: apiKeyHint(value),
        label,
        scopeNames: DEFAULT_KEY_SCOPES,
        networks,
      });
      const view: KeyView = {
        id: keyId,
        hint: apiKeyHint(value),
        mode: request.mode,
        label,
        site: siteId === null ? null : { id: siteId, domain: domain as string },
        allowedNetworks: networks,
        isLegacy: Boolean(request.legacy),
      };
      await record(context, account.id, 'key-minted', { key: view });

      return { ok: true, status: 201, value: { key: { ...view, value } } };
    },

    async updateKey(
      context: ProvisioningContext,
      ref: string,
      keyId: number,
      request: KeyChangeRequest,
    ): Promise<ProvisioningOutcome<{ key: KeyView }>> {
      const account = await ownedAccount(context, ref);
      const key = account
        ? (await store.listKeys(account.id)).find((entry) => entry.id === keyId)
        : undefined;
      if (!account || !key) {
        return problem('not-found', { detail: `No active key ${keyId} on account ${ref}.` });
      }

      const errors = request.label === undefined ? [] : labelErrors(request.label, '/label');
      const { networks, errors: networkErrors } = networksFrom(request.allowedNetworks ?? []);
      errors.push(...networkErrors);
      if (errors.length > 0) {
        return invalid(errors);
      }

      const changes: { label?: string; networks?: string[] } = {};
      if (request.label !== undefined && request.label.trim() !== key.label) {
        changes.label = request.label.trim();
      }
      if (
        request.allowedNetworks !== undefined &&
        [...networks].sort().join(',') !== [...key.networks].sort().join(',')
      ) {
        changes.networks = networks;
      }

      let updated = key;
      if (Object.keys(changes).length > 0) {
        const cap = await capProblem(context, CHANGE_ACTIONS, caps.maxChangesPerDay);
        if (cap) {
          return cap;
        }
        await store.updateKey(key.id, changes);
        await record(context, account.id, 'key-updated', {
          keyId: key.id,
          before: { label: key.label, networks: key.networks },
          after: changes,
        });
        updated = (await store.listKeys(account.id)).find((entry) => entry.id === keyId) ?? key;
      }

      return { ok: true, status: 200, value: { key: keyViewFrom(updated) } };
    },

    async revokeKey(
      context: ProvisioningContext,
      ref: string,
      keyId: number,
    ): Promise<ProvisioningOutcome<{ revoked: KeyView }>> {
      const account = await ownedAccount(context, ref);
      const key = account
        ? (await store.listKeys(account.id)).find((entry) => entry.id === keyId)
        : undefined;
      if (!account || !key) {
        return problem('not-found', { detail: `No active key ${keyId} on account ${ref}.` });
      }

      await store.revokeKey(key.id);
      await record(context, account.id, 'key-revoked', { keyId: key.id, hint: key.hint });
      return { ok: true, status: 200, value: { revoked: keyViewFrom(key) } };
    },
  };
}

export type ProvisioningService = ReturnType<typeof createProvisioningService>;
