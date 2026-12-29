/**
 * How a reputation becomes a message score: the weights, which of them add up, and the notes, which are
 * returned to callers. The reputation itself is a stub.
 */

import { createSenderIpReputation } from '../src/scoring/classifiers/sender-ip-reputation.js';
import { createUnenrichedSender } from '../src/scoring/message-checker.js';
import type { ReputationEngine } from '../src/reputation/engine.js';
import type { IpReputation } from '../src/reputation/types.js';
import type { CountryRestriction, ScoringMessage } from '../src/scoring/classifiers/types.js';
import { senderIpReputation as config } from '../src/scoring/config.js';
import type { TokenisedMessage } from '../src/scoring/tokeniser.js';

function reputationFor(overrides: Partial<IpReputation> = {}): IpReputation {
  return {
    ipAddress: '203.0.113.7',
    country: 'GB',
    country3: 'GBR',
    countryName: 'United Kingdom',
    continent: 'EU',
    continentName: 'Europe',
    city: null,
    geoSource: 'MaxMind',
    asn: null,
    asnOrg: null,
    isDataCenter: false,
    isAlwaysAllowed: false,
    isSpammer: false,
    isHeavySpammer: false,
    isLoginBruteForcer: false,
    isNetworkAbuser: false,
    isVulnProber: false,
    isHardBlocked: false,
    isBadNetwork: false,
    score: { value: 0.95, description: 'Neutral', isOk: true },
    isCountryTainted: false,
    latitude: 0,
    longitude: 0,
    trustedSource: null,
    ...overrides,
  };
}

function messageFor(overrides: Partial<ScoringMessage> = {}): ScoringMessage {
  return {
    source: { sanitised: '', words: [] } as unknown as TokenisedMessage,
    licence: { id: 1, language: 'en' },
    fields: {},
    sender: createUnenrichedSender('203.0.113.7'),
    notes: [],
    ...overrides,
  };
}

async function scan(
  reputation: IpReputation,
  overrides: Partial<ScoringMessage> = {},
): Promise<{ message: ScoringMessage; score: number }> {
  const engine: ReputationEngine = {
    getIpAddressReputation: () => Promise.resolve(reputation),
  };
  const classifier = createSenderIpReputation(engine);
  const message = messageFor(overrides);
  const result = { score: 0 };
  await classifier.scan(message, result);
  return { message, score: result.score };
}

describe('sender-ip-reputation — no usable address', () => {
  it.each([[undefined], ['not-an-ip'], ['']])('scores nothing for ip %p', async (ip) => {
    // ⚠ A caller that omits `ip` silently opts out of the heaviest classifier in
    // the system — the reputation lookup is never even attempted.
    const engine: ReputationEngine = {
      getIpAddressReputation: () => Promise.reject(new Error('must not be called')),
    };
    const classifier = createSenderIpReputation(engine);
    const message = messageFor({
      sender: createUnenrichedSender(ip as string | undefined),
    });
    const result = { score: 0 };
    await classifier.scan(message, result);

    expect(result.score).toBe(0);
    expect(message.notes).toEqual(['Message has no sender IP address']);
  });
});

describe('sender-ip-reputation — spammer weights', () => {
  it('charges the known-spammer score', async () => {
    const { score, message } = await scan(reputationFor({ isSpammer: true }));
    expect(score).toBe(config.knownSpammerScore);
    expect(message.notes).toContain('Sender is a known spammer');
  });

  it('charges the heavy-spammer score', async () => {
    const { score, message } = await scan(reputationFor({ isHeavySpammer: true }));
    expect(score).toBe(config.heavySpammerScore);
    expect(message.notes).toContain('Sender is a known heavy spammer');
  });

  it('⚠ treats the two as exclusive, not cumulative', async () => {
    // A heavy spammer has both flags set, but is charged 20 and NOT also 3.2.
    const { score, message } = await scan(reputationFor({ isSpammer: true, isHeavySpammer: true }));
    expect(score).toBe(config.heavySpammerScore);
    expect(message.notes).not.toContain('Sender is a known spammer');
  });

  it('charges nothing for a clean sender', async () => {
    const { score, message } = await scan(reputationFor());
    expect(score).toBe(0);
    expect(message.notes).toEqual([]);
  });
});

