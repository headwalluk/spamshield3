/**
 * The development-only diagnostics block: the licence is shown with its key as a hint.
 */

import { diagnosticsFor } from '../src/http/responder.js';
import { emptyLicence } from '../src/http/licence.js';

const SERVER_INFO = { server: { host: '127.0.0.1', port: 3000 }, isDevelopment: true };

describe('diagnosticsFor', () => {
  it('shows a legacy key as its hint', () => {
    const licence = { ...emptyLicence(), id: 42, apiKey: 'AbCdEfGhIjKlMnOpQrStUvWxYz012345' };
    const diagnostics = diagnosticsFor(SERVER_INFO, licence);
    expect(diagnostics['licence']).toMatchObject({ id: 42, apiKey: 'AbCd…2345' });
    expect(JSON.stringify(diagnostics)).not.toContain(licence.apiKey);
  });

  it('shows a prefixed key as its hint', () => {
    const licence = { ...emptyLicence(), apiKey: `ss_${'W'.repeat(36)}9876` };
    expect(diagnosticsFor(SERVER_INFO, licence)['licence']).toMatchObject({
      apiKey: 'ss_WWWW…9876',
    });
  });

  it('leaves an absent key empty', () => {
    expect(diagnosticsFor(SERVER_INFO, emptyLicence())['licence']).toMatchObject({ apiKey: '' });
  });

  it('does not change the request licence', () => {
    const licence = { ...emptyLicence(), apiKey: 'AbCdEfGhIjKlMnOpQrStUvWxYz012345' };
    diagnosticsFor(SERVER_INFO, licence);
    expect(licence.apiKey).toBe('AbCdEfGhIjKlMnOpQrStUvWxYz012345');
  });
});
