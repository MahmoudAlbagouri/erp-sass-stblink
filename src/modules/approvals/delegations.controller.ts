import {
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsDateString } from 'class-validator';
import { apiTag } from '../../config/swagger.config';
import { PERMS } from '../../common/constants/permissions';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { tenantCalendarOf } from '../../common/utils/timezone.util';
import { managerChain, substitutedBy } from './org.util';
import { canPickSubstitute, DelegationsService } from './delegations.service';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

export class SubstituteOptionsQueryDto {
  /** بداية الإجازة (YYYY-MM-DD) */
  @IsDateString()
  from!: string;

  /** نهايتها */
  @IsDateString()
  to!: string;
}

@ApiTags(apiTag('DELEGATIONS'))
@Controller('delegations')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class DelegationsController {
  constructor(
    private readonly delegations: DelegationsService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /** تفويضاتي: ما فُوّض لي وما فُوّض من صلاحياتي */
  @Get('mine')
  mine(@CurrentUser() user: CurrentUserData) {
    return this.delegations.list(user, true);
  }

  /** من يصلح بديلاً عن موظف في فترة، والصلاحيات التي يحق منحها له */
  @Get('substitutes/:employeeId')
  async substitutes(
    @CurrentUser() user: CurrentUserData,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Query() query: SubstituteOptionsQueryDto,
  ) {
    // صاحب صلاحية الاعتماد أو التسجيل، أو مدير الموظف في الهيكل، أو من ينوب عنه
    if (!canPickSubstitute(user) && !(await this.leads(user, employeeId))) {
      throw new ForbiddenException('اختيار البديل لمن يعتمد الإجازة');
    }
    return this.delegations.options(
      user,
      employeeId,
      query.from.slice(0, 10),
      query.to.slice(0, 10),
    );
  }

  /** فوقه في الهيكل، أو بديل اليوم عمّن فوقه (له القرار في طلبات فريقه) */
  private async leads(
    user: CurrentUserData,
    employeeId: string,
  ): Promise<boolean> {
    if (!user.employeeId) return false;
    const { manager } = this.dataSource;
    const { today } = await tenantCalendarOf(manager, user.tenantId);
    const [chain, absent] = await Promise.all([
      managerChain(manager, user.tenantId, employeeId),
      substitutedBy(manager, user.tenantId, user.employeeId, today),
    ]);
    const leaders = new Set([
      user.employeeId,
      ...absent.map((a) => a.employeeId),
    ]);
    return chain.some((m) => leaders.has(m.employeeId));
  }

  /** كل تفويضات الشركة: الجارية والقادمة والمنتهية */
  @Get()
  @Permissions(PERMS.LEAVE_APPROVE)
  list(@CurrentUser() user: CurrentUserData) {
    return this.delegations.list(user, false);
  }

  /** إلغاء تفويض قبل نهايته (يسري مع أول تجديد لجلسة البديل) */
  @Delete(':id')
  @HttpCode(204)
  @Permissions(PERMS.LEAVE_APPROVE)
  revoke(
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.delegations.revoke(user, id);
  }
}
