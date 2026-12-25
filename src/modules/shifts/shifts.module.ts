import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ShiftsService } from './shifts.service';
import { ShiftsController } from './shifts.controller';
import { Shift } from './entities/shift.entity';
import { ShiftAssignment } from './entities/shift-assignment.entity';
import { ShiftHistory } from './entities/shift-history.entity';
import { ShiftRotation } from './entities/shift-rotation.entity';
import { SpecialPeriod } from './entities/special-period.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Shift,
      ShiftAssignment,
      ShiftHistory,
      ShiftRotation,
      SpecialPeriod,
    ]),
  ],
  controllers: [ShiftsController],
  providers: [ShiftsService],
  exports: [TypeOrmModule, ShiftsService], // ✅ تم تصدير TypeOrmModule هنا ليراه AttendanceModule
})
export class ShiftsModule {}
