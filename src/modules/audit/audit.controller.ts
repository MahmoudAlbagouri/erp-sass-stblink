import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { PERMS } from '../../common/constants/permissions';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AuditService } from './audit.service';
import { AuditQueryDto, EntityAuditQueryDto } from './dto/audit-query.dto';
import { CompanyWide } from '../../common/decorators/data-scope.decorator';

@ApiTags(apiTag('AUDIT'))
@CompanyWide()
@Controller('audit')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Permissions(PERMS.AUDIT_VIEW)
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  /** سجل التدقيق: كل أكشن في النظام ومن نفّذه، بالفلاتر */
  @Get()
  @Permissions(PERMS.AUDIT_VIEW)
  list(@CurrentUser() user: CurrentUserData, @Query() query: AuditQueryDto) {
    return this.audit.list(user, query);
  }

  /** قيم فلاتر سجل التدقيق: المستخدمون والموديولات التي ظهرت فيه */
  @Get('filters')
  @Permissions(PERMS.AUDIT_VIEW)
  filters(@CurrentUser() user: CurrentUserData) {
    return this.audit.filters(user);
  }

  /** سجل كيان واحد (employee، leave، sales_invoice…): كل ما حدث له ومن فعله */
  @Get('entity/:type/:id')
  @Permissions(PERMS.AUDIT_VIEW)
  ofEntity(
    @CurrentUser() user: CurrentUserData,
    @Param('type') type: string,
    @Param('id') id: string,
    @Query() query: EntityAuditQueryDto,
  ) {
    return this.audit.ofEntity(user, type, id, query);
  }
}
