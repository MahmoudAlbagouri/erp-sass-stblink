import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Tenant } from '../../tenants/entities/tenant.entity';
import type { WeekdayTimes } from './shift.entity';

/** مواعيد الوردية التي تحفظها نسخة سابقة */
export interface ShiftTimesSnapshot {
  startTime: string;
  endTime: string;
  gracePeriod: number;
  offDays: number[] | null;
  breakMinutes: number;
  secondStart: string | null;
  secondEnd: string | null;
  weekdayTimes: WeekdayTimes | null;
  ramadanStart: string | null;
  ramadanEnd: string | null;
  flexible: boolean;
  latestStart: string | null;
  requiredMinutes: number | null;
}

/**
 * مواعيد وردية كما كانت حتى يوم (شاملاً): تعديل المواعيد يسري من تاريخه،
 * فيُحفظ ما قبله هنا وتبقى الأيام الماضية محسوبة بمواعيدها.
 */
@Entity('shift_history')
@Index(['shiftId', 'validUntil'], { unique: true })
export class ShiftHistory {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @ManyToOne(() => Tenant, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tenant_id' })
  tenant?: Tenant;

  @Column({ name: 'shift_id', type: 'uuid' })
  shiftId!: string;

  /** آخر يوم سرت فيه هذه المواعيد (YYYY-MM-DD) */
  @Column({ name: 'valid_until', type: 'date' })
  validUntil!: string;

  @Column({ type: 'jsonb' })
  times!: ShiftTimesSnapshot;

  @Column({ name: 'changed_by_id', type: 'uuid', nullable: true })
  changedById?: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** مواعيد الوردية الحالية لحفظها نسخة */
export function shiftTimesOf(
  shift: Pick<ShiftTimesSnapshot, 'startTime' | 'endTime' | 'gracePeriod'> &
    Partial<{
      [K in keyof ShiftTimesSnapshot]: ShiftTimesSnapshot[K] | undefined;
    }>,
): ShiftTimesSnapshot {
  return {
    startTime: shift.startTime,
    endTime: shift.endTime,
    gracePeriod: shift.gracePeriod,
    offDays: shift.offDays ?? null,
    breakMinutes: shift.breakMinutes ?? 0,
    secondStart: shift.secondStart ?? null,
    secondEnd: shift.secondEnd ?? null,
    weekdayTimes: shift.weekdayTimes ?? null,
    ramadanStart: shift.ramadanStart ?? null,
    ramadanEnd: shift.ramadanEnd ?? null,
    flexible: shift.flexible ?? false,
    latestStart: shift.latestStart ?? null,
    requiredMinutes: shift.requiredMinutes ?? null,
  };
}
