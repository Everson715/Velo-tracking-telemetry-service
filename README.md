# VELO — Tracking & Telemetry Service (`Velo-tracking-telemetry-service`)

Microsserviço de rastreamento geoespacial em tempo real (**WebSockets + Redis GEO/PubSub**) e persistência de breadcrumbs e eventos de telemetria do ecossistema **VELO**.

---

## Stack & Segurança
- **Linguagem / Framework:** TypeScript + Fastify 5 + `@fastify/websocket` + `@fastify/jwt` + `zod` + `ioredis` + `pg`
- **Persistência Dedicada:** PostgreSQL 15 exclusivo (`velo_tracking` — tabelas `trip_breadcrumbs`, `telemetry_events`, `trip_contexts`, migradas automaticamente no boot via `migrate.js`) + Redis 7 exclusivo (`velo-redis-telemetry`)
- **Autenticação & RBAC:** Verificação **RS256** com chave pública RSA obtida do IAM (`/api/v1/auth/public-key` na `internal-net`) em modo `secret: { public }`, validando `iss` (`velo-identity`), `aud` (`velo-ecosystem`) e `exp`; RBAC case-insensitive (`driver`, `passenger`, `admin`) e IDOR (`403 Forbidden`); erros JWT retornam `401` e Zod `400`
- **Observabilidade:** Logs estruturados em **JSON** (Pino nativo) e endpoint `/health` validando PostgreSQL e Redis
- **Container:** Multi-stage build (`node:20-alpine`), execução non-root (`USER node`)

---

## Diagrama UML de Classes (Camadas & Streaming)

```mermaid
classDiagram
    class TrackingRoutes {
        +POST /tracking/update-position
        +GET /tracking/drivers/nearby
        +GET /tracking/trip/:trip_id/current
        +POST /tracking/events
        +GET /tracking/history/:trip_id
    }

    class TrackingStreams {
        +WS /tracking/stream/driver
        +WS /tracking/stream/passenger
    }

    class PositionService {
        -PositionCacheRepository cache
        -BreadcrumbRepository breadcrumbs
        -TripContextRepository tripContexts
        +processDriverPosition(driverId, PositionUpdate) ProcessPositionResult
        +processBackupPosition(driverId, lat, lng) ProcessPositionResult
        +getTripCurrentPosition(tripId) TripPosition
        +getTripHistory(tripId) Breadcrumb[]
        +setDriverOffline(driverId) void
    }

    class DriverLocationService {
        -PositionCacheRepository cache
        +findNearby(lat, lng, radius) DriverLocation[]
    }

    class TelemetryService {
        -TelemetryRepository telemetryRepo
        -TripContextService tripContextService
        +registerEvent(TelemetryEventInput) object
    }

    class TripContextService {
        -TripContextRepository tripContexts
        +registerTrip(TripContext) void
        +getTrip(tripId) TripContext
        +assertPassengerCanStream(TripContext) void
    }

    class PositionCacheRepository {
        <<Redis GEO & PubSub>>
        +setDriverPosition(driverId, pos, online) void
        +findNearbyDrivers(lng, lat, radius) array
        +publishTripUpdate(tripId, pos) void
    }

    class BreadcrumbRepository {
        <<PostgreSQL>>
        +insert(tripId, lat, lng, recordedAt) void
        +findByTripId(tripId) Breadcrumb[]
    }

    TrackingRoutes --> PositionService
    TrackingRoutes --> DriverLocationService
    TrackingRoutes --> TelemetryService
    TrackingRoutes --> TripContextService
    TrackingStreams --> PositionService
    TrackingStreams --> TripContextService
    PositionService --> PositionCacheRepository
    PositionService --> BreadcrumbRepository
    DriverLocationService --> PositionCacheRepository
```

---

## Estrutura de Diretórios

```text
Velo-tracking-telemetry-service/
├── Dockerfile                          # Multi-stage non-root (migrate.js && server.js)
├── .dockerignore / .env.example / vitest.config.ts
├── src/
│   ├── server.ts                       # Bootstrap e graceful shutdown (SIGINT/SIGTERM)
│   ├── app.ts                          # Fastify, CORS, @fastify/jwt RS256, WebSocket, ErrorHandler
│   ├── config/env.ts                   # Validação de variáveis de ambiente via Zod
│   ├── application/
│   │   ├── routes/{health,tracking}.routes.ts
│   │   ├── schemas/tracking.schemas.ts # Validação de coordenadas, raio e eventos
│   │   └── websockets/tracking.streams.ts
│   ├── domain/
│   │   ├── services/tracking.services.ts # RN-001 (timestamp), salto GPS Haversine, RN-002/003
│   │   ├── types/index.ts
│   │   └── utils/geo.ts
│   └── infrastructure/
│       ├── auth/auth.helpers.ts        # extractToken, normalizeRoles, requireRoles, assertTripOwnership
│       ├── database/{migrate,pool,repositories/tracking.repository}.ts
│       └── redis/{redis.client,position-cache.repository}.ts
└── tests/{geo,position.service}.test.ts
```

---

## Variáveis de Ambiente

| Variável | Padrão | Descrição |
|---|---|---|
| `PORT` | `3003` | Porta interna Fastify (HTTP + WS) |
| `DATABASE_URL` | `postgresql://velo_tracking_user:...@velo-postgres-tracking:5432/velo_tracking` | PostgreSQL dedicado |
| `REDIS_URL` | `redis://velo-redis-telemetry:6379` | Redis dedicado para GEO/PubSub |
| `PUBLIC_KEY_URL` | `http://identity-driver:8000/api/v1/auth/public-key` | Chave pública RSA do IAM |
| `JWT_ISSUER` / `JWT_AUDIENCE` | `velo-identity` / `velo-ecosystem` | Validação estrita de claims |
| `MAX_GPS_JUMP_METERS` | `500` | Limite anti-spoofing de salto GPS |

---

## Endpoints e Exemplos `curl` (via API Gateway)

| Método | Rota no Gateway | Papel (RBAC) | Descrição |
|---|---|---|---|
| `WS` | `/api/v1/tracking/stream/driver?token=...` | `driver` | Streaming GPS do motorista |
| `WS` | `/api/v1/tracking/stream/passenger?token=...&trip_id=...` | `passenger` (dono) | Streaming de posição do veículo |
| `POST` | `/api/v1/tracking/update-position` | `driver` | Fallback REST de atualização de posição |
| `GET` | `/api/v1/tracking/drivers/nearby?lat=&lng=&radius=` | `passenger`, `admin` | Consulta geoespacial de motoristas online |
| `GET` | `/api/v1/tracking/trip/:trip_id/current` | Dono ou `admin` | Posição atual da corrida |
| `POST` | `/api/v1/tracking/events` | `driver` (dono) | Eventos `HARD_BRAKE` / `RAPID_ACCEL` |
| `GET` | `/api/v1/tracking/history/:trip_id` | Dono ou `admin` | Histórico de breadcrumbs |

```bash
# Atualizar posição do motorista (DRIVER)
curl -s -X POST http://localhost/api/v1/tracking/update-position \
  -H "Authorization: Bearer $DRIVER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"lat":-23.5505,"lng":-46.6333}'

# Buscar motoristas próximos (PASSENGER)
curl -s "http://localhost/api/v1/tracking/drivers/nearby?lat=-23.5505&lng=-46.6333&radius=5000" \
  -H "Authorization: Bearer $PASSENGER_TOKEN"
```

---

## Execução e Testes

```bash
npm ci
npm run lint      # tsc --noEmit
npm test          # 2 suites / 8 testes Vitest
```
