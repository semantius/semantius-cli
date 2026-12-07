/**
 * Create Webhook Receiver Tool
 * Creates a new webhook receiver record in the webhook_receivers table
 */

import type { Tool } from '../../types.ts'
import { z } from 'zod/v4'
import { makePostgrestRequest } from '../utils/postgrest.ts'
import { handleToolError } from '../utils/errorHandler.ts'
import { formatSuccessResponse } from '../utils/formatResponse.ts'
import { webhook_receiverSchema } from './schemas/webhook_receiverSchema.ts'
import { oneOrMany, bulkInsertOptions } from '../utils/bulk.ts'

const inputSchema = {
  data: oneOrMany(webhook_receiverSchema).describe(
    `Data object containing fields for the new webhook receiver, or a non-empty array of such objects to create several webhook receiver records in one request. ` +
    `Array items may have different keys; a key omitted from an item takes the column default and an explicit null inserts NULL. All items are inserted in one transaction: if one is rejected, none is created. ` +
    `All fields are defined with their types and descriptions. ` +
    `Required fields must be provided. Optional fields can be omitted. ` +
    `Auto-generated fields (like IDs) will be populated automatically and should not be included in the input.`
  ),
  accept: z
    .string()
    .optional()
    .describe('Accept header value forwarded to PostgREST (e.g., application/vnd.pgrst.object+json to return a single object instead of an array, text/csv for CSV export). Do not use application/vnd.pgrst.object+json when "data" is an array.'),
}

export const createWebhookReceiverTool: Tool<typeof inputSchema, undefined> = {
  name: 'create_webhook_receiver',
  options: {
    title: 'Create Webhook Receiver',
    description: `Creates a new webhook receiver record in the webhook_receivers table. ` +
      `This tool validates input data and returns the complete created record. ` +
      `Auto-generated fields (like IDs) will be populated automatically. ` +
      `Accepts a single object or an array of objects (bulk insert in one request); the response is always an array of created records. ` +
      `A delivery writes the payload keys that name fields of the table; filter and multi-reference fields are not written. A file field takes {"content": "<base64 bytes>", "file_name": "...", "content_type": "..."}, and any other value for it fails the delivery (90294, shown in the receiver log).`,
    inputSchema,
  },
  handler: async ({ data, accept }, { authInfo }) => {
    try {
      const result = await makePostgrestRequest({
        ...bulkInsertOptions('/webhook_receivers', data, accept),
        method: 'POST',
        body: data,
        token: authInfo?.token,
        apiBaseUrl: authInfo?.apiBaseUrl,
      })

      return formatSuccessResponse(result.response.data)
    } catch (error: any) {
      return handleToolError(error)
    }
  },
}
