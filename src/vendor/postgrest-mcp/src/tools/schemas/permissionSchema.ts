/**
 * Shared schema for permissions table
 * Used by both create_permission and update_permission tools
 */

import { z } from 'zod/v4'
import { SET_COLUMN_RULES } from './shared.ts'

export const permissionSchema = z.looseObject({
  permission_name: z
    .string()
    .regex(
      /^[a-z0-9][a-z0-9_-]*(:[a-z0-9][a-z0-9_-]*)*$/,
      'permission_name must be colon-separated segments of [a-z0-9_-], each starting with a letter or digit'
    )
    .describe(
      'The permission itself, and the key other tables use to name it. Colon-separated segments of a-z, 0-9, - and _, each starting with a letter or digit, e.g. crm:read or service-catalog:view. No spaces, commas or dots: scope strings are split on commas and whitespace, and a dot would make permission_hierarchy ids ambiguous.'
    ),
  description: z.string().optional().describe('What the permission allows'),
  module_id: z.number().int().describe('Module this permission belongs to. Required. Deleting the module deletes its permissions.'),
  included_permissions_set: z.array(z.string()).optional().nullable()
    .describe(`The narrower permissions this permission includes (its permission_hierarchy rows as including_permission_name): write column of the multi-reference included_permissions, read as included_permissions_get. A cycle is refused (90210), and so are a chain deeper than 11 levels (90211) and the permission itself (23514). A system pair (origin system) is kept, so a set that leaves one out fails (91106); new pairs get origin user. ${SET_COLUMN_RULES}`),
})
