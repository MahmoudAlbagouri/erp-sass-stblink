// src/modules/delivery/driver.controller.ts
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { apiTag } from '../../config/swagger.config';
import { DeliveryService } from './delivery.service';
import { CurrentDriver, DriverGuard } from './driver.guard';
import {
  DeliverDeliveryOrderDto,
  DriverSyncDto,
  FailDeliveryOrderDto,
  VerifyDeliveryCodeDto,
} from './dto/delivery.dto';
import type { DeliveryAgent, DeliveryOrder } from './entities/delivery.entity';

/** الطيار لا يرى كود التسليم ولا رابط التتبع (صفحته تعرض الكود) */
function driverView(order: DeliveryOrder): DeliveryOrder {
  delete order.deliveryCode;
  delete order.trackingToken;
  return order;
}

/**
 * شاشة الطيار على جواله: أوردراته، واستلامها، وتسليمها أو تسجيل عدم تسليمها.
 *
 * يُصادَق برابط الطيار لا بجلسة مستخدم (انظر DriverGuard)، ولا يرى إلا
 * أوردراته.
 */
@ApiTags(apiTag('DELIVERY_DRIVER'))
@Controller('delivery/driver')
@UseGuards(DriverGuard)
export class DriverController {
  constructor(private readonly delivery: DeliveryService) {}

  /** أوردرات الطيار المفتوحة وما أنهاه اليوم، وما معه من مال */
  @Get('board')
  board(@CurrentDriver() driver: DeliveryAgent) {
    return this.delivery.driverBoard(driver);
  }

  /** استلم الأوردر وخرج به (أوردر لوحة التوصيل: تصدر فاتورته الآن) */
  @Post('orders/:id/pickup')
  @HttpCode(HttpStatus.OK)
  async pickup(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentDriver() driver: DeliveryAgent,
  ) {
    await this.delivery.assertDriverOrder(driver, id);
    return driverView(await this.delivery.dispatch(id, driver.tenantId));
  }

  /**
   * فحص كود التسليم قبل التسليم (والشاشة متصلة): كل خطأ يُحتسب، وبعد 5
   * محاولات يُقفل الإدخال لهذا الأوردر
   */
  @Post('orders/:id/verify-code')
  @HttpCode(HttpStatus.OK)
  async verifyCode(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VerifyDeliveryCodeDto,
    @CurrentDriver() driver: DeliveryAgent,
  ) {
    return this.delivery.verifyDeliveryCode(driver, id, dto.code);
  }

  /** سلّم الأوردر للعميل (بكود التسليم إن طُلب) */
  @Post('orders/:id/deliver')
  @HttpCode(HttpStatus.OK)
  async deliver(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DeliverDeliveryOrderDto,
    @CurrentDriver() driver: DeliveryAgent,
  ) {
    await this.delivery.assertDriverOrder(driver, id);
    if (dto.code) {
      const check = await this.delivery.verifyDeliveryCode(
        driver,
        id,
        dto.code,
      );
      if (!check.valid) {
        throw new BadRequestException(
          check.locked
            ? 'تجاوزت محاولات كود التسليم — اتصل بالمحل'
            : `كود التسليم غير صحيح (باقي ${check.attemptsLeft} محاولات)`,
        );
      }
    }
    return driverView(
      await this.delivery.deliver(id, driver.tenantId, undefined, {
        via: 'driver',
        code: dto.code,
      }),
    );
  }

  /** لم يُسلَّم (سبب إجباري): مرتجع كامل وتعود البضاعة */
  @Post('orders/:id/fail')
  @HttpCode(HttpStatus.OK)
  async fail(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: FailDeliveryOrderDto,
    @CurrentDriver() driver: DeliveryAgent,
  ) {
    await this.delivery.assertDriverOrder(driver, id);
    return driverView(await this.delivery.fail(id, dto, driver.tenantId));
  }

  /** رفع ما سجّله الطيار بلا إنترنت بترتيبه — نتيجة لكل عملية، وإعادة الرفع لا تكررها */
  @Post('sync')
  @HttpCode(HttpStatus.OK)
  sync(@Body() dto: DriverSyncDto, @CurrentDriver() driver: DeliveryAgent) {
    return this.delivery.syncDriver(driver, dto.operations);
  }
}
