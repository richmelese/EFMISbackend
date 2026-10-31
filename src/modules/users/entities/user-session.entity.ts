import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * One signed-in session (REQ-1.7-001 session management). The id is the JWT `jti`; every request checks that the
 * session is not revoked, not past the token expiry and not idle for longer than SESSION_IDLE_MINUTES.
 */
@Entity('user_sessions')
@Index('IDX_user_sessions_user_active', ['userId', 'revokedAt'])
export class UserSession {
  @PrimaryColumn({ type: 'varchar', length: 60 })
  id: string;

  @Column({ type: 'varchar', length: 40 })
  userId: string;

  /** PASSWORD, PASSWORD+OTP, FAYDA_OTP, PHONE_OTP, DEMO_PERSONA (later: OIDC) */
  @Column({ type: 'varchar', length: 30 })
  method: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  /** Last user activity: updated by state-changing requests and the client's activity ping, not by background reads. */
  @Column({ type: 'timestamptz' })
  lastActivityAt: Date;

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @Column({ type: 'varchar', length: 60, nullable: true })
  ip: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  userAgent: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  /** LOGOUT, IDLE, SESSION_LIMIT, REVOKED_BY_USER, REVOKED_BY_ADMIN, PASSWORD_CHANGED, DEACTIVATED */
  @Column({ type: 'varchar', length: 30, nullable: true })
  revokedReason: string | null;
}
