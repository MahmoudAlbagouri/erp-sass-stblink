// src/quotations/quotation.service.ts
import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Not, IsNull } from 'typeorm';
import { Quotation } from './entities/quotation.entity';
import { CreateQuotationDto } from './dto/create-quotation.dto';
import { UpdateQuotationDto } from './dto/update-quotation.dto';
import { QuotationPdfService } from './quotation-pdf.service';
import { formatDate } from '../../common/utils/format.util';
import {
  getCurrencyDecimals,
  getCurrencySymbol,
} from '../../common/constants/countries';
import { roundMoney } from '../../common/utils/money.util';
import Decimal from 'decimal.js';

const DEFAULT_CURRENCY = 'SAR';
const DEFAULT_TAX_RATE = 15;

/** إجماليات العرض بخانات عملته */
function quotationTotals(
  lines: { description: string; qty: number; unitPrice: number }[],
  taxRate: number,
  currency: string,
) {
  const decimals = getCurrencyDecimals(currency);
  const round = (value: Decimal) => roundMoney(value, decimals);
  let sum = new Decimal(0);
  const items = lines.map(({ description, qty, unitPrice }) => {
    const total = round(new Decimal(qty).times(unitPrice));
    sum = sum.plus(total);
    return { description, qty, unitPrice, total };
  });
  const taxAmount = round(sum.times(taxRate).div(100));
  return {
    items,
    subTotal: round(sum),
    taxAmount,
    grandTotal: round(sum.plus(taxAmount)),
  };
}

/** الإجماليات كما تُطبع، مع عملة العرض ونسبته */
function printedTotals(quotation: Quotation) {
  const decimals = getCurrencyDecimals(quotation.currency);
  const text = (value: number) =>
    Number(value).toLocaleString('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  return {
    subTotal: text(quotation.subTotal),
    taxAmount: text(quotation.taxAmount),
    grandTotal: text(quotation.grandTotal),
    taxRate: Number(quotation.taxRate),
    currency: getCurrencySymbol(quotation.currency),
  };
}

@Injectable()
export class QuotationService {
  constructor(
    @InjectRepository(Quotation)
    private readonly quotationRepository: Repository<Quotation>,
    private readonly pdfService: QuotationPdfService,
  ) {}

  async create(dto: CreateQuotationDto): Promise<Quotation> {
    const currency = dto.currency ?? DEFAULT_CURRENCY;
    const taxRate = dto.taxRate ?? DEFAULT_TAX_RATE;

    // ✅ حساب العدد الكلي بدون فلتر tenantId
    const count = await this.quotationRepository.count();
    const quotationNumber = `QP-${new Date().getFullYear()}-${String(count + 1).padStart(4, '0')}`;

    const quotation = this.quotationRepository.create({
      ...dto,
      currency,
      taxRate,
      ...quotationTotals(dto.items, taxRate, currency),
      quotationNumber,
      bankAccounts: dto.bankAccounts || [],
      termsAndConditions: dto.termsAndConditions || [],
    });

    return this.quotationRepository.save(quotation);
  }

  async findAll(): Promise<Quotation[]> {
    return this.quotationRepository.find({
      order: { createdAt: 'DESC' },
    });
  }

  async findOne(id: string): Promise<Quotation> {
    // ✅ بحث عام بدون فلتر tenantId
    const quotation = await this.quotationRepository.findOne({
      where: { id },
    });
    if (!quotation) throw new NotFoundException('Quotation not found');
    return quotation;
  }

  async update(id: string, dto: UpdateQuotationDto): Promise<Quotation> {
    const quotation = await this.findOne(id);

    Object.assign(quotation, dto);
    // الإجماليات بعد الدمج: أسطر الطلب بلا إجماليها، والنسبة أو العملة قد تتغير وحدها
    Object.assign(
      quotation,
      quotationTotals(
        quotation.items,
        Number(quotation.taxRate),
        quotation.currency,
      ),
    );
    return this.quotationRepository.save(quotation);
  }

  async remove(id: string): Promise<void> {
    const quotation = await this.findOne(id);
    await this.quotationRepository.remove(quotation);
  }

  // ✅ الموافقة وتحويل العرض لفاتورة
  async approveAndConvertToInvoice(id: string): Promise<Quotation> {
    const quotation = await this.findOne(id);

    if (quotation.status === 'approved') {
      throw new BadRequestException('هذا العرض تم تحويله لفاتورة بالفعل');
    }

    // ✅ حساب عدد الفواتير الكلي في النظام
    const invoiceCount = await this.quotationRepository.count({
      where: { invoiceNumber: Not(IsNull()) },
    });

    quotation.status = 'approved';
    quotation.invoiceNumber = `INV-${new Date().getFullYear()}-${String(invoiceCount + 1).padStart(4, '0')}`;

    return this.quotationRepository.save(quotation);
  }

  // ✅ توليد PDF لعرض السعر
  async generatePdf(id: string): Promise<Buffer> {
    const quotation = await this.findOne(id);

    const pdfData = {
      quotationNumber: quotation.quotationNumber,
      date: formatDate(new Date()),
      customerName: quotation.customerName,
      customerPhone: quotation.customerPhone || '-',
      customerAddress: quotation.customerAddress || '-',
      items: quotation.items,
      ...printedTotals(quotation),
      notes: quotation.notes || '',
      bankAccounts: quotation.bankAccounts,
      termsAndConditions: quotation.termsAndConditions,
    };

    return this.pdfService.generatePdf(pdfData);
  }

  // ✅ توليد PDF للفاتورة
  async generateInvoicePdf(id: string): Promise<Buffer> {
    const quotation = await this.findOne(id);

    if (!quotation.invoiceNumber) {
      throw new BadRequestException(
        'يجب الموافقة على عرض السعر أولاً لتوليد الفاتورة',
      );
    }

    const pdfData = {
      invoiceNumber: quotation.invoiceNumber,
      quotationNumber: quotation.quotationNumber,
      date: formatDate(new Date()),
      customerName: quotation.customerName,
      customerPhone: quotation.customerPhone || '-',
      customerAddress: quotation.customerAddress || '-',
      items: quotation.items,
      ...printedTotals(quotation),
      bankAccounts: quotation.bankAccounts,
    };

    return this.pdfService.generateInvoicePdf(pdfData);
  }
}
