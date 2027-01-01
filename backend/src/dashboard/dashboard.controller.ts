import { Controller, Get } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { PublicUser } from '../users/users.service';
import { DashboardService, DashboardView } from './dashboard.service';

/** The student's progress dashboard (SRS 4.6). Needs a JWT; always the caller's own data. */
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  get(@CurrentUser() user: PublicUser): Promise<DashboardView> {
    return this.dashboard.forUser(user.id);
  }
}
