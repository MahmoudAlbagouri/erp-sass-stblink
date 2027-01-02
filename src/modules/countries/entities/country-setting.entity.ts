// src/modules/countries/entities/country-setting.entity.ts
import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type {
  InvoiceTitles,
  TaxNumberRule,
  VatRateEntry,
} from '../../../common/constants/tax';

/**
 * ما عدّله مالك المنصة لدولة. لا صف = القيم الأصلية في
 * common/constants/tax، وكل حقل null يبقى على أصله.
 */
@Entity('country_settings')
export class CountrySetting {
  /** ISO 3166-1 alpha-2 */
  @PrimaryColumn({ type: 'varchar', length: 2 })
  code!: string;

  /** تُقبل شركات جديدة بهذه الدولة */
  @Column({ default: true })
  isOpen!: boolean;

  /** يُقبل ربط حكومي جديد (السعودية: هيئة الزكاة) */
  @Column({ default: true })
  eInvoicingOpen!: boolean;

  @Column({ type: 'jsonb', nullable: true })
  taxNumber?: TaxNumberRule | null;

  @Column({ type: 'jsonb', nullable: true })
  vatRates?: VatRateEntry[] | null;

  @Column({ type: 'jsonb', nullable: true })
  invoiceTitles?: InvoiceTitles | null;

  @Column({ type: 'smallint', array: true, nullable: true })
  weeklyOffDays?: number[] | null;

  @Column({ type: 'uuid', nullable: true })
  updatedById?: string | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
