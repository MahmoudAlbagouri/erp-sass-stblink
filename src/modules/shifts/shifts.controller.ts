// src/modules/shifts/shifts.controller.ts
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import {
  AnyPermission,
  Permissions,
} from '../../common/decorators/permissions.decorator';
import { LOOKUP_ACCESS } from '../../common/constants/lookup-access';
import { ShiftsService } from './shifts.service';
import { CreateShiftDto } from './dto/create-shift.dto';
import { UpdateShiftDto } from './dto/update-shift.dto';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
// ✅ استيراد الثوابت
import { PERMS } from '../../common/constants/permissions';

@ApiTags(apiTag('SHIFTS'))
@Controller('shifts')
@UseGuards(JwtAuthGuard)
export class ShiftsController {
  constructor(private readonly shiftsService: ShiftsService) {}

  /** إضافة وقت دوام */
  @Post()
  @Permissions(PERMS.SHIFT_CREATE)
  @UseGuards(PermissionsGuard)
  create(@Body() dto: CreateShiftDto, @CurrentTenantId() tenantId: string) {
    return this.shiftsService.create(dto, tenantId);
  }

  /** قائمة أوقات الدوام */
  @Get()
  @AnyPermission(...LOOKUP_ACCESS.SHIFTS)
  @UseGuards(PermissionsGuard)
  findAll(@CurrentTenantId() tenantId: string) {
    return this.shiftsService.findAll(tenantId);
  }

  /** تعديل وقت دوام */
  @Patch(':id')
  @Permissions(PERMS.SHIFT_UPDATE)
  @UseGuards(PermissionsGuard)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateShiftDto,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.shiftsService.update(id, dto, user.tenantId, user.id);
  }
}
