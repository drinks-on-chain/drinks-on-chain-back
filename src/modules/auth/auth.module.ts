import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PrismaModule } from '@shared/prisma/prisma.module';
import { OrganizationsModule } from '@modules/organizations/organizations.module';
import { MailModule } from '@modules/mail/mail.module';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { SessionsModule } from './sessions/sessions.module';
import { AccessTokenService } from './sessions/access-token.service';
import { LoginAttemptsService } from './rate-limit/login-attempts.service';
import {
  AccessTokenGuard,
  AccessTokenVerifier,
} from './guards/access-token.guard';
import { AuthorizationGuard } from './guards/authorization.guard';
import { TenantGuard } from './guards/tenant.guard';
import { MfaCrypto } from './mfa/mfa-crypto';
import { MfaService } from './mfa/mfa.service';
import { MfaController } from './mfa/mfa.controller';
import { AccountService } from './account/account.service';
import { AccountController } from './account/account.controller';
import { DeviceRegistryService } from '@modules/devices/device-registry.service';

/**
 * Autenticación y sesión (contrato O0 §5–§6), cuenta y segundo factor
 * (contrato O1 §1). Los guards se registran como globales en `AppModule`
 * (acceso → autorización → bodega).
 */
@Module({
  imports: [
    PrismaModule,
    SessionsModule,
    OrganizationsModule,
    MailModule,
    // Secreto y caducidad se pasan en cada firma/verificación (AccessTokenService)
    JwtModule.register({}),
  ],
  controllers: [AuthController, MfaController, AccountController],
  providers: [
    AuthService,
    AccessTokenService,
    LoginAttemptsService,
    AccessTokenGuard,
    AccessTokenVerifier,
    AuthorizationGuard,
    TenantGuard,
    MfaCrypto,
    MfaService,
    AccountService,
    DeviceRegistryService,
  ],
  exports: [
    AuthService,
    AccessTokenService,
    SessionsModule,
    AccessTokenGuard,
    AccessTokenVerifier,
    AuthorizationGuard,
    TenantGuard,
    MfaService,
    AccountService,
  ],
})
export class AuthModule {}
