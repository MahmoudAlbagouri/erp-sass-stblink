// src/modules/talent/talent.controller.ts
// إدارة المواهب (ميزة talent_module): تقييم الأداء والتدريب والتوظيف.
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SubscriptionGuard } from '../../common/guards/subscription.guard';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { RequiresFeature } from '../../common/decorators/requires-feature.decorator';
import { CurrentTenantId } from '../../common/decorators/current-tenant-id.decorator';
import {
  CurrentUser,
  type CurrentUserData,
} from '../../common/decorators/current-user.decorator';
import { PERMS } from '../../common/constants/permissions';
import { FEATURES } from '../../common/constants/features';
import { PerformanceService } from './performance/performance.service';
import { TrainingService } from './training/training.service';
import { RecruitmentService } from './recruitment/recruitment.service';
import {
  AcknowledgeReviewDto,
  CreateCycleDto,
  OpenCycleDto,
  ReviewQueryDto,
  SaveReviewDto,
  UpdateCycleDto,
} from './dto/performance.dto';
import {
  CancelCourseDto,
  CreateCourseDto,
  EnrollDto,
  EnrollmentResultDto,
  UpdateCourseDto,
} from './dto/training.dto';
import {
  CreateCandidateDto,
  CreateOpeningDto,
  MoveCandidateDto,
  OpeningStatusDto,
  UpdateCandidateDto,
  UpdateOpeningDto,
} from './dto/recruitment.dto';
import { CompanyWide } from '../../common/decorators/data-scope.decorator';

@ApiTags(apiTag('TALENT'))
@Controller('talent')
@UseGuards(JwtAuthGuard, SubscriptionGuard, PermissionsGuard)
@RequiresFeature(FEATURES.TALENT_MODULE)
export class TalentController {
  constructor(
    private readonly performance: PerformanceService,
    private readonly training: TrainingService,
    private readonly recruitment: RecruitmentService,
  ) {}

  // ═══════════════════════════ تقييم الأداء ═══════════════════════════

  /** دورات التقييم بأعداد تقييماتها (داخل فروعك) */
  @Get('review-cycles')
  @Permissions(PERMS.PERFORMANCE_VIEW)
  cycles(@CurrentTenantId() tenantId: string) {
    return this.performance.cycles(tenantId);
  }

  /** دورة تقييم جديدة (مسودة): الفترة والمعايير بأوزانها (مجموعها 100) */
  @CompanyWide()
  @Post('review-cycles')
  @Permissions(PERMS.PERFORMANCE_MANAGE)
  createCycle(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Body() dto: CreateCycleDto,
  ) {
    return this.performance.createCycle(tenantId, dto, user.id);
  }

  /** تعديل دورة ما زالت مسودة */
  @CompanyWide()
  @Patch('review-cycles/:id')
  @Permissions(PERMS.PERFORMANCE_MANAGE)
  updateCycle(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCycleDto,
  ) {
    return this.performance.updateCycle(tenantId, id, dto);
  }

  /** حذف دورة مسودة */
  @CompanyWide()
  @Delete('review-cycles/:id')
  @Permissions(PERMS.PERFORMANCE_MANAGE)
  removeCycle(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.performance.removeCycle(tenantId, id);
  }

  /** فتح الدورة: تقييم لكل موظف نشط مختار (أو قسم، أو الكل في فروعك)، يملؤه مديره المباشر */
  @CompanyWide()
  @Post('review-cycles/:id/open')
  @Permissions(PERMS.PERFORMANCE_MANAGE)
  openCycle(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OpenCycleDto,
  ) {
    return this.performance.openCycle(tenantId, id, dto);
  }

  /** إغلاق الدورة: لا تسليم بعده */
  @CompanyWide()
  @Post('review-cycles/:id/close')
  @Permissions(PERMS.PERFORMANCE_MANAGE)
  closeCycle(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.performance.closeCycle(tenantId, id);
  }

  /** تقييمات الشركة (داخل فروعك): بالدورة والحالة */
  @Get('reviews')
  @Permissions(PERMS.PERFORMANCE_VIEW)
  reviews(@CurrentTenantId() tenantId: string, @Query() query: ReviewQueryDto) {
    return this.performance.reviews(tenantId, query);
  }

  /** تقييمات فريقي: ما أنا مقيّمه (بلا صلاحية خاصة) */
  @Get('reviews/team')
  team(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.performance.team(tenantId, user.employeeId);
  }

  /** تقييماتي المسلَّمة */
  @Get('reviews/me')
  myReviews(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.performance.mine(tenantId, user.employeeId);
  }

  /** أقرّ بالاطلاع على تقييمي، ولي تعليق */
  @Post('reviews/me/:id/acknowledge')
  acknowledgeReview(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AcknowledgeReviewDto,
  ) {
    return this.performance.acknowledge(tenantId, id, dto, user);
  }

  /** تقييم واحد: لصاحبه بعد تسليمه، ولمقيّمه، ولمن يعرض التقييمات */
  @Get('reviews/:id')
  review(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.performance.review(tenantId, id, user);
  }

  /** حفظ الدرجات والملاحظات قبل التسليم (المقيّم أو مدير التقييمات) */
  @Patch('reviews/:id')
  saveReview(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveReviewDto,
  ) {
    return this.performance.save(tenantId, id, dto, user);
  }

  /** تسليم التقييم: الدرجة الموزونة والتقدير تُحسب على السيرفر، ويُبلَّغ الموظف */
  @Post('reviews/:id/submit')
  submitReview(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveReviewDto,
  ) {
    return this.performance.submit(tenantId, id, dto, user);
  }

