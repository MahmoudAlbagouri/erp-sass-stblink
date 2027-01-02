// src/modules/countries/countries.controller.ts
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { SystemAdmin } from '../../common/decorators/system-admin.decorator';
import { SystemAdminGuard } from '../../common/guards/system-admin.guard';
import { apiTag } from '../../config/swagger.config';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CountriesService } from './countries.service';
import { ApplyVatDto, UpdateCountryDto } from './dto/countries.dto';

@ApiTags(apiTag('COUNTRIES'))
@Controller('countries')
@UseGuards(JwtAuthGuard, SystemAdminGuard)
@SystemAdmin()
export class CountriesController {
  constructor(private readonly countries: CountriesService) {}

  /** كل الدول بإعداداتها السارية والأصلية وما يدعمه النظام فيها (لمالك النظام) */
  @Get()
  findAll() {
    return this.countries.findAll();
  }

  /** تعديل إعدادات دولة: فتح التسجيل، الرقم الضريبي، النسب، المسميات، العطلة */
  @Patch(':code')
  update(
    @Param('code') code: string,
    @Body() dto: UpdateCountryDto,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.countries.update(code, dto, user.id);
  }

  /** الشركات التي ما زالت تعمل بنسبة ضريبة سابقة، قبل تحديثها */
  @Get(':code/vat-preview')
  previewVat(@Param('code') code: string) {
    return this.countries.previewVat(code);
  }

  /** تحديث شركات الدولة من نسبة سابقة إلى السارية اليوم (المستندات الصادرة لا تُمس) */
  @Post(':code/apply-vat')
  @HttpCode(200)
  applyVat(@Param('code') code: string, @Body() dto: ApplyVatDto) {
    return this.countries.applyVat(code, dto.fromRate);
  }
}
