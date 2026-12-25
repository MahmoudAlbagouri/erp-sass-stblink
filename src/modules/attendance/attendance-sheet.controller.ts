// src/modules/attendance/attendance-sheet.controller.ts
// كشف الحضور الشهري للشركة، والاستثناءات، وتصدير الكشف.
import { Controller, Get, Param, Query, Res, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { apiTag } from '../../config/swagger.config';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { PERMS } from '../../common/constants/permissions';
import { FEATURES } from '../../common/constants/features';
import {
  assertReportFormat,
  sendReportBuffer,
} from '../../common/reports/report.service';
import { AttendanceSheetService } from './attendance-sheet.service';
import {
  AttendanceExceptionsQueryDto,
  AttendanceSheetQueryDto,
} from './dto/attendance-request.dto';

@ApiTags(apiTag('ATTENDANCE'))
@Controller('attendance')
@UseGuards(JwtAuthGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.ATTENDANCE_MODULE)
export class AttendanceSheetController {
  constructor(private readonly sheets: AttendanceSheetService) {}

  /** كشف الشهر: كل موظف بدوام في فروعك يوماً بيوم، ومجاميعه (بأرقام المسير) */
  @Get('sheet')
  @Permissions(PERMS.ATTENDANCE_REPORTS_VIEW)
  sheet(
    @Query() query: AttendanceSheetQueryDto,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.sheets.sheet(user, query);
  }

  /** تصدير الكشف: excel يوماً بيوم مع المجاميع، pdf المجاميع */
  @Get('sheet/export/:type')
  @Permissions(PERMS.ATTENDANCE_REPORTS_VIEW)
  async exportSheet(
    @Param('type') type: string,
    @Query() query: AttendanceSheetQueryDto,
    @CurrentUser() user: CurrentUserData,
    @Res() res: Response,
  ) {
    assertReportFormat(type);
    const buffer = await this.sheets.exportSheet(user, query, type);
    sendReportBuffer(
      res,
      type,
      `attendance_sheet_${query.year}_${String(query.month).padStart(2, '0')}`,
      buffer,
    );
  }

  /**
   * ما يحتاج متابعة في فترة: غياب، بصمة واحدة، تأخير، انصراف مبكر، خروج أثناء
   * الدوام، حضور بلا وردية — ومعه هل للموظف طلب معلّق في يومه.
   */
  @Get('exceptions')
  @Permissions(PERMS.ATTENDANCE_SUMMARY_VIEW)
  exceptions(
    @Query() query: AttendanceExceptionsQueryDto,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.sheets.exceptions(user, query.from, query.to, query.branchId);
  }
}
