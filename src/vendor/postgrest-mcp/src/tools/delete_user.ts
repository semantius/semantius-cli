/**
 * Delete User Tool
 * Permanently deletes a user record by ID
 */

import type { Tool } from '../../types.ts'
import { z } from 'zod/v4'
import { makePostgrestRequest } from '../utils/postgrest.ts'
import { handleToolError } from '../utils/errorHandler.ts'
import { formatSuccessResponse } from '../utils/formatResponse.ts'
import { oneOrMany, keyFilter } from '../utils/bulk.ts'

const inputSchema = {
  id: oneOrMany(z.number().int()).describe(
    `ID of the user to delete, or a non-empty array of IDs to delete several records in one request. If one fails, none is deleted. ` +
    `WARNING: This operation is permanent and cannot be undone.`
  ),
  accept: z
    .string()
    .optional()
    .describe('Accept header value forwarded to PostgREST (e.g., application/vnd.pgrst.object+json to return a single object instead of an array, text/csv for CSV export). Do not use application/vnd.pgrst.object+json when "id" is an array.'),
}

export const deleteUserTool: Tool<typeof inputSchema, undefined> = {
  name: 'delete_user',
  options: {
    title: 'Delete User',
    description: `Permanently deletes a user record by ID. ` +
      `This operation cannot be undone. ` +
      `Returns the deleted record for confirmation (always an array; "id" may be an array to delete several records in one request). ` +
      `WARNING: Be extremely careful to avoid deleting unintended records. ` +
      `Also deletes the user's role assignments, direct permission grants and API keys. Refused (90104) when this would remove the last enabled Administrator, and by the foreign key (23001 on PostgreSQL 18, 23503 before, naming <table>_created_by_fkey or <table>_updated_by_fkey) while a record the user created or last changed still exists: disable the user (is_disabled) instead. ` +
      `Role assignments and permission grants the user made for others stay, with assigned_by or granted_by emptied.`,
    inputSchema,
  },
  handler: async ({ id, accept }, { authInfo }) => {
    try {
      const result = await makePostgrestRequest({
        path: `/users?${keyFilter('id', id)}`,
        method: 'DELETE',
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
