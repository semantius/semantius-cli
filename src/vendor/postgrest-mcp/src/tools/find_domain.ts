/**
 * Find Domain tool — asks the Semantius domain finder which business domains
 * a request is about, as the calling user.
 */

import { z } from 'zod/v4'
import type { Tool } from '../../types.ts'
import { handleToolError } from '../utils/errorHandler.ts'
import { getSemantiusOrg } from '../utils/semantiusOrg.ts'

const inputSchema = {
  prompt: z.string().trim().min(1).max(4000).describe("What the user wants to build or manage, in the user's own words"),
}

export const findDomainTool: Tool<typeof inputSchema, undefined> = {
  name: 'findDomain',
  options: {
    title: 'Find Domain',
    description:
      'Finds the business domains (CRM, ITSM, HCM, ...) a request is about. ' +
      'Returns `match`, `matchPercent` and `domains`, the most likely first, each with `domainId`, `domainTitle`, `percent` and `domain`: ' +
      'its features with their entities, products, notes and related domains. A request that combines domains returns each of them. ' +
      'Without a match, `match` is false and `domains` is empty.',
    inputSchema,
  },
  handler: async ({ prompt }, { authInfo, request }) => {
    try {
      const org = getSemantiusOrg(request)
      if (!org) throw new Error('could not determine organization slug from request')

      const response = await fetch(`https://${org}.semantius.cloud/api/domainfinder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authInfo?.token}` },
        body: JSON.stringify({ prompt }),
      })
      // Passed on as sent, without indentation: an answer can hold several large domain files.
      const text = await response.text()
      if (!response.ok) throw new Error(`upstream ${response.status}: ${text}`)
      return { content: [{ type: 'text' as const, text }] }
    } catch (error: any) {
      return handleToolError({ message: `FindDomain: ${error?.message ?? 'Request failed'}` })
    }
  },
}
