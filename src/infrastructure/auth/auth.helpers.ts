import type { FastifyRequest } from 'fastify';
import { ForbiddenError, UnauthorizedError } from '../../shared/errors/app-error.js';
import type { JwtPayload, UserRole } from '../../domain/types/index.js';

export function extractToken(request: FastifyRequest): string {
  const authHeader = request.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7);
  }

  const queryToken = (request.query as { token?: string }).token;
  if (queryToken) return queryToken;

  throw new UnauthorizedError('Missing authentication token');
}

export function normalizeRoles(payload: JwtPayload & { role?: string }): string[] {
  if (Array.isArray(payload.roles) && payload.roles.length > 0) {
    return payload.roles.map((r) => String(r).toLowerCase());
  }
  if (payload.role) {
    return [String(payload.role).toLowerCase()];
  }
  return [];
}

export function requireRoles(payload: JwtPayload, ...roles: UserRole[]): void {
  const userRoles = normalizeRoles(payload);
  const hasRole = roles.some((role) => userRoles.includes(role.toLowerCase()));
  if (!hasRole) {
    throw new ForbiddenError('Insufficient permissions for this resource');
  }
}

export function assertTripOwnership(payload: JwtPayload, passengerId: string): void {
  const userRoles = normalizeRoles(payload);
  if (userRoles.includes('admin')) return;
  if (payload.sub !== passengerId) {
    throw new ForbiddenError('You can only access your own trip data');
  }
}
