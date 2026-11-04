import {
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
} from "@nestjs/common";
import type { Request } from "express";
import { Permission } from "../constants/permissions";
import { AuthUser, RequestContext } from "../types/auth-user";

export const IS_PUBLIC_KEY = "isPublic";
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const PERMISSIONS_KEY = "permissions";
export const RequirePermissions = (...permissions: Permission[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);

export const ALLOW_PENDING_PASSWORD_KEY = "allowPendingPassword";
export const AllowPendingPasswordChange = () =>
  SetMetadata(ALLOW_PENDING_PASSWORD_KEY, true);

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser => {
    return ctx.switchToHttp().getRequest().user;
  },
);

export const ReqCtx = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): RequestContext => {
    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    return {
      ip: req.ip,
      source: (req.headers["x-client-source"] as string) || "API",
      sessionId: req.user?.jti,
      userAgent: (req.headers["user-agent"] as string | undefined) || undefined,
    };
  },
);
