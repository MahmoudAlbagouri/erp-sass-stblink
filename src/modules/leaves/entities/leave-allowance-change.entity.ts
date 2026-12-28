// src/modules/leaves/entities/leave-allowance-change.entity.ts
//
// سجل بدل الإجازة: كل صف أيام إجازة سنوية تسري من تاريخها حتى الصف التالي. منه
// يُحسب الاستحقاق: كل يوم خدمة بالأيام التي كانت سارية فيه، ولو تغيّرت وسط السنة.
// عقد الموظف (`annualLeaveDays`) وسقف دورته المفتوحة نسختان مما يسري اليوم.
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { TenantOwnedEntity } from '../../../common/entities/tenant-owned.entity';
import { Contract } from '../../contracts/entities/contract.entity';

/** سبب التغيير: قائمة ثابتة (لتحليل تكلفة الإجازات لاحقاً) */
export enum LeaveAllowanceReason {
  /** الأيام كما كانت مسجّلة حين بدأ السجل (أو المتفق عليها في العقد) */
  OPENING = 'opening',
  RAISE = 'raise',
  /** زيادة قانون الدولة بمدة الخدمة (السعودية: 30 يوماً بعد خمس سنوات) */
  LAW = 'law',
  /** مع تجديد العقد */
  RENEWAL = 'renewal',
  DECREASE = 'decrease',
  /** تصحيح خطأ في الإدخال */
  CORRECTION = 'correction',
  OTHER = 'other',
}

@Entity('leave_allowance_changes')
@Index(['contractId', 'effectiveFrom'], {
  unique: true,
  where: '"deletedAt" IS NULL',
})
@Index(['tenantId', 'employeeId'])
export class LeaveAllowanceChange extends TenantOwnedEntity {
  @Column({ type: 'uuid' })
  contractId!: string;

  @ManyToOne(() => Contract, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'contractId' })
  contract?: Contract;

  @Column({ type: 'uuid' })
  employeeId!: string;

  /** أول يوم تسري فيه هذه الأيام */
  @Column({ type: 'date' })
  effectiveFrom!: string;

  /** أيام الإجازة في السنة الكاملة */
  @Column({ type: 'int' })
  days!: number;

  @Column({ type: 'varchar', length: 20 })
  reason!: LeaveAllowanceReason;

  @Column({ type: 'text', nullable: true })
  note?: string | null;

  /** متى طُبِّق على العقد والدورة المفتوحة (فارغ = مجدول لم يحن يومه) */
  @Column({ type: 'timestamptz', nullable: true })
  appliedAt?: Date | null;

  @Column({ type: 'uuid', nullable: true })
  createdById?: string | null;

  /** اسم من سجّله وقتها (يبقى إن حُذف المستخدم) */
  @Column({ type: 'varchar', length: 150, nullable: true })
  createdByName?: string | null;
}
