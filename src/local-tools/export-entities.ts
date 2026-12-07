import { z } from 'zod';
import { defineLocalTool } from './types.js';

export default defineLocalTool({
  name: 'export_entities',
  description:
    'Export entities of the host (--host) into one JSON transfer file: their schema (entity and fields, keyed by name) and all their records, for import_entities on another host. ' +
    'Records keep their ids; references to users, roles and modules are written by name, as {"external_id": …}, {"slug": …} and {"module_name": …}; references to other tables keep their ids, and a record reference (attached_to) is <table>:<key>, a user, role or module in it by name. ' +
    'A file field carries its bytes, base64, unless exclude_files. Filter and multi-reference fields carry no value (the values of a multi-reference are the records of its junction), and created_by / updated_by are left to the target. ' +
    'The entity_attachables pairs that touch an exported entity, and the links of an exported attachable entity to exported records, travel too; include_attachments adds the records attached to the exported ones (tasks, files, comments, …). ' +
    'Metadata and system tables (modules, entities, fields, permissions, roles, users, …) and link entities (<entity>_links) are refused; the own entities of the platform (module _core: tasks, files, comments) only with exclude_schema. ' +
    'The export contains only the rows this user can see, and is not a snapshot: writes during the export can make it inconsistent. ' +
    'Returns the path and, per entity, the number of fields and records written.',
  inputSchema: {
    names: z
      .string()
      .min(1)
      .describe(
        'Table names to export, comma-separated (e.g. "accounts,contacts")',
      ),
    exclude_schema: z
      .boolean()
      .optional()
      .describe('Leave out the entity and field definitions: records only'),
    exclude_data: z
      .boolean()
      .optional()
      .describe('Leave out the records: schema only'),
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
    const { runTransfer, exportEntities } = await import('./transfer/index.js');
    return runTransfer(extra, (ctx) => exportEntities(ctx, args));
  },
});
