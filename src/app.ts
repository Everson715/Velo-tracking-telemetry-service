import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import websocket from '@fastify/websocket';
import { ZodError } from 'zod';
import type { Env } from './config/env.js';
import { AppError } from './shared/errors/app-error.js';
import { getPool } from './infrastructure/database/pool.js';
import { getRedis } from './infrastructure/redis/redis.client.js';
import {
  BreadcrumbRepository,
  TelemetryRepository,
  TripContextRepository,
} from './infrastructure/database/repositories/tracking.repository.js';
import { PositionCacheRepository } from './infrastructure/redis/position-cache.repository.js';
import {
  DriverLocationService,
  PositionService,
  TelemetryService,
  TripContextService,
} from './domain/services/tracking.services.js';
import { createHealthRoutes } from './application/routes/health.routes.js';
import { createTrackingRoutes } from './application/routes/tracking.routes.js';
import { registerDriverStream, registerPassengerStream } from './application/websockets/tracking.streams.js';

async function fetchPublicKeyWithRetry(url: string, log: any): Promise<string> {
  const maxRetries = 30;
  for (let i = 0; i < maxRetries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json() as { public_key: string };
        if (data.public_key) {
          log.info('Successfully fetched public key from identity service');
          return data.public_key;
        }
      }
    } catch (err) {
      // ignore and retry
    }
    log.info(`Waiting for identity service to be ready... (${i + 1}/${maxRetries})`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error('Failed to fetch public key after max retries');
}

export async function buildApp(env: Env) {
  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
    },
  });

  await app.register(cors, { origin: true });

  const publicKey = await fetchPublicKeyWithRetry(env.PUBLIC_KEY_URL, app.log);

  await app.register(jwt, {
    secret: {
      public: publicKey,
    },
    verify: {
      allowedIss: env.JWT_ISSUER,
      allowedAud: env.JWT_AUDIENCE,
      algorithms: ['RS256'],
    },
  });
  await app.register(websocket);

  const pool = getPool(env);
  const redis = getRedis(env);
  const cache = new PositionCacheRepository(redis);
  const breadcrumbs = new BreadcrumbRepository(pool);
  const telemetryRepo = new TelemetryRepository(pool);
  const tripContexts = new TripContextRepository(pool);

  const tripContextService = new TripContextService(tripContexts);
  const positionService = new PositionService(env, cache, breadcrumbs, tripContexts);
  const driverLocationService = new DriverLocationService(cache);
  const telemetryService = new TelemetryService(telemetryRepo, tripContextService);

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({
        error: error.message,
        code: error.code,
      });
    }

    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: 'Validation failed',
        code: 'VALIDATION_ERROR',
        details: error.issues,
      });
    }

    const errCode = (error as { code?: string }).code ?? '';
    const errStatus = (error as { statusCode?: number }).statusCode;
    if (
      errCode.startsWith('FST_JWT_') ||
      errCode.startsWith('FAST_JWT_') ||
      errStatus === 401
    ) {
      return reply.status(401).send({
        error: 'Invalid or expired authentication token',
        code: 'UNAUTHORIZED',
      });
    }

    if ((error as { validation?: unknown }).validation) {
      return reply.status(400).send({
        error: 'Validation failed',
        details: (error as { validation: unknown }).validation,
      });
    }

    app.log.error(error);
    return reply.status(500).send({ error: 'Internal server error' });
  });

  await app.register(createHealthRoutes(env));
  await app.register(
    createTrackingRoutes({
      env,
      positionService,
      driverLocationService,
      telemetryService,
      tripContextService,
    }),
  );

  registerDriverStream(app, env, positionService);
  registerPassengerStream(app, env, { positionService, tripContextService });

  return app;
}