describe('sender-ip-reputation — country restriction', () => {
  const blockList: CountryRestriction = { mode: 'block-list', countryCodes: ['RU', 'GB'] };
  const allowList: CountryRestriction = { mode: 'allow-list', countryCodes: ['US'] };

  it('charges a blocked sending country', async () => {
    const { score, message } = await scan(reputationFor(), { countryRestriction: blockList });
    expect(score).toBe(config.ipIsInCountryBlockList);
    expect(message.notes).toContain('Sender IP country (GB) is blocked');
  });

  it('ignores a block list the sender is not on', async () => {
    const { score } = await scan(reputationFor({ country: 'FR' }), {
      countryRestriction: blockList,
    });
    expect(score).toBe(0);
  });

  it('charges a sender outside an allow list', async () => {
    const { score, message } = await scan(reputationFor(), { countryRestriction: allowList });
    expect(score).toBe(config.ipIsInNotInCountryAllowList);
    expect(message.notes).toContain('Sender IP country (GB) is not allowed');
  });

  it('ignores a sender inside the allow list', async () => {
    const { score } = await scan(reputationFor({ country: 'US' }), {
      countryRestriction: allowList,
    });
    expect(score).toBe(0);
  });

  it.each([
    ['an unknown mode', { mode: 'nonsense', countryCodes: ['GB'] }],
    ['a missing mode', { countryCodes: ['GB'] }],
    ['a non-array countryCodes', { mode: 'block-list', countryCodes: 'GB' }],
    ['an empty restriction', {}],
  ])('ignores %s', async (_label, restriction) => {
    // ⚠ Untrusted request input — every shape guard here is ss2's.
    const { score } = await scan(reputationFor(), {
      countryRestriction: restriction as CountryRestriction,
    });
    expect(score).toBe(0);
  });

  it('ignores the restriction when the country is unknown', async () => {
    const { score } = await scan(reputationFor({ country: null }), {
      countryRestriction: blockList,
    });
    expect(score).toBe(0);
  });
});

describe('sender-ip-reputation — low-reputation cutoff', () => {
  it('charges at the threshold, inclusively', async () => {
    const { score, message } = await scan(
      reputationFor({
        score: { value: config.lowReputationCutoff.threshold, description: 'Poor', isOk: false },
      }),
    );
    expect(score).toBe(config.lowReputationCutoff.score);
    expect(message.notes).toContain('Sender reputation 45% is less than cut-off threshold of 45%');
  });

  it('charges nothing just above the threshold', async () => {
    const { score } = await scan(
      reputationFor({ score: { value: 0.46, description: 'Poor', isOk: false } }),
    );
    expect(score).toBe(0);
  });

  it('⚠ stacks with the spammer score rather than replacing it', async () => {
    const { score } = await scan(
      reputationFor({
        isHeavySpammer: true,
        score: { value: 0, description: 'The worst', isOk: false },
      }),
    );
    expect(score).toBe(config.heavySpammerScore + config.lowReputationCutoff.score);
  });

  it('renders the percentages with Math.round, as ss2 does', async () => {
    const { message } = await scan(
      reputationFor({ score: { value: 0.004, description: 'The worst', isOk: false } }),
    );
    // 0.004 × 100 = 0.4, which rounds to 0 — the note reads 0%, not 0.4%.
    expect(message.notes).toContain('Sender reputation 0% is less than cut-off threshold of 45%');
  });
});

