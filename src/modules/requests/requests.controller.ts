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
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { EmploymentRulesService } from '../hr-settings/employment-rules.service';
import { DecideCenterDto, RequestsQueryDto } from './dto/requests.dto';
import { RequestsService } from './requests.service';

/**
 * بلا صلاحية على المسار: من يرى ويقرر يُحسم لكل طلب — صاحبه، مديره في الهيكل،
 * من ينوب عنه، أو من يملك صلاحية نوعه (RequestsService).
 */
@ApiTags(apiTag('REQUESTS'))
@Controller('requests')
@UseGuards(JwtAuthGuard)
export class RequestsController {
  constructor(
    private readonly requests: RequestsService,
    private readonly rules: EmploymentRulesService,
  ) {}

  /** الطلبات التي تنتظر قراري: فريقي في الهيكل، وما تعتمده صلاحياتي */
  @Get('inbox')
  inbox(
    @CurrentUser() user: CurrentUserData,
    @Query() query: RequestsQueryDto,
  ) {
    return this.requests.inbox(user, query);
  }

  /** طلباتي كلها وحالتها ومن عليه القرار */
  @Get('mine')
  mine(@CurrentUser() user: CurrentUserData, @Query() query: RequestsQueryDto) {
    return this.requests.mine(user, query);
  }

  /** عدد ما ينتظر قراري، وطلباتي المعلّقة، ومن تحتي في الهيكل (ومن أنوب عنهم) */
  @Get('counts')
  counts(@CurrentUser() user: CurrentUserData) {
    return this.requests.counts(user);
  }

  /** هل يحق لي تقديم طلب الآن، ومتى (مهلة ما بعد الالتحاق) */
  @Get('eligibility')
  eligibility(
    @CurrentUser() user: CurrentUserData,
    @CurrentTenantId() tenantId: string,
  ) {
    if (!user.employeeId) {
      return { eligible: true, hireDate: null, days: 0, availableFrom: null };
    }
    return this.rules.eligibility(tenantId, user.employeeId);
  }

  /** كل الطلبات التي أملك عرضها، بالفلاتر */
  @Get()
  all(@CurrentUser() user: CurrentUserData, @Query() query: RequestsQueryDto) {
    return this.requests.all(user, query);
  }

  /** استعراض طلب: بياناته ومرفقاته وبديله، ومن وافق عليه حسب الهيكل */
  @Get(':type/:id')
  detail(
    @CurrentUser() user: CurrentUserData,
    @Param('type') type: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.requests.detail(user, type, id);
  }

  /** البتّ في طلب (اعتماد أو رفض): للمدير في الهيكل أو صاحب الصلاحية */
  @Post(':type/:id/decision')
  decide(
    @CurrentUser() user: CurrentUserData,
    @Param('type') type: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DecideCenterDto,
  ) {
    return this.requests.decide(user, type, id, dto);
  }
}
