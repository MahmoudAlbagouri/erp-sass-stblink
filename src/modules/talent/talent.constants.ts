// src/modules/talent/talent.constants.ts
// قوائم إدارة المواهب الثابتة: حالات التقييم وتقديراته، نتائج التدريب، ومراحل
// التوظيف ومصادر المرشحين وأسباب الرفض — قوائم لا نص حر، للتحليل لاحقاً.

// ─── تقييم الأداء ───
export const CYCLE_STATUSES = ['draft', 'open', 'closed'] as const;
export type CycleStatus = (typeof CYCLE_STATUSES)[number];

export const REVIEW_STATUSES = [
  'pending',
  'submitted',
  'acknowledged',
] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

/** الدرجة من 1 إلى 5 لكل معيار */
export const SCORE_MIN = 1;
export const SCORE_MAX = 5;

export const RATINGS = [
  'outstanding',
  'very_good',
  'good',
  'fair',
  'poor',
] as const;
export type Rating = (typeof RATINGS)[number];

export const RATING_LABELS: Record<Rating, string> = {
  outstanding: 'ممتاز',
  very_good: 'جيد جداً',
  good: 'جيد',
  fair: 'مقبول',
  poor: 'ضعيف',
};

/** التقدير من الدرجة الموزونة (1–5) */
export function ratingOf(score: number): Rating {
  if (score >= 4.5) return 'outstanding';
  if (score >= 3.5) return 'very_good';
  if (score >= 2.5) return 'good';
  if (score >= 1.5) return 'fair';
  return 'poor';
}

// ─── التدريب ───
export const COURSE_MODES = ['internal', 'external', 'online'] as const;
export type CourseMode = (typeof COURSE_MODES)[number];

export const COURSE_STATUSES = ['planned', 'completed', 'cancelled'] as const;
export type CourseStatus = (typeof COURSE_STATUSES)[number];

export const COURSE_CANCEL_REASONS = [
  'low_enrollment',
  'provider',
  'budget',
  'rescheduled',
  'other',
] as const;
export type CourseCancelReason = (typeof COURSE_CANCEL_REASONS)[number];

export const ENROLLMENT_OUTCOMES = [
  'enrolled',
  'completed',
  'failed',
  'no_show',
  'withdrawn',
] as const;
export type EnrollmentOutcome = (typeof ENROLLMENT_OUTCOMES)[number];

// ─── التوظيف ───
export const OPENING_STATUSES = ['draft', 'open', 'on_hold', 'closed'] as const;
export type OpeningStatus = (typeof OPENING_STATUSES)[number];

export const EMPLOYMENT_TYPES = [
  'full_time',
  'part_time',
  'contract',
  'internship',
] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export const OPENING_CLOSE_REASONS = [
  'filled',
  'cancelled',
  'budget',
  'other',
] as const;
export type OpeningCloseReason = (typeof OPENING_CLOSE_REASONS)[number];

export const CANDIDATE_STAGES = [
  'applied',
  'screening',
  'interview',
  'offer',
  'hired',
  'rejected',
  'withdrawn',
] as const;
export type CandidateStage = (typeof CANDIDATE_STAGES)[number];

export const CANDIDATE_SOURCES = [
  'referral',
  'website',
  'linkedin',
  'job_board',
  'agency',
  'walk_in',
  'other',
] as const;
export type CandidateSource = (typeof CANDIDATE_SOURCES)[number];

export const REJECT_REASONS = [
  'qualifications',
  'experience',
  'salary_expectation',
  'failed_interview',
  'culture_fit',
  'no_show',
  'position_filled',
  'other',
] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];
