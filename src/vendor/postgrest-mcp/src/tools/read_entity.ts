/**
 * Read Entity Tool
 * Reads and queries entities from the entities table
 */

import type { Tool } from '../../types.ts'
import { z } from 'zod/v4'
import { SELECT_NOTE } from './schemas/shared.ts'
import { makePostgrestRequest } from '../utils/postgrest.ts'
import { handleToolError } from '../utils/errorHandler.ts'
import { formatSuccessResponse } from '../utils/formatResponse.ts'

const inputSchema = {
  filters: z
    .string()
    .optional()
    .describe(
      `PostgREST query filter string to specify which records to retrieve. ` +
      `Uses PostgREST operators: eq (equals), neq (not equals), gt (greater than), gte (>=), lt (<), lte (<=), ` +
      `like (pattern match), ilike (case-insensitive pattern), in (list), is (null check). ` +
      `Examples: "table_name=eq.customers" (one entity), "module_id=eq.3" (entities of a module), ` +
      `"managed=eq.false" (boolean), "singular_label=ilike.*cust*" (case-insensitive search), ` +
      `"table_name=in.(customers,orders)" (multiple values). ` +
      `Multiple filters can be combined with "&": "module_id=eq.3&managed=eq.true". ` +
      `Leave empty to retrieve all records (subject to limit).`
    ),
  select: z
    .string()
    .optional()
    .describe(
      `Comma-separated list of columns to include in the response. ` +
      `Examples: "table_name,singular_label,module_id" (specific columns), "*" (all columns - default if omitted). ` +
      `${SELECT_NOTE} ` +
      `Leave empty to select all columns.`
    ),
  limit: z
    .number()
    .positive()
    .int()
    .optional()
    .describe(
      `Maximum number of records to return. Use for pagination. ` +
      `Must be a positive integer. Example: 10, 50, 100. ` +
      `Combine with "offset" for pagination: limit=10&offset=20 returns records 21-30.`
    ),
  offset: z
    .number()
    .nonnegative()
    .int()
    .optional()
    .describe(
      `Number of records to skip before returning results. Use for pagination. ` +
      `Must be a non-negative integer. Example: 0 (first page), 10 (second page if limit=10). ` +
      `Formula: offset = (page - 1) * limit`
    ),
  order: z
    .string()
    .optional()
    .describe(
      `Column(s) to sort results by. Use ".desc" suffix for descending order, ".asc" for ascending (default). ` +
      `Examples: "updated_at.desc" (most recently changed first), "table_name.asc" (alphabetical), ` +
      `"module_id.asc,table_name.asc" (multiple columns). ` +
      `Default order depends on database implementation.`
    ),
  accept: z
    .string()
    .optional()
    .describe('Accept header value forwarded to PostgREST (e.g., application/vnd.pgrst.object+json to return a single object instead of an array, text/csv for CSV export)'),
}

export const readEntityTool: Tool<typeof inputSchema, undefined> = {
  name: 'read_entity',
  options: {
    title: 'Read Entity',
    description: `Reads and queries entities from the entities table. ` +
      `Supports flexible filtering, column selection, pagination, and sorting using PostgREST query syntax. ` +
      `Returns an array of matching records. Use filters to narrow results, select to choose columns, ` +
      `limit/offset for pagination, and order for sorting. ` +
      `Also returns id_type, type_prefix and type_digits (the key prefix and number width), id_refentity (the base of an is_a or has_a entity, else null), label_parent, computed_fields and validation_rules (JSON arrays), attachable, attach_permission and attach_on_target_delete, and link_of (set on a link entity <entity>_links, which the data dictionary maintains; never change one, 91007). ` +
      `Computed columns, selected by name: attachables_get (the attachable entities whose records can be attached to this entity's records) and the filter is_attachable. ` +
      `Returns only the entities the caller may see: those whose view_permission or edit_permission it holds (on every level of an is_a or has_a entity), or every entity for a holder of admin. A hidden entity is missing from the result, as one that does not exist.`,
    inputSchema,
  },
  handler: async ({ filters, select, limit, offset, order, accept }, { authInfo }) => {
    try {
      const params = new URLSearchParams()
      if (select) params.set('select', select)
      if (limit) params.set('limit', limit.toString())
      if (offset) params.set('offset', offset.toString())
      if (order) params.set('order', order)

      let path = '/entities'
      if (filters) {
        path += `?${filters}`
        if (params.toString()) {
          path += `&${params.toString()}`
        }
      } else if (params.toString()) {
        path += `?${params.toString()}`
      }

      const result = await makePostgrestRequest({
        path,
        method: 'GET',
        token: authInfo?.token,
        apiBaseUrl: authInfo?.apiBaseUrl,
        additionalHeaders: accept ? { accept } : undefined,
      })

      return formatSuccessResponse(result.response.data)
    } catch (error: any) {
      return handleToolError(error)
    }
  },
}
