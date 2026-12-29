/**
 * `findBadNetwork`: the first IPv4 `bad_networks` range holding an address. IPv6 ranges and
 * addresses are never matched (ss2), and a malformed row is skipped and logged once.
 */

import { jest } from '@jest/globals';
import { SILENT_LOGGER } from '../src/logger.js';
import { findBadNetwork } from '../src/reputation/engine.js';

/** A logger whose error calls are recorded. */
function recordingLogger() {
  return { error: jest.fn<(message: string, details?: Record<string, unknown>) => void>() };
}

/** A bad-networks lookup over a fixed list. */
function networks(ranges: string[]) {
  return { getAll: () => ranges };
}

describe('findBadNetwork', () => {
  it('returns the first IPv4 range holding the address', () => {
    const lookup = networks(['192.0.2.0/24', '192.0.2.0/25']);
    expect(findBadNetwork('192.0.2.7', lookup, SILENT_LOGGER)).toBe('192.0.2.0/24');
    expect(findBadNetwork('198.51.100.7', lookup, SILENT_LOGGER)).toBeNull();
  });

  it('skips IPv6 ranges silently, and never matches an IPv6 address', () => {
    const logger = recordingLogger();
    const lookup = networks(['2001:db8::/32', '192.0.2.0/24']);

    expect(findBadNetwork('192.0.2.7', lookup, logger)).toBe('192.0.2.0/24');
    expect(findBadNetwork('2001:db8::1', lookup, logger)).toBeNull();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('skips a malformed row, still matches the rest, and logs the row once', () => {
    const logger = recordingLogger();
    const lookup = networks(['not-a-cidr', '192.0.2.0/24']);

    expect(findBadNetwork('192.0.2.7', lookup, logger)).toBe('192.0.2.0/24');
    expect(findBadNetwork('192.0.2.8', lookup, logger)).toBe('192.0.2.0/24');
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(String(logger.error.mock.calls[0]?.[0])).toContain('"not-a-cidr" is not a valid CIDR');
  });

  it('uses the new ranges after the lookup reloads', () => {
    let ranges = ['192.0.2.0/24'];
    const lookup = { getAll: () => ranges };
    expect(findBadNetwork('192.0.2.7', lookup, SILENT_LOGGER)).toBe('192.0.2.0/24');

    ranges = ['198.51.100.0/24'];
    expect(findBadNetwork('192.0.2.7', lookup, SILENT_LOGGER)).toBeNull();
    expect(findBadNetwork('198.51.100.7', lookup, SILENT_LOGGER)).toBe('198.51.100.0/24');
  });

  it('treats an unparseable address as in no network', () => {
    expect(findBadNetwork('not-an-ip', networks(['0.0.0.0/0']), SILENT_LOGGER)).toBeNull();
  });
});
