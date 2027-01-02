// src/modules/countries/open-countries.controller.ts
import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { CountriesService } from './countries.service';

/** بلا توكن: صفحة إنشاء الحساب تسأل قبل الدخول */
@ApiTags(apiTag('COUNTRIES'))
@Controller('countries/open')
export class OpenCountriesController {
  constructor(private readonly countries: CountriesService) {}

  /** الدول المفتوحة لتسجيل شركة جديدة (لصفحة إنشاء الحساب، بلا توكن) */
  @Get()
  open() {
    return this.countries.open();
  }
}
