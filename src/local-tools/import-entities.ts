import { z } from 'zod';
import { defineLocalTool } from './types.js';

export default defineLocalTool({
  name: 'import_entities',
  description:
    'Import the entities of a transfer file (from export_entities or export_module) into the host (--host) as an upsert: entities and fields are created or updated by name, records are upserted by id and overwrite any target row with the same id. ' +
    'Every step reads the target first and writes only what differs, so a re-run resumes a failed import and a re-import of unchanged data writes nothing. ' +
    'From a module file only the entities are imported, and their module must exist on the host. ' +
    "References to users, roles and modules are matched by the user's external_id, the role's slug and the module's module_name; an unknown one is an error. The target needs the fix_id_sequence RPC (0.5.0-beta1 databases lack it until rebuilt), which also moves a Typed Number's counter past the imported keys. " +
    'A file field is compared by its sha256 and metadata: an unchanged file is not sent again. The entity_attachables pairs of the file are added (never removed) before any record; links of attachable records are inserted when missing. ' +
    'A record attached elsewhere on the target under a key the file uses (a counter key such as TASK-7) stops the import before anything is written. ' +
    "Nothing is deleted, and there is no transaction across requests. Validation rules and select_rule are written before the records, so every record must pass today's rules: a failing row stops the import with the rule's error. " +
    "Rollup and computed columns are calculated by the target, never written from the file, and a rollup's child entity must be in the file or already on the target. " +
    'Records of an is_a or has_a entity are inserted when new and patched when changed, since the platform refuses an upsert on one; a subtype record is written at its own table, an extension after the base record it attaches to. ' +
    'With check, nothing is written: the records are checked against the catalog (tables, columns, keys with their prefix and digits, required fields, enum values, file values, the records, users, roles and modules a reference or record reference names, attachment keys the target holds elsewhere) and the definitions (names the platform reserves, a reference whose table changes) and every problem is listed in one answer. The check does not evaluate validation rules. ' +
    'A file written by hand may name a record of an entity with a Typed Id key <prefix>_sr<n> (cand_sr1), in its id and in the references to it: the import writes the Typed Id <prefix>_0sr<n> padded with x to 26 characters.',
  inputSchema: {
    path: z
      .string()
      .min(1)
      .describe('Transfer file path (absolute or relative to cwd)'),
    check: z
      .boolean()
      .optional()
      .describe(
        'Check the records and write nothing: every problem is listed in one answer, and the call fails when there is one',
      ),
  },
  async handler(args, extra) {
    const { runTransfer, importTransfer } = await import('./transfer/index.js');
    return runTransfer(extra, (ctx) => importTransfer(ctx, args, 'entities'));
  },
});
