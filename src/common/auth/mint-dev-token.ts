import { JwtService } from '@nestjs/jwt';

export function mintDevToken(source: NodeJS.ProcessEnv): string {
  if (source.AUTH_DEV_TOKEN_ENABLED !== 'true') {
    throw new Error(
      'Refusing to mint a token because AUTH_DEV_TOKEN_ENABLED is not true',
    );
  }
  const secret = source.JWT_SECRET;
  const issuer = source.JWT_ISSUER;
  const audience = source.JWT_AUDIENCE;
  if (!secret || secret.length < 32 || !issuer || !audience) {
    throw new Error('JWT settings are missing');
  }
  return new JwtService({
    secret,
    signOptions: {
      algorithm: 'HS256',
      expiresIn: '12h',
      issuer,
      audience,
    },
  }).sign({ sub: 'dev-user' });
}
