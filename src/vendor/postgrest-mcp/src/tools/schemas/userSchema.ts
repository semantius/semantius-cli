/**
 * Shared schema for users table
 * Used by both create_user and update_user tools
 */

import { z } from 'zod/v4'
import { SET_COLUMN_RULES } from './shared.ts'

export const userSchema = z.looseObject({
  id: z.number().int().optional().describe('Internal identifier, assigned automatically'),
  external_id: z.string().optional().describe('Identity: the JWT sub claim from the authentication provider. Required and unique, never empty. A human user must bring one; an agent (is_agent true) inserted without one gets agent:<uuid>. It cannot be blanked later. Only a holder of the admin permission may set or change it (42501, hint code 90107; sending the unchanged value passes), so a user:manage holder creates agents without one but not people. Read-only in the UI: set it on create, since changing it detaches the user from their login.'),
  email: z.string().email().optional().describe('Email address of the user. Optional: agents and pre-provisioned users may have none.'),
  display_name: z.string().optional().describe('Display name from the JWT name claim'),
  first_name: z.string().optional().describe('First name from JWT given_name claim'),
  last_name: z.string().optional().describe('Last name from JWT family_name claim'),
  is_agent: z.boolean().optional().describe('When TRUE this user is a service principal (agent). Default FALSE.'),
  is_disabled: z.boolean().optional().describe('When TRUE, the user account is disabled and its roles are ignored for permission checks. Disabling the last enabled Administrator is refused (hint code 90104).'),
  settings: z.unknown().optional().describe('User-specific settings and preferences (JSON)'),
  last_seen: z.string().optional().nullable().describe('Timestamp when user was last active (ISO 8601). Set by the platform on login; do not set it. Its input_type is disabled: a form shows it and does not submit it, and the database refuses no write to it. A user created with last_seen set while no Administrator exists becomes the Administrator.'),
  roles_set: z.array(z.number().int()).optional().nullable()
    .describe(`The ids of the roles assigned to the user: write column of the multi-reference roles, read as roles_get. It must include role 1 (User), which every user holds (42501), and the last enabled Administrator keeps role 2. Needs admin (user_roles is admin-only). ${SET_COLUMN_RULES}`),
})
