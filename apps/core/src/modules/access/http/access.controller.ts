import { Body, Controller, Delete, Get, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptedSchema,
  assignRoleSchema,
  createRoleSchema,
  myAccessSchema,
  roleListSchema,
  roleSchema,
  updateRoleSchema,
} from '@saas/contracts';
import { z } from 'zod';

import { CurrentAccess, Requires, type OrgAccess } from '../../../platform/http/access.js';
import { Endpoint } from '../../../platform/http/endpoint.js';
import { IfMatch } from '../../../platform/http/if-match.js';
import { Roles } from '../application/roles.js';

const accepted = { status: 'accepted' } as const;
const roleParams = z.object({ orgId: z.uuid(), roleId: z.uuid() });
const memberParams = z.object({ orgId: z.uuid(), userId: z.uuid() });

@ApiTags('Roles')
@Controller('orgs/:orgId')
export class AccessController {
  constructor(private readonly roles: Roles) {}

  @Get('me')
  @Requires('org.read')
  @Endpoint({
    summary: 'Your role and permissions, for deciding what to show. The server checks again',
    response: myAccessSchema,
  })
  me(@CurrentAccess() access: OrgAccess) {
    return {
      organizationId: access.orgId,
      role: { id: access.roleId, name: access.roleName },
      permissions: [...access.permissions].sort(),
    };
  }

  @Get('roles')
  @Requires('org.read')
  @Endpoint({ summary: 'List built-in and custom roles', response: roleListSchema })
  async list(@CurrentAccess() access: OrgAccess) {
    return { data: await this.roles.list(access) };
  }

  @Post('roles')
  @Requires('role.manage')
  @Endpoint({ summary: 'Create a custom role from permissions you hold', response: roleSchema, status: 201 })
  create(
    @CurrentAccess() access: OrgAccess,
    @Body({ schema: createRoleSchema }) body: z.infer<typeof createRoleSchema>,
  ) {
    return this.roles.create(access, body);
  }

  @Patch('roles/:roleId')
  @Requires('role.manage')
  @Endpoint({ summary: 'Change a custom role. Send its version in If-Match', response: roleSchema })
  update(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: roleParams }) params: z.infer<typeof roleParams>,
    @IfMatch() version: number,
    @Body({ schema: updateRoleSchema }) body: z.infer<typeof updateRoleSchema>,
  ) {
    const { name, description, permissions } = body;
    return this.roles.update(access, params.roleId, version, {
      ...(name !== undefined && { name }),
      ...(description !== undefined && { description }),
      ...(permissions && { permissions }),
    });
  }

  @Delete('roles/:roleId')
  @Requires('role.manage')
  @Endpoint({ summary: 'Delete a custom role that nobody holds', response: acceptedSchema })
  async remove(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: roleParams }) params: z.infer<typeof roleParams>,
  ) {
    await this.roles.remove(access, params.roleId);
    return accepted;
  }

  @Put('members/:userId/role')
  @Requires('member.update')
  @Endpoint({
    summary: "Change a member's role. Send the membership's version in If-Match",
    response: acceptedSchema,
  })
  async assign(
    @CurrentAccess() access: OrgAccess,
    @Param({ schema: memberParams }) params: z.infer<typeof memberParams>,
    @IfMatch() version: number,
    @Body({ schema: assignRoleSchema }) body: z.infer<typeof assignRoleSchema>,
  ) {
    await this.roles.assign(access, params.userId, version, body.roleId);
    return accepted;
  }
}
