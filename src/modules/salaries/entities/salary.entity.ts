// src/modules/salaries/entities/salary.entity.ts
import { Employee } from '../../employees/entities/employee.entity';
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { PaymentMethodEnum } from '../../../common/enums/salary.enums';

@Entity('salaries')
export class Salary {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'employee_id' })
  employeeId!: string;

  @Column({ type: 'decimal', precision: 13, scale: 3, default: 0 })
  basicSalary!: number;

  @Column({ type: 'decimal', precision: 13, scale: 3, default: 0 })
  housingAllowance!: number;

  @Column({ type: 'decimal', precision: 13, scale: 3, default: 0 })
  transportAllowance!: number;

  @Column({ type: 'decimal', precision: 13, scale: 3, default: 0 })
  otherAllowances!: number;

  @Column({ type: 'decimal', precision: 13, scale: 3 })
  totalSalary!: number;

  /** خاضع للتأمينات الاجتماعية (تُخصم حصته من الأساسي وبدل السكن) */
  @Column({ name: 'insurance_enrolled', default: true })
  insuranceEnrolled!: boolean;

  /** نسبة خاصة بهذا الموظف بدل نسبة جنسيته في الإعدادات (%) */
  @Column({
    name: 'insurance_employee_rate',
    type: 'decimal',
    precision: 6,
    scale: 3,
    nullable: true,
  })
  insuranceEmployeeRate?: number | null;

  @Column({
    name: 'insurance_employer_rate',
    type: 'decimal',
    precision: 6,
    scale: 3,
    nullable: true,
  })
  insuranceEmployerRate?: number | null;

  // ✅ طريقة الدفع (نقدي / بنكي)
  @Column({
    type: 'enum',
    enum: PaymentMethodEnum,
    default: PaymentMethodEnum.CASH,
  })
  paymentMethod!: PaymentMethodEnum;

  // ✅ الآيبان: مطلوب فقط عند الدفع البنكي (يُصفَّر عند CASH)
  @Column({ type: 'varchar', length: 34, nullable: true })
  iban?: string | null;

  @ManyToOne(() => Employee, (employee) => employee.id) // أو employee.salaries إذا عرفتها في Employee
  @JoinColumn({ name: 'employee_id' })
  employee?: Employee;

  @Column({ name: 'tenant_id' })
  tenantId!: string;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
