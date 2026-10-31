import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import type { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { UsersService } from '../users/users.service';
import { SessionsService } from '../users/sessions.service';
import { AuthUser } from '../../common/types/auth-user';
import { AppError, Errors } from '../../common/utils/errors';
import { REALTIME_TICKET_AUDIENCE } from './realtime-ticket';
import { MFA_AUDIENCE } from './auth.service';

interface JwtPayload {
  sub: string;
  role: string;
  jti: string;
  exp: number;
  iat: number;
  aud?: string | string[];
}

const READS = ['GET', 'HEAD', 'OPTIONS'];
/** Requests a client sends on its own (socket reconnects), which are not user activity. */
const BACKGROUND_PATHS = [/\/auth\/realtime-ticket$/];

/**
 * A user action extends the session's idle window: any state-changing request, plus the client's activity ping. Reads
 * do not, so a tab left open (polling notifications, live data) still times out after the idle period.
 */
const isUserActivity = (req: Request) => !READS.includes(req.method) && !BACKGROUND_PATHS.some(p => p.test(req.path));

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly users: UsersService,
    private readonly sessions: SessionsService
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.get<string>('jwt.secret')!,
      passReqToCallback: true
    });
  }

  async validate(req: Request, payload: JwtPayload): Promise<AuthUser> {
    // Realtime tickets only open the socket and MFA tokens only complete a sign-in: neither authenticates REST calls.
    const aud = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
    if (aud.includes(REALTIME_TICKET_AUDIENCE)) throw new AppError(401, 'TICKET_NOT_FOR_API', 'Realtime tickets cannot be used for API requests');
    if (aud.includes(MFA_AUDIENCE)) throw new AppError(401, 'MFA_REQUIRED', 'Complete the sign-in with the one-time code');
    await this.sessions.check(payload.jti, isUserActivity(req));
    const user = await this.users.findActive(payload.sub, payload.iat);
    if (!user) throw Errors.unauthorized('Session expired or account deactivated — please sign in again');
    return { ...user, jti: payload.jti, tokenExp: payload.exp };
  }
}
