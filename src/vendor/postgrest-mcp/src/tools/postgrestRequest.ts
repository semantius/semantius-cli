import type { Tool } from '../../types.ts'
import { z } from 'zod/v4'
import { makePostgrestRequest } from '../utils/postgrest.ts'
import { handleToolError } from '../utils/errorHandler.ts'
import { COMPUTED_COLUMNS } from './schemas/shared.ts'

const inputSchema = {
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).describe('HTTP method'),
  path: z.string().describe('PostgREST API path (e.g., /modules, /entities?table_name=eq.orders, /rpc/list_api_keys)'),
  body: z
    .union([
      z.record(z.string(), z.unknown()),
      z.array(z.record(z.string(), z.unknown())),
    ])
    .optional()
    .describe('Request body for POST/PUT/PATCH requests. Either one object or an array of objects (bulk insert). With an array, PostgREST requires every item to have the same keys unless the path adds ?columns=col1,col2 (then omitted keys become NULL). A heterogeneous array without ?columns fails with the misleading error PGRST102 Empty or invalid json; make the keys uniform. For bulk writes prefer the typed create_*/update_*/delete_* tools, which handle this for you.'),
  accept: z
    .string()
    .optional()
    .describe('Accept header value (e.g., application/vnd.pgrst.object+json to return a single object, text/csv for CSV export). Do not use application/vnd.pgrst.object+json with an array body.'),
}

export const postgrestRequestTool: Tool<typeof inputSchema, undefined> = {
  name: 'postgrestRequest',
  options: {
    title: 'Call PostgREST API',
    description: 'Performs a raw HTTP request against the PostgREST API. Use only for queries or filter-based mutations the typed CRUD tools cannot express; the typed tools already support arrays for bulk create/update/delete. Always sends Prefer: return=representation, so on an entity without a select_rule an insert or upsert needs the view_permission as well as the edit_permission (42501 otherwise); an UPDATE or DELETE of rows the caller may not read changes nothing and returns []. On is_a and has_a entities PUT and on_conflict upserts fail with 42P10: insert, then PATCH. The audit fields updated_at, updated_by, created_at and created_by are recorded by the database: treat them as read-only in bodies (only created_at may be sent on an insert, to keep an imported date). Embedding users needs a hint, since every table references users more than once (PGRST201 otherwise): select=*,users!created_by(display_name), or select=*,created_by_label without embedding. ' +
      `${COMPUTED_COLUMNS} A multi-reference is written as <field>_set, an array that replaces the whole set (null = unchanged, [] = none). ` +
      'Only these RPCs exist under /rpc (anything else answers 404, PGRST202): get_userinfo, get_schema, generate_api_key, list_api_keys, delete_api_key, fix_id_sequence, get_file_url, get_file, get_file_content, my_tasks, evaluate_json_logic, get_record_by_id (p_entity_name, p_id as text), has_permission, is_raci_actor, has_consultation, get_module_cubes, get_user_cubes, queue_read, queue_pop, queue_archive, queue_delete and record_ref_canonical. ' +
      'Files: write a file field as {"<field>": {"content": "<base64 bytes>", "file_name": "...", "content_type": "..."}} (on files the field itself is named content); leave the field out of a PATCH to keep the file, and send {} to remove it; any other value without content is refused (90294). For a download link, call GET /rpc/get_file_url?entity=<table>&id=<id>&field=<field>&expires_in=<seconds, up to 86400> and put getCurrentUser\'s files_baseurl in front of the path it returns (null: no file or no access); prefer it to <field>_url, whose path is valid for only 5 to 15 minutes. get_file_content returns the raw bytes, which this tool reads as text, so use it for small text files only. ' +
      'Attachments (tasks, files, comments): 1. Let an attachable attach to an entity (admin): POST /entity_attachables {"target": "orders", "attachable": "tasks"}. 2. Attach on create: POST /tasks {"title": "...", "attached_to": "orders:42"} (a record reference <table>:<key>, fixed once written; needs public:write, which every user holds, and view access to the record for tasks and comments, edit access for files; 91019 when the attachable is not enabled for that entity, 91018 when the record is missing or hidden). 3. Attach an existing record to more records: POST /tasks_links {"tasks_id": "TASK-1", "attached_to": "orders:43"}. 4. List the records attached to a record: GET /tasks_links?attached_to=eq.orders:42&select=is_parent,tasks(id,title,status,assigned_user_label); write the reference in its canonical spelling (GET /rpc/record_ref_canonical?p_ref=orders:042 returns it), since another spelling silently matches nothing. 5. Assign: PATCH /tasks?id=eq.TASK-1 {"assigned_user": 7} or {"assigned_role": 3} (a member of the task\'s role may only claim it, 90279). 6. The caller\'s open tasks: GET /rpc/my_tasks.',
    inputSchema,
  },
  handler: async ({ method, path, body, accept }, { authInfo }) => {
    try {
      const result = await makePostgrestRequest({
        path,
        method,
        body,
        token: authInfo?.token,
        apiBaseUrl: authInfo?.apiBaseUrl,
        additionalHeaders: accept ? { accept } : undefined,
      })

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
      return handleToolError(error)
    }
  },
}
