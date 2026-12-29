// src/modules/hr-letters/hr-letters.controller.ts
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import {
  AnyPermission,
  Permissions,
} from '../../common/decorators/permissions.decorator';
import { LOOKUP_ACCESS } from '../../common/constants/lookup-access';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { PERMS } from '../../common/constants/permissions';
import { FEATURES } from '../../common/constants/features';
import {
  CancelLetterDto,
  IssueLetterDto,
  LetterQueryDto,
} from './dto/hr-letter.dto';
import { HrLettersService } from './hr-letters.service';

@ApiTags(apiTag('HR_LETTERS'))
@Controller('hr-letters')
@UseGuards(JwtAuthGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.EMPLOYEES_MODULE)
export class HrLettersController {
  constructor(private readonly letters: HrLettersService) {}

  /** خطاباتي الصادرة (للموظف نفسه، بلا صلاحية خاصة) */
  @Get('me')
  mine(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.letters.mine(tenantId, user.employeeId);
  }

  /** خطاب من خطاباتي بمحتواه للطباعة */
  @Get('me/:id')
  mineOne(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.letters.mineOne(tenantId, id, user.employeeId);
  }

  /** يقرّ الموظف باستلام إنذاره (مرة واحدة) */
  @Post('me/:id/acknowledge')
  acknowledge(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.letters.acknowledge(tenantId, id, user.employeeId);
  }

  /** الخطابات الصادرة (مقيّدة بفروع المستخدم): بالموظف والنوع */
  @Get()
  @AnyPermission(...LOOKUP_ACCESS.HR_LETTERS)
  list(@CurrentTenantId() tenantId: string, @Query() query: LetterQueryDto) {
    return this.letters.list(tenantId, query);
  }

  /** معاينة الخطاب كما سيصدر (بلا رقم ولا حفظ) */
  @Post('preview')
  @Permissions(PERMS.HR_LETTER_ISSUE)
  preview(@CurrentTenantId() tenantId: string, @Body() dto: IssueLetterDto) {
    return this.letters.preview(tenantId, dto);
  }

  /**
   * إصدار خطاب: تعريف بالراتب، خطاب تعريف، شهادة خبرة، أو إنذار. الرقم عند
   * الإصدار، وبيانات الموظف وراتبه يومها تُحفظ فيُطبع كما صدر دائماً.
   */
  @Post()
  @Permissions(PERMS.HR_LETTER_ISSUE)
  issue(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Body() dto: IssueLetterDto,
  ) {
    return this.letters.issue(tenantId, dto, user.id);
  }

  /** خطاب بمحتواه للطباعة (من حقائقه يوم صدوره) */
  @Get(':id')
  @AnyPermission(...LOOKUP_ACCESS.HR_LETTERS)
  findOne(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.letters.findOne(tenantId, id);
  }

  /** إلغاء خطاب صدر خطأً بسببه (يبقى في السجل بختم «ملغى») */
  @Post(':id/cancel')
  @Permissions(PERMS.HR_LETTER_ISSUE)
  cancel(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelLetterDto,
  ) {
    return this.letters.cancel(tenantId, id, dto, user.id);
  }
}
