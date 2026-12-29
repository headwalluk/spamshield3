/** The operator's own hosts: an unusable list never replaces a good one, and an empty one is reported. */

import { jest } from '@jest/globals';
import { createHeadwallProvider } from '../src/reputation/headwall-provider.js';
import {
  createTrustedProviderRegistry,
  EMPTY_RETRY_INTERVAL_MS,
} from '../src/reputation/trusted-providers.js';

const HOST = '203.0.113.5';
const originalFetch = globalThis.fetch;

/** Answer each fetch with the next item; an Error is thrown. */
function answerFetchesWith(...answers: unknown[]): void {
  globalThis.fetch = (() => {
    const answer = answers.shift();
    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve(new Response(JSON.stringify(answer)));
  }) as typeof fetch;
}

const hostList = (...addresses: string[]) => [
  { is_public_facing: true, public_addresses: addresses },
];
const createProvider = () =>
  createHeadwallProvider({ apiUrl: 'https://hosts.example', apiKey: 'unused' });

afterEach(() => {
  globalThis.fetch = originalFetch;
  jest.useRealTimers();
});

describe('createHeadwallProvider', () => {
  it.each([
    ['is empty', []],
    ['holds no valid address', hostList('not-an-address')],
    ['holds no public host', [{ is_public_facing: false, public_addresses: ['198.51.100.1'] }]],
  ])('keeps the last good addresses when the new list %s', async (unusedName, badList) => {
    answerFetchesWith(hostList(HOST), badList);
    const provider = createProvider();
    await provider.reload();
    await provider.reload();
    expect(provider.ipv4.addresses).toEqual([HOST]);
  });

  it('replaces the addresses with a good list', async () => {
    answerFetchesWith(hostList(HOST), hostList('198.51.100.1'));
    const provider = createProvider();
    await provider.reload();
    await provider.reload();
    expect(provider.ipv4.addresses).toEqual(['198.51.100.1']);
  });
});

describe('an extra provider in the registry', () => {
  it('is reported while empty, retried, and trusted once it loads', async () => {
    jest.useFakeTimers();
    answerFetchesWith(new Error('unreachable'), hostList(HOST));
    const errors: string[] = [];
    const registry = createTrustedProviderRegistry({
      extraProviders: [createProvider()],
      logger: {
        info: () => undefined,
        warn: () => undefined,
        error: (message) => errors.push(message),
      },
    });
    await registry.load({ refresh: false });
    expect(registry.emptyExtraProviders()).toEqual(['Headwall Hosting']);
    // Asked before the retry, so that the package has a "not trusted" answer to forget.
    expect(registry.getTrustedProvider(HOST)).toBeNull();

    registry.start();
    await jest.advanceTimersByTimeAsync(EMPTY_RETRY_INTERVAL_MS);
    expect(errors).toEqual(['Headwall Hosting: retry failed: unreachable']);

    await jest.advanceTimersByTimeAsync(EMPTY_RETRY_INTERVAL_MS);
    registry.stop();
    expect(registry.emptyExtraProviders()).toEqual([]);
    expect(registry.getTrustedProvider(HOST)).toBe('Headwall Hosting');
  });
});
