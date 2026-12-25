// src/modules/hr-letters/hr-letters.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { HrSettingsModule } from '../hr-settings/hr-settings.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { HrLetter } from './entities/hr-letter.entity';
import { HrLettersController } from './hr-letters.controller';
import { HrLettersService } from './hr-letters.service';

/** خطابات الموارد البشرية: تعريف، شهادة خبرة، إنذار — بأرقام ومحتوى محفوظ */
@Module({
  imports: [
    TypeOrmModule.forFeature([HrLetter]),
    HrSettingsModule,
    SubscriptionsModule,
  ],
  controllers: [HrLettersController],
  providers: [HrLettersService],
})
export class HrLettersModule {}
