// src/modules/countries/countries.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CountriesController } from './countries.controller';
import { OpenCountriesController } from './open-countries.controller';
import { CountriesService } from './countries.service';
import { CountrySetting } from './entities/country-setting.entity';

@Module({
  imports: [TypeOrmModule.forFeature([CountrySetting])],
  // المفتوح أولاً: countries/open قبل countries/:code
  controllers: [OpenCountriesController, CountriesController],
  providers: [CountriesService],
})
export class CountriesModule {}
