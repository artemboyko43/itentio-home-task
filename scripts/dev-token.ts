import { config } from 'dotenv';
import { mintDevToken } from '../src/interfaces/http/auth/mint-dev-token';

config({ quiet: true });

try {
  process.stdout.write(`${mintDevToken(process.env)}\n`);
} catch (error) {
  const message = error instanceof Error ? error.message : 'Cannot mint a token';
  console.error(message);
  process.exit(1);
}
