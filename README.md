# VELO — Tracking & Telemetry Service (`Velo-tracking-telemetry-service`)

Microsserviço de rastreamento geoespacial em tempo real (WebSockets + Redis GEO/PubSub) e telemetria de viagens do ecossistema **VELO**.

## Stack & Segurança
- **Linguagem / Framework:** TypeScript + Fastify 5 + `@fastify/websocket` + `zod` + `ioredis` + `pg`
- **Persistência Dedicada:** PostgreSQL 15 exclusivo (`velo_tracking` — `trip_breadcrumbs`, `telemetry_events`, `trip_contexts`, migrado automaticamente no boot) + Redis 7 exclusivo (`velo-redis-telemetry`)
- **Autenticação & RBAC:** Verificação RS256 com chave pública obtida do IAM (`/api/v1/auth/public-key` na `internal-net`) usando `@fastify/jwt` em modo `secret: { public }`, validando `iss`, `aud` e `exp`; RBAC case-insensitive (`driver`, `passenger`, `admin`) e checagem de IDOR; erros JWT retornam `401` e erros Zod retornam `400`
- **Observabilidade:** Logs estruturados em **JSON** via Pino (nativo do Fastify) e endpoint `/health` validando PostgreSQL e Redis
- **Container:** Multi-stage build (`node:20-alpine`), execução non-root (`USER node`)

## Arquitetura em Camadas
- **Aplicação (`src/application`):** Rotas REST (`tracking.routes.ts`, `health.routes.ts`), streams WebSocket (`tracking.streams.ts`) e schemas Zod (`tracking.schemas.ts`).
- **Domínio (`src/domain`):** `PositionService` (validação RN-001 contra timestamps antigos e saltos impossíveis de GPS via Haversine), `DriverLocationService`, `TelemetryService`, `TripContextService` e `geo.ts`.
- **Infraestrutura (`src/infrastructure`):** `PositionCacheRepository` (Redis `GEOADD`, `GEORADIUS`, Pub/Sub), repositórios PostgreSQL (`BreadcrumbRepository`, `TelemetryRepository`, `TripContextRepository`), `migrate.ts` e `auth.helpers.ts`.

## Principais Endpoints (via API Gateway `/api/v1`)

| Método | Rota no Gateway | Papel (RBAC) | Descrição |
|---|---|---|---|
| `WS` | `/api/v1/tracking/stream/driver?token=...` | `driver` | Streaming bidirecional de GPS do motorista |
| `WS` | `/api/v1/tracking/stream/passenger?token=...&trip_id=...` | `passenger` (dono) | Streaming de posição do veículo em tempo real |
| `POST` | `/api/v1/tracking/update-position` | `driver` | Fallback REST para envio de posição GPS |
| `GET` | `/api/v1/tracking/drivers/nearby?lat=&lng=&radius=` | `passenger`, `admin` | Busca geoespacial de motoristas online via Redis GEO |
| `GET` | `/api/v1/tracking/trip/:trip_id/current` | Dono ou `admin` | Última posição registrada da viagem |
| `POST` | `/api/v1/tracking/events` | `driver` (dono) | Registra eventos `HARD_BRAKE` / `RAPID_ACCEL` |
| `GET` | `/api/v1/tracking/history/:trip_id` | Dono ou `admin` | Histórico de breadcrumbs da viagem |

## Testes & Typecheck

```bash
npm run lint
npm test
```
Suite Vitest valida utilitários geoespaciais (Haversine/limites), schemas Zod e regras de negócio do `PositionService`.
