import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { FEATURES } from '../../common/constants/features';
import { PERMS } from '../../common/constants/permissions';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { ReportService } from '../../common/reports/report.service';
import { apiTag } from '../../config/swagger.config';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { StatementQueryDto } from './dto/statement-query.dto';
import { EmployeeStatementService } from './employee-statement.service';

@ApiTags(apiTag('PAYROLL'))
@Controller('employee-statements')
@UseGuards(JwtAuthGuard, SubscriptionGuard)
export class EmployeeStatementController {
  constructor(
    private readonly statements: EmployeeStatementService,
    private readonly reports: ReportService,
  ) {}

  /** كشف حسابي: سلفي وقروضي وخصوماتي ومكافآتي بتواريخها، وما بقي عليّ */
  @Get('me')
  @RequiresFeature(FEATURES.PAYROLL_MODULE)
  mine(
    @CurrentUser() user: CurrentUserData,
    @Query() query: StatementQueryDto,
  ) {
    return this.statements.forSelf(user.tenantId, user.employeeId, query);
  }

  /** كشف حسابي ملف PDF */
  @Get('me/pdf')
  @RequiresFeature(FEATURES.PAYROLL_MODULE)
  async minePdf(
    @CurrentUser() user: CurrentUserData,
    @Query() query: StatementQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const statement = await this.statements.forSelf(
      user.tenantId,
      user.employeeId,
      query,
    );
    await this.reports.sendReport(
      res,
      'pdf',
      this.statements.report(statement),
    );
  }

  /** كشف حساب موظف في فترة: كل حركة بتاريخها، وما بقي عليه بعدها */
  @Get(':employeeId')
  @Permissions(PERMS.EMPLOYEE_STATEMENT_VIEW)
  @RequiresFeature(FEATURES.PAYROLL_MODULE)
  @UseGuards(PermissionsGuard)
  one(
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @CurrentTenantId() tenantId: string,
    @Query() query: StatementQueryDto,
  ) {
    return this.statements.forEmployee(tenantId, employeeId, query);
  }

  /** تصدير كشف حساب موظف (excel أو pdf) */
  @Get(':employeeId/export/:type')
  @Permissions(PERMS.EMPLOYEE_STATEMENT_VIEW)
  @RequiresFeature(FEATURES.PAYROLL_MODULE)
  @UseGuards(PermissionsGuard)
  async export(
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Param('type') type: string,
    @CurrentTenantId() tenantId: string,
    @Query() query: StatementQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const statement = await this.statements.forEmployee(
      tenantId,
      employeeId,
      query,
    );
    await this.reports.sendReport(res, type, this.statements.report(statement));
  }
}