describe('sender-ip-reputation — sender enrichment', () => {
  it('writes the country back onto message.sender', async () => {
    // ⚠ The only classifier that mutates anything outside its own result. The
    // enriched sender is returned to the caller, and the WordPress plugin reads
    // country, countryName, continentName, isSpammer and isHeavySpammer off it.
    const { message } = await scan(reputationFor());
    expect(message.sender).toMatchObject({
      country: 'GB',
      countryName: 'United Kingdom',
      continentName: 'Europe',
    });
  });

  it('leaves the placeholders when the country is unknown', async () => {
    // ⚠ Guarded on truthiness, so '??' survives rather than becoming null.
    const { message } = await scan(reputationFor({ country: null }));
    expect(message.sender).toMatchObject({ country: '??', countryName: '??' });
  });

  it('copies the spammer flags onto message.sender', async () => {
    const { message } = await scan(reputationFor({ isSpammer: true, isHeavySpammer: true }));
    expect(message.sender.isSpammer).toBe(true);
    expect(message.sender.isHeavySpammer).toBe(true);
  });

  // ── Reported to the caller, not scored ───────────────────────────────

  it('copies the v2.27.0 metadata block onto message.sender', async () => {
    const { message } = await scan(
      reputationFor({
        isDataCenter: true,
        isAlwaysAllowed: true,
        isHardBlocked: true,
        isBadNetwork: true,
        trustedSource: 'Cloudflare',
        asn: 13335,
        asnOrg: 'CLOUDFLARENET',
      }),
    );
    expect(message.sender).toMatchObject({
      isDataCenter: true,
      isAlwaysAllowed: true,
      isHardBlocked: true,
      isBadNetwork: true,
      trustedSource: 'Cloudflare',
      asn: 13335,
      asnOrg: 'CLOUDFLARENET',
    });
  });

  it('reports the reputation score block for the caller', async () => {
    const { message } = await scan(
      reputationFor({ score: { value: 0.42, description: 'Poor', isOk: false } }),
    );
    expect(message.sender.reputation).toEqual({
      value: 0.42,
      description: 'Poor',
      isOk: false,
    });
  });

  it('leaves reputation null when there is no usable address', async () => {
    // ⚠ The distinction the null default exists for: "not assessed" is not the
    // same as a clean 1.0. No lookup runs at all here, so the caller can tell
    // that the heaviest classifier in the system never contributed.
    const engine: ReputationEngine = {
      getIpAddressReputation: () => Promise.reject(new Error('must not be called')),
    };
    const classifier = createSenderIpReputation(engine);
    const message = messageFor({ sender: createUnenrichedSender(undefined) });
    await classifier.scan(message, { score: 0 });

    expect(message.sender.reputation).toEqual({
      value: null,
      description: null,
      isOk: null,
    });
    expect(message.sender.asn).toBeNull();
    expect(message.sender.trustedSource).toBeNull();
  });

  it('overwrites the metadata defaults even when the country is unknown', async () => {
    // ⚠ Unlike the country block, the metadata assignments are unguarded — they
    // run for an address GeoIP cannot locate, so '??' can sit alongside a real
    // ASN. Worth pinning because the two blocks look symmetrical but are not.
    const { message } = await scan(
      reputationFor({ country: null, asn: 64512, asnOrg: 'Example AS', isDataCenter: true }),
    );
    expect(message.sender.country).toBe('??');
    expect(message.sender.asn).toBe(64512);
    expect(message.sender.asnOrg).toBe('Example AS');
    expect(message.sender.isDataCenter).toBe(true);
  });
});

describe('sender-ip-reputation — failure handling', () => {
  it('propagates a reputation error instead of hanging', async () => {
    // ⚠ Deliberate divergence. ss2 has no `.catch()` and never calls its own
    // `reject`, so a database error leaves the promise permanently unsettled and
    // the request hangs until the client times out. Rejecting lets the pipeline
    // fail the request instead; no score changes either way.
    const engine: ReputationEngine = {
      getIpAddressReputation: () => Promise.reject(new Error('database is down')),
    };
    const classifier = createSenderIpReputation(engine);
    await expect(classifier.scan(messageFor(), { score: 0 })).rejects.toThrow('database is down');
  });
});
