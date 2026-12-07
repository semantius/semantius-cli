import { z } from 'zod';
import { defineLocalTool } from './types.js';

export default defineLocalTool({
  name: 'export_module',
  description:
    'Export a module of the host (--host) into one JSON transfer file, for import_module on another host: the module, its permissions and permission_hierarchy, its roles and role_permissions (keyed by permission name and role slug, never by host id), then its entities with their fields and records, as export_entities writes them. ' +
    "The hierarchy rows that link the module to other modules' permissions are included; those permissions must exist where the file is imported. " +
    'The link entities the platform keeps for attachable entities (<entity>_links) are not exported as entities; their links travel with the records. include_attachments adds the records attached to the records of the module (tasks, files, comments, …), file bytes are included unless exclude_files. ' +
    'This is the backup of a module: it cannot bring back created_by / updated_by / updated_at, users and their roles (matched by external_id on import), API keys, webhooks or audit logs. ' +
    'The export contains only the rows this user can see, and is not a snapshot: writes during the export can make it inconsistent; without admin, entities of the module the user may not view are missing, and the result carries a warning. ' +
    'Returns the path and, per entity, the number of fields and records written.',
  inputSchema: {
    name: z.string().min(1).describe('The module_name of the module to export'),
    exclude_data: z
      .boolean()
      .optional()
      .describe('Leave out the records: schema and access control only'),
    include_attachments: z
      .boolean()
      .optional()
      .describe(
        'Also export the records attached to the exported ones (tasks, files, comments, and attachable entities of other modules), their own attachments, and their links to exported records. A record is taken when its parent is an exported record; one only linked to them is left out and counted in attachments_skipped. On import, a key the target already holds attached elsewhere stops the import before anything is written',
      ),
    exclude_files: z
      .boolean()
      .optional()
      .describe(
        'Leave out the file fields: their bytes travel base64 by default. An import then leaves the files on the target as they are',
      ),
    path: z
      .string()
      .min(1)
      .describe(
        'Output file path (absolute or relative to cwd); replaced if it exists',
      ),
  },
  async handler(args, extra) {
    const { runTransfer, exportModule } = await import('./transfer/index.js');
    return runTransfer(extra, (ctx) => exportModule(ctx, args));
  },
});