  // ═══════════════════════════ التدريب ═══════════════════════════

  /** الدورات التدريبية بعدد المسجلين ومن أتمّ */
  @Get('courses')
  @Permissions(PERMS.TRAINING_VIEW)
  courses(@CurrentTenantId() tenantId: string) {
    return this.training.courses(tenantId);
  }

  /** دورة تدريبية جديدة (مخططة): الموعد والساعات والتكلفة يوم الحدث */
  @CompanyWide()
  @Post('courses')
  @Permissions(PERMS.TRAINING_MANAGE)
  createCourse(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Body() dto: CreateCourseDto,
  ) {
    return this.training.create(tenantId, dto, user.id);
  }

  /** تعديل دورة غير ملغاة */
  @CompanyWide()
  @Patch('courses/:id')
  @Permissions(PERMS.TRAINING_MANAGE)
  updateCourse(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCourseDto,
  ) {
    return this.training.update(tenantId, id, dto);
  }

  /** المسجلون في الدورة ونتائجهم (داخل فروعك) */
  @Get('courses/:id/enrollments')
  @Permissions(PERMS.TRAINING_VIEW)
  enrollments(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.training.enrollments(tenantId, id);
  }

  /** تسجيل موظفين في دورة مخططة (يُبلَّغون) */
  @CompanyWide()
  @Post('courses/:id/enroll')
  @Permissions(PERMS.TRAINING_MANAGE)
  enroll(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EnrollDto,
  ) {
    return this.training.enroll(tenantId, id, dto, user.id);
  }

  /** تسجيل الدورة المخططة كمكتملة */
  @CompanyWide()
  @Post('courses/:id/complete')
  @Permissions(PERMS.TRAINING_MANAGE)
  completeCourse(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.training.complete(tenantId, id);
  }

  /** إلغاء دورة مخططة بسبب من القائمة */
  @CompanyWide()
  @Post('courses/:id/cancel')
  @Permissions(PERMS.TRAINING_MANAGE)
  cancelCourse(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelCourseDto,
  ) {
    return this.training.cancel(tenantId, id, dto);
  }

  /** نتيجة موظف في الدورة */
  @CompanyWide()
  @Patch('enrollments/:id')
  @Permissions(PERMS.TRAINING_MANAGE)
  recordEnrollment(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EnrollmentResultDto,
  ) {
    return this.training.record(tenantId, id, dto);
  }

  /** حذف تسجيل خطأ (قبل نتيجته) */
  @CompanyWide()
  @Delete('enrollments/:id')
  @Permissions(PERMS.TRAINING_MANAGE)
  unenroll(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.training.unenroll(tenantId, id);
  }

  /** دوراتي */
  @Get('training/me')
  myTraining(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
  ) {
    return this.training.mine(tenantId, user.employeeId);
  }

  // ═══════════════════════════ التوظيف ═══════════════════════════

  /** الوظائف الشاغرة بأعداد مرشحيها في كل مرحلة */
  @Get('openings')
  @Permissions(PERMS.RECRUITMENT_VIEW)
  openings(@CurrentTenantId() tenantId: string) {
    return this.recruitment.openings(tenantId);
  }

  /** وظيفة شاغرة جديدة (مسودة): القسم والفرع والعدد المطلوب */
  @Post('openings')
  @Permissions(PERMS.RECRUITMENT_MANAGE)
  createOpening(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Body() dto: CreateOpeningDto,
  ) {
    return this.recruitment.create(tenantId, dto, user.id);
  }

  /** تعديل وظيفة غير مغلقة */
  @Patch('openings/:id')
  @Permissions(PERMS.RECRUITMENT_MANAGE)
  updateOpening(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOpeningDto,
  ) {
    return this.recruitment.update(tenantId, id, dto);
  }

  /** فتح الوظيفة أو تعليقها أو إغلاقها بسبب */
  @Post('openings/:id/status')
  @Permissions(PERMS.RECRUITMENT_MANAGE)
  openingStatus(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OpeningStatusDto,
  ) {
    return this.recruitment.setStatus(tenantId, id, dto);
  }

  /** مرشحو الوظيفة بمراحلهم وتاريخ انتقالاتهم */
  @Get('openings/:id/candidates')
  @Permissions(PERMS.RECRUITMENT_VIEW)
  candidates(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.recruitment.candidates(tenantId, id);
  }

  /** إضافة مرشح لوظيفة مفتوحة (يبدأ «تقدّم») */
  @Post('openings/:id/candidates')
  @Permissions(PERMS.RECRUITMENT_MANAGE)
  addCandidate(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCandidateDto,
  ) {
    return this.recruitment.addCandidate(tenantId, id, dto, user.id);
  }

  /** تعديل بيانات مرشح (المرحلة لها مسارها) */
  @Patch('candidates/:id')
  @Permissions(PERMS.RECRUITMENT_MANAGE)
  updateCandidate(
    @CurrentTenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCandidateDto,
  ) {
    return this.recruitment.updateCandidate(tenantId, id, dto);
  }

  /** نقل مرشح لمرحلة (الرفض بسببه، والتعيين نهائي ويغلق الوظيفة عند اكتمال عددها) */
  @Post('candidates/:id/stage')
  @Permissions(PERMS.RECRUITMENT_MANAGE)
  moveCandidate(
    @CurrentTenantId() tenantId: string,
    @CurrentUser() user: CurrentUserData,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MoveCandidateDto,
  ) {
    return this.recruitment.move(tenantId, id, dto, user.id);
  }
}
