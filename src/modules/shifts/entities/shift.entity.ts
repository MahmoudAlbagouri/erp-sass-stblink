import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
} from 'typeorm';

/** موعد يوم بعينه من الأسبوع يخالف موعد الوردية (مثل خميس قصير) */
export interface WeekdayTime {
  start: string;
  end: string;
}

/** مفتاحه يوم الأسبوع نصاً ("0" = الأحد … "6" = السبت) */
export type WeekdayTimes = Partial<Record<string, WeekdayTime>>;

@Entity('shifts')
export class Shift {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column()
  name!: string;

  @Column({ type: 'time' })
  startTime!: string; // "08:00"

  @Column({ type: 'time' })
  endTime!: string; // "16:00"

  @Column({ default: 30 })
  gracePeriod!: number; // بالدقائق

  /**
   * أيام راحة هذه الوردية (0 = الأحد … 6 = السبت). فارغة = أيام راحة الشركة
   * (إعدادات الحضور)؛ قائمة فارغة [] = تعمل كل الأسبوع.
   */
  @Column({ type: 'smallint', array: true, nullable: true })
  offDays?: number[] | null;

  /**
   * استراحة غير مدفوعة بالدقائق: تُنقص مدة الوردية، وتُنقص العمل الفعلي إذا
   * زاد على خمس ساعات متصلة (حد قوانين العمل للعمل بلا راحة).
   */
  @Column({ name: 'break_minutes', type: 'smallint', default: 0 })
  breakMinutes!: number;

  /** بداية الفترة الثانية لوردية مقسومة (مثل 16:00 بعد 08:00–12:00) */
  @Column({ name: 'second_start', type: 'time', nullable: true })
  secondStart?: string | null;

  /** نهاية الفترة الثانية */
  @Column({ name: 'second_end', type: 'time', nullable: true })
  secondEnd?: string | null;

  /** مواعيد أيام بعينها تخالف الموعد العام (فترة واحدة في ذلك اليوم) */
  @Column({ name: 'weekday_times', type: 'jsonb', nullable: true })
  weekdayTimes?: WeekdayTimes | null;

  /** موعد رمضان (في الفترات الخاصة التي تحددها الشركة): فترة واحدة */
  @Column({ name: 'ramadan_start', type: 'time', nullable: true })
  ramadanStart?: string | null;

  @Column({ name: 'ramadan_end', type: 'time', nullable: true })
  ramadanEnd?: string | null;

  /**
   * دوام مرن: يحضر بين startTime وlatestStart ويعمل requiredMinutes، فالتأخير
   * بعد latestStart والنقص بما قصر عن المطلوب.
   */
  @Column({ type: 'boolean', default: false })
  flexible!: boolean;

  @Column({ name: 'latest_start', type: 'time', nullable: true })
  latestStart?: string | null;

  /** دقائق العمل المطلوبة في الدوام المرن (بلا الاستراحة) */
  @Column({ name: 'required_minutes', type: 'smallint', nullable: true })
  requiredMinutes?: number | null;

  @Column({ name: 'tenant_id' })
  tenantId!: string;

  @CreateDateColumn()
  createdAt!: Date;
}
