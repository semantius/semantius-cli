import type { Tool } from '../../types.ts'
import { makePostgrestRequest } from '../utils/postgrest.ts'
import { getEnv } from '../utils/env.ts'
import { getSemantiusOrg } from '../utils/semantiusOrg.ts'

const inputSchema = {}

export const getCurrentUserTool: Tool<typeof inputSchema, undefined> = {
  name: 'getCurrentUser',
  options: {
    title: 'Get Current User',
    description: 'Retrieves comprehensive profile information for the authenticated user (also creates the user record on first call and updates last_seen), including email, roles, permissions, accessible modules, and user metadata. On success the response data also includes api_baseurl (service origin for hook endpoints: append /hook/{webhook_receiver_id}; null if unresolvable), semantius_org (organization slug from the request hostname, or null), ui_baseurl (https://{semantius_org}.semantius.app, or null when the org is unknown) and files_baseurl (the base of file download links: a link is files_baseurl followed by the path GET /rpc/get_file_url?entity=<table>&id=<id>&field=<file field>&expires_in=<seconds, up to 86400> returns; it opens without a login until it expires, on a self-hosted PostgREST only once its anonymous role is granted semantius_anonymous; null when this deployment has no link base). A disabled user is refused with hint code 90013 on this and every other request; 90006 means the user has no user record yet.',
    inputSchema,
  },
  handler: async (_, { authInfo, request }) => {
    try {
      const result = await makePostgrestRequest({
        path: '/rpc/get_userinfo',
        method: 'POST',
        body: '{}',
        token: authInfo?.token,
        apiBaseUrl: authInfo?.apiBaseUrl,
      })

      // Derive the service base URL so callers can invoke hook endpoints
      // via api_baseurl + "/hook/:id"
      const supabaseUrl = getEnv('SUPABASE_URL')
      const basePath = supabaseUrl ? '/functions/v1/postgrest-mcp' : ''
      const apiBaseUrl = request?.url
        ? `${new URL(request.url).origin}${basePath}`
        : null

      if (result.response?.status >= 200 && result.response?.status < 300) {
        const semantiusOrg = getSemantiusOrg(request)
        result.response.data.api_baseurl = apiBaseUrl
        result.response.data.semantius_org = semantiusOrg
        result.response.data.ui_baseurl = semantiusOrg
          ? `https://${semantiusOrg}.semantius.app`
          : null
        // get_file_url returns a relative /rpc/get_file?... path. A self-hosted PostgREST
        // (API_BASE_URL, as index.ts resolves it) serves it from its own base; the cloud
        // serves it at https://<org>.semantius.cloud/files, since Neon's Data API refuses a
        // request without a token (semantius-auth file-proxy.ts). Supabase's gateway wants
        // an apikey header a plain link cannot carry, so it gets none.
        result.response.data.files_baseurl = supabaseUrl
          ? null
          : getEnv('API_BASE_URL')
            ? authInfo?.apiBaseUrl?.replace(/\/+$/, '') ?? null
            : semantiusOrg
              ? `https://${semantiusOrg}.semantius.cloud/files`
              : null
      }

      

      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(result, null, 2),
          },
        ],
      }
    }
    catch (error: any) {
      console.error('getCurrentUser failed:', error)
      return {
        content: [
          {
            type: 'text' as const,
            text: `Error: ${error.message || 'Request failed'}`,
          },
        ],
        isError: true,
      }
    }
  },
}
