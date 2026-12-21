import { Module } from '@nestjs/common';
import { FieldCipherService } from './crypto/field-cipher.service';
import { PgProfileRepository } from './persistence/pg-profile.repository';
import { ProfileController } from './profile.controller';
import { ProfileRepository } from './profile.repository';
import { ProfileService } from './profile.service';

@Module({
  controllers: [ProfileController],
  providers: [
    ProfileService,
    FieldCipherService,
    { provide: ProfileRepository, useClass: PgProfileRepository },
  ],
  exports: [ProfileService, ProfileRepository, FieldCipherService],
})
export class ProfileModule {}
