// src/modules/salaries/entities/salary-change.entity.ts
//
// سجل الراتب: كل صف فترة تبدأ من تاريخ سريانها وتستمر حتى الصف التالي. صف
// الراتب (`salaries`) هو آخر فترة سرت؛ والفترة المجدولة (تاريخها بعد اليوم)
// تُطبَّق عليه في يومها. منه يُسعَّر بدل الإجازة: كل يوم بالراتب الذي اكتُسب فيه.
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import { decimalTransformer } from '../../../common/utils/decimal.transformer';
import { Salary } from './salary.entity';

/** سبب التغيير: قائمة ثابتة (لتحليل الزيادات لاحقاً) */
export enum SalaryChangeReason {
  /** الراتب كما كان مسجّلاً حين بدأ السجل */
  OPENING = 'opening',
  /** أول راتب للموظف */
  INITIAL = 'initial',
  RAISE = 'raise',
  PROMOTION = 'promotion',
  /** مع تجديد العقد */
  RENEWAL = 'renewal',
  /** تغيير في البدلات وحدها */
  ALLOWANCES = 'allowances',
  DECREASE = 'decrease',
  /** تصحيح خطأ في الإدخال */
  CORRECTION = 'correction',
  OTHER = 'other',
}

const money = {
  type: 'numeric' as const,
  precision: 13,
  scale: 3,
  default: 0,
  transformer: decimalTransformer,
};

@Entity('salary_changes')
@Index(['salaryId', 'effectiveFrom'], {
  unique: true,
  where: '"deletedAt" IS NULL',
})
@Index(['tenantId', 'employeeId'])
export class SalaryChange extends TenantOwnedEntity {
  @Column({ type: 'uuid' })
  salaryId!: string;

  @ManyToOne(() => Salary, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'salaryId' })
  salary?: Salary;

  @Column({ type: 'uuid' })
  employeeId!: string;

  /** أول يوم يسري فيه هذا الراتب */
  @Column({ type: 'date' })
  effectiveFrom!: string;

  @Column(money)
  basicSalary!: number;

  @Column(money)
  housingAllowance!: number;

  @Column(money)
  transportAllowance!: number;

  @Column(money)
  otherAllowances!: number;

  @Column({ ...money, default: undefined })
  totalSalary!: number;

  @Column({ type: 'varchar', length: 20 })
  reason!: SalaryChangeReason;

  @Column({ type: 'text', nullable: true })
  note?: string | null;

  /** متى طُبِّق على صف الراتب (فارغ = مجدول لم يحن يومه) */
  @Column({ type: 'timestamptz', nullable: true })
  appliedAt?: Date | null;

  @Column({ type: 'uuid', nullable: true })
  createdById?: string | null;

  /** اسم من سجّله وقتها (يبقى إن حُذف المستخدم) */
  @Column({ type: 'varchar', length: 150, nullable: true })
  createdByName?: string | null;
}
