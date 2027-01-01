import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';

describe('RolesGuard', () => {
  function contextFor(user: { role: string; email?: string } | undefined) {
    return {
      getHandler: () => () => undefined,
      getClass: () => class {},
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    } as unknown as ExecutionContext;
  }
  const team = { get: () => ['sonia@example.com', 'vishaka@example.com'] } as unknown as ConfigService;
  const guardRequiring = (roles: string[] | undefined) =>
    new RolesGuard({ getAllAndOverride: jest.fn().mockReturnValue(roles) } as unknown as Reflector, team as never);

  it('lets any logged-in user through routes without @Roles()', () => {
    expect(guardRequiring(undefined).canActivate(contextFor({ role: 'student', email: 'x@example.com' }))).toBe(true);
  });

  it('allows an admin whose email is on the team list (ADMIN_EMAILS)', () => {
    expect(guardRequiring(['admin']).canActivate(contextFor({ role: 'admin', email: 'Sonia@Example.com' }))).toBe(true);
  });

  it('refuses an "admin" whose email is not on the team list', () => {
    expect(() => guardRequiring(['admin']).canActivate(contextFor({ role: 'admin', email: 'old-admin@example.com' }))).toThrow(
      ForbiddenException,
    );
  });

  it('refuses other roles, or no user at all, with 403', () => {
    expect(() => guardRequiring(['admin']).canActivate(contextFor({ role: 'student', email: 'sonia@example.com' }))).toThrow(
      ForbiddenException,
    );
    expect(() => guardRequiring(['admin']).canActivate(contextFor(undefined))).toThrow(ForbiddenException);
  });
});
