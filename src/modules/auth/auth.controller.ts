import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, UseGuards, Version } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { AllowPendingPasswordChange, CurrentUser, Public, ReqCtx } from '../../common/decorators';
import { ChangePasswordDto } from '../users/dto/user.dto';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { UsersService } from '../users/users.service';
import { AuthService } from './auth.service';
import { SessionsService } from '../users/sessions.service';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../../common/utils/errors';
import { ChangePinDto, DemoLoginDto, LoginDto, MfaResendDto, MfaVerifyDto, OtpRequestDto, OtpVerifyDto, SessionStatusDto, SessionViewDto, SessionsEndedDto, UpdateMeDto } from './dto/auth.dto';
import { RealtimeTicketDto } from './realtime-ticket';

@ApiTags('Auth (REQ-1.7-001)')
@Controller('auth')
@UseGuards(ThrottlerGuard)
@Throttle({ default: { limit: 10000, ttl: 60_000 } })
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly users: UsersService,
    private readonly config: ConfigService,
    private readonly sessions: SessionsService,
    private readonly audit: AuditService
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Email/phone + password login' })
  login(@Body() dto: LoginDto, @ReqCtx() ctx: RequestContext) {
    return this.auth.login(dto, ctx);
  }

  @Public()
  @Post('otp/request')
  @HttpCode(200)
  @ApiOperation({ summary: 'Request a 6-digit OTP for Fayda ID or phone login (devOtp returned in DEMO_MODE)' })
  requestOtp(@Body() dto: OtpRequestDto) {
    return this.auth.requestOtp(dto);
  }

  @Public()
  @Post('otp/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Verify OTP and sign in' })
  verifyOtp(@Body() dto: OtpVerifyDto, @ReqCtx() ctx: RequestContext) {
    return this.auth.verifyOtp(dto, ctx);
  }

  @Public()
  @Post('mfa/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Second sign-in step for privileged roles: the one-time code sent after the password' })
  verifyMfa(@Body() dto: MfaVerifyDto, @ReqCtx() ctx: RequestContext) {
    return this.auth.verifyMfa(dto, ctx);
  }

  @Public()
  @Post('mfa/resend')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send a new one-time code for a pending privileged sign-in' })
  resendMfa(@Body() dto: MfaResendDto, @ReqCtx() ctx: RequestContext) {
    return this.auth.resendMfa(dto.mfaToken, ctx);
  }

  @Public()
  @Post('demo-login')
  @HttpCode(200)
  @Throttle({ default: { limit: 1000, ttl: 60_000 } })
  @ApiOperation({ summary: '1-click persona login by role (DEMO_MODE only)' })
  demoLogin(@Body() dto: DemoLoginDto, @ReqCtx() ctx: RequestContext) {
    return this.auth.demoLogin(dto.role, ctx);
  }

  @ApiBearerAuth()
  @Get('me')
  @AllowPendingPasswordChange()
  async me(@CurrentUser() user: AuthUser) {
    const role = await this.users.roleInfo(user.roleId || user.role);
    return { ...user, roleLevel: role?.level, sessionIdleMinutes: this.config.get('sessionIdleMinutes') };
  }

  @ApiBearerAuth()
  @Post('me/password')
  @HttpCode(200)
  @AllowPendingPasswordChange()
  @ApiOperation({ summary: 'Change own password (required after a temporary password); signs out all sessions' })
  changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto, @ReqCtx() ctx: RequestContext) {
    return this.users.changeOwnPassword(user, dto, ctx);
  }

  @ApiBearerAuth()
  @Patch('me')
  async updateMe(@CurrentUser() user: AuthUser, @Body() dto: UpdateMeDto) {
    if (dto.preferredLanguage) await this.users.repo.update({ id: user.id }, { preferredLanguage: dto.preferredLanguage });
    return this.users.findActive(user.id);
  }

  @ApiBearerAuth()
  @Post('me/pin')
  @HttpCode(200)
  @ApiOperation({ summary: 'Change e-signature PIN' })
  changePin(@CurrentUser() user: AuthUser, @Body() dto: ChangePinDto, @ReqCtx() ctx: RequestContext) {
    return this.auth.changePin(user, dto, ctx);
  }

  @ApiBearerAuth()
  @Version('1')
  @Post('realtime-ticket')
  @HttpCode(200)
  @ApiOperation({ summary: 'Short-lived (60 s) ticket for opening the realtime socket; rejected by the REST API' })
  @ApiOkResponse({ type: RealtimeTicketDto })
  realtimeTicket(@CurrentUser() user: AuthUser): Promise<RealtimeTicketDto> {
    return this.auth.realtimeTicket(user);
  }

  @ApiBearerAuth()
  @Get('sessions')
  @AllowPendingPasswordChange()
  @ApiOperation({ summary: "The signed-in user's active sessions (devices), the current one marked" })
  @ApiOkResponse({ type: SessionViewDto, isArray: true })
  mySessions(@CurrentUser() user: AuthUser): Promise<SessionViewDto[]> {
    return this.sessions.listActive(user.id, user.jti);
  }

  @ApiBearerAuth()
  @Get('sessions/current')
  @AllowPendingPasswordChange()
  @ApiOperation({ summary: 'Idle status of this session (reading it does not count as activity)' })
  @ApiOkResponse({ type: SessionStatusDto })
  async currentSession(@CurrentUser() user: AuthUser): Promise<SessionStatusDto> {
    return (await this.sessions.lastActivity(user.jti!))!;
  }

  @ApiBearerAuth()
  @Post('sessions/current/activity')
  @HttpCode(200)
  @AllowPendingPasswordChange()
  @ApiOperation({ summary: 'The user is active (keeps the session from timing out); sent by the client while the user works' })
  @ApiOkResponse({ type: SessionStatusDto })
  async activity(@CurrentUser() user: AuthUser): Promise<SessionStatusDto> {
    return (await this.sessions.lastActivity(user.jti!))!;
  }

  @ApiBearerAuth()
  @Post('sessions/revoke-others')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign out every other device of the signed-in user' })
  @ApiOkResponse({ type: SessionsEndedDto })
  async revokeOthers(@CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext): Promise<SessionsEndedDto> {
    const ended = await this.sessions.revokeAllForUser(user.id, 'REVOKED_BY_USER', user.jti);
    if (ended) await this.audit.record(user, 'SESSIONS_REVOKED_BY_USER', user.id, { ended }, ctx);
    return { ended };
  }

  @ApiBearerAuth()
  @Delete('sessions/:id')
  @ApiOperation({ summary: 'Sign out one of your own sessions (another device, or this one)' })
  @ApiOkResponse({ type: SessionsEndedDto })
  async revokeSession(@Param('id') id: string, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext): Promise<SessionsEndedDto> {
    const ok = await this.sessions.revokeOwn(user.id, id);
    if (!ok) throw Errors.notFound('Session');
    await this.audit.record(user, 'SESSION_REVOKED_BY_USER', user.id, { sessionId: id }, ctx);
    return { ended: 1 };
  }

  @ApiBearerAuth()
  @Post('logout')
  @AllowPendingPasswordChange()
  @HttpCode(200)
  logout(@CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.auth.logout(user, ctx);
  }
}
