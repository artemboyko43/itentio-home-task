import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { config as loadDotenv } from 'dotenv';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { loadEnv } from './config/env';

async function bootstrap(): Promise<void> {
  loadDotenv();

  let env;
  try {
    env = loadEnv();
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Invalid environment';
    console.error(message);
    process.exit(1);
  }

  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  configureApp(app, env);
  app.enableShutdownHooks();
  await app.listen(env.PORT);
}

void bootstrap();
