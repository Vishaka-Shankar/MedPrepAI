import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { AppEnv } from '../config/env';
import { UserRole } from '../schemas/user.schema';
import { isTeamAdminEmail } from '../users/admin-emails';
import { PublicUser } from '../users/users.service';
import { ROLES_KEY } from './roles.decorator';

export const NOT_ALLOWED = 'You do not have permission to do this';

/**
 * Registered globally after JwtAuthGuard, so request.user is already the logged-in user
 * (loaded fresh from the database). Routes without @Roles() are open to every logged-in user.
 * The admin role only counts for an email in ADMIN_EMAILS (the project team).
 */
@Injectable()
export class RolesGuard implements CanActivate {
  private readonly adminEmails: string[];

  constructor(
    private readonly reflector: Reflector,
    config: ConfigService<AppEnv, true>,
  ) {
    this.adminEmails = config.get('ADMIN_EMAILS', { infer: true });
  }

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<UserRole[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) return true;

    const user = context.switchToHttp().getRequest<{ user?: PublicUser }>().user;
    if (!user || !required.includes(user.role)) throw new ForbiddenException(NOT_ALLOWED);
    // An "admin" whose email is not on the team list (e.g. left over from testing) gets no admin rights
    if (user.role === 'admin' && !required.some((r) => r !== 'admin') && !isTeamAdminEmail(user.email, this.adminEmails)) {
      throw new ForbiddenException(NOT_ALLOWED);
    }
    return true;
  }
}
