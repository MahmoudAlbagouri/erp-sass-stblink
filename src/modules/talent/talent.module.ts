// src/modules/talent/talent.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { PerformanceReview, ReviewCycle } from './entities/performance.entity';
import { TrainingCourse, TrainingEnrollment } from './entities/training.entity';
import { JobCandidate, JobOpening } from './entities/recruitment.entity';
import { PerformanceService } from './performance/performance.service';
import { TrainingService } from './training/training.service';
import { RecruitmentService } from './recruitment/recruitment.service';
import { TalentController } from './talent.controller';

/** إدارة المواهب: تقييم الأداء والتدريب والتوظيف (ميزة talent_module) */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      ReviewCycle,
      PerformanceReview,
      TrainingCourse,
      TrainingEnrollment,
      JobOpening,
      JobCandidate,
    ]),
    SubscriptionsModule,
  ],
  controllers: [TalentController],
  providers: [PerformanceService, TrainingService, RecruitmentService],
})
export class TalentModule {}
