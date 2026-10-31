import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from './entities/user.entity';
import { PermissionEntity, RoleEntity, RolePermission } from './entities/role.entity';
import { UsersService } from './users.service';
import { RbacService } from './rbac.service';
import { RolesController, UsersController } from './users.controller';
import { UserSession } from './entities/user-session.entity';
import { SessionsService } from './sessions.service';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([User, RoleEntity, PermissionEntity, RolePermission, UserSession])],
  controllers: [UsersController, RolesController],
  providers: [UsersService, RbacService, SessionsService],
  exports: [UsersService, RbacService, SessionsService]
})
export class UsersModule {}
