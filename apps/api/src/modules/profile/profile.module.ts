import { Module } from '@nestjs/common';
import { FieldCipherService } from './crypto/field-cipher.service';
import { PgProfileRepository } from './persistence/pg-profile.repository';
import { ProfileController } from './profile.controller';
import { ProfileRepository } from './profile.repository';
import { ProfileService } from './profile.service';
import { RiskReevaluationService } from './risk-reevaluation.service';

@Module({
  controllers: [ProfileController],
  providers: [
    ProfileService,
    RiskReevaluationService,
    FieldCipherService,
    { provide: ProfileRepository, useClass: PgProfileRepository },
  ],
  exports: [ProfileService, RiskReevaluationService, ProfileRepository, FieldCipherService],
})
export class ProfileModule {}
