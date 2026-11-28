import { mintDevToken } from './mint-dev-token';

const env = {
  AUTH_DEV_TOKEN_ENABLED: 'true',
  JWT_SECRET: 'dev-only-secret-change-me-32chars-min',
  JWT_ISSUER: 'capacity-service',
  JWT_AUDIENCE: 'capacity-api',
};

describe('mintDevToken', () => {
  it('signs a token when the dev flag is on', () => {
    expect(mintDevToken(env).split('.')).toHaveLength(3);
  });

  it('refuses to sign when the dev flag is off', () => {
    expect(() =>
      mintDevToken({ ...env, AUTH_DEV_TOKEN_ENABLED: 'false' }),
    ).toThrow(/AUTH_DEV_TOKEN_ENABLED/);
  });
});
