// src/modules/pos/pos-device.controller.ts
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { PosDeviceBootstrapQueryDto, PosDeviceSyncDto } from './dto/pos.dto';
import {
  PosContext,
  PosDeviceGuard,
  type PosDeviceContext,
} from './guards/pos-device.guard';
import { PosService } from './pos.service';
import {
  ActivateDeviceZatcaDto,
  BeginDeviceZatcaDto,
} from '../zatca/dto/zatca.dto';
import { ZatcaService } from '../zatca/zatca.service';
import { ZatcaOnboardingService } from '../zatca/zatca-onboarding.service';
import { RestaurantService } from './restaurant.service';

/**
 * ما تطلبه شاشة الكاشير في الخلفية وهي تبيع: فحص الاتصال، سحب الأصناف
 * والأسعار، ورفع ما بيع.
 *
 * يُصادَق بمفتاح الجهاز لا بجلسة مستخدم (انظر PosDeviceGuard): الشاشة تعمل
 * أياماً بلا إنترنت، والرفع عند عودته لا ينتظر أحداً ليسجّل دخوله. ربط الشاشة
 * أول مرة وإدارة الأجهزة يبقيان بجلسة مستخدم في PosController.
 */
@ApiTags(apiTag('POS_DEVICE'))
@Controller('pos/device')
@UseGuards(PosDeviceGuard)
export class PosDeviceController {
  constructor(
    private readonly pos: PosService,
    private readonly restaurant: RestaurantService,
    private readonly zatca: ZatcaOnboardingService,
    private readonly zatcaDocuments: ZatcaService,
  ) {}

  /** فحص الاتصال — وهو أيضاً ما يُعلم الشاشة أن اشتراكها ما زال سارياً */
  @Get('ping')
  ping() {
    return { serverTime: new Date().toISOString() };
  }

  /** الأصناف والأسعار والعملاء والكاشيرات (كلها أو ما تغيّر منذ `since`) */
  @Get('bootstrap')
  bootstrap(
    @Query() query: PosDeviceBootstrapQueryDto,
    @PosContext() context: PosDeviceContext,
  ) {
    return this.pos.bootstrapDevice(context.device, query.since);
  }

  /** رفع طابور الشاشة: ورديات ومبيعات ومرتجعات تمّت محلياً */
  @Post('sync')
  @HttpCode(HttpStatus.OK)
  sync(@Body() dto: PosDeviceSyncDto, @PosContext() context: PosDeviceContext) {
    return this.pos.syncDevice(context.device, dto.operations, {
      id: context.userId,
      canReturn: context.canReturn,
    });
  }

  /** فاتورة برقمها المطبوع: لاختيار ما يُرجَع منها */
  @Get('invoices/:number')
  lookupInvoice(
    @Param('number') number: string,
    @PosContext() context: PosDeviceContext,
  ) {
    return this.pos.lookupInvoice(number, context.device.tenantId);
  }

  /** عرض سعر برقمه: لطباعته أو تحويله لفاتورة من أي شاشة في الشركة */
  @Get('quotes/:number')
  lookupQuote(
    @Param('number') number: string,
    @PosContext() context: PosDeviceContext,
  ) {
    return this.pos.lookupQuote(number, context.device.tenantId);
  }

  /** ما يحتاجه الجهاز ليوقّع فواتيره للهيئة بلا إنترنت */
  @Get('zatca')
  zatcaState(@PosContext() context: PosDeviceContext) {
    return this.zatca.deviceState(context.device);
  }

  /** ربط الجهاز مع الهيئة (1): طلبه ورمز التفعيل ← شهادة اختبار */
  @Post('zatca/begin')
  @HttpCode(HttpStatus.OK)
  beginZatca(
    @Body() dto: BeginDeviceZatcaDto,
    @PosContext() context: PosDeviceContext,
  ) {
    return this.zatca.beginDevice(context.device, dto.csr, dto.otp);
  }

  /** ربط الجهاز مع الهيئة (2): مستندات الاختبار الموقّعة ← شهادته الفعلية */
  @Post('zatca/activate')
  @HttpCode(HttpStatus.OK)
  activateZatca(
    @Body() dto: ActivateDeviceZatcaDto,
    @PosContext() context: PosDeviceContext,
  ) {
    return this.zatca.activateDevice(context.device, dto.unitId, dto.samples);
  }

  /** حالة اعتماد فاتورة ضريبية باعها الجهاز: لطباعتها بعد الاعتماد */
  @Get('zatca/documents/:uuid')
  async zatcaDocument(
    @Param('uuid', ParseUUIDPipe) uuid: string,
    @PosContext() context: PosDeviceContext,
  ) {
    return {
      document: await this.zatcaDocuments.deviceDocument(
        context.device.tenantId,
        uuid,
      ),
    };
  }

  /** بونات المطبخ من هذه الشاشة التي لم تُسلَّم: حالتها (للتنبيه بالجاهز) */
  @Get('kitchen')
  kitchen(@PosContext() context: PosDeviceContext) {
    return this.restaurant.deviceKitchenOrders(context.device);
  }

  /** الكاشير استلم طلباً جاهزاً من المطبخ */
  @Post('kitchen/:id/served')
  @HttpCode(HttpStatus.OK)
  served(
    @Param('id', ParseUUIDPipe) id: string,
    @PosContext() context: PosDeviceContext,
  ) {
    return this.restaurant.serveFromDevice(id, context.device);
  }
}
