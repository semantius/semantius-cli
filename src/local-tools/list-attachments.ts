import { z } from 'zod';
import { defineLocalTool } from './types.js';

export default defineLocalTool({
  name: 'list_attachments',
  description:
    'List what is attached to a record of the host (--host): per attachable entity switched on for its entity (tasks, files, comments, and those of the model), the records attached to it (is_parent true) or linked to it (false), with their fields and file metadata. ' +
    'Returns the record, the attachable entities looked at, and the records found by entity.',
  inputSchema: {
    record: z
      .string()
      .min(1)
      .describe('The record, <table>:<key> (orders:42, tickets:TKT-0007)'),
    attachables: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Only these attachable entities, comma-separated (e.g. "tasks,comments")',
      ),
  },
  async handler(args, extra) {
    const { runTransfer } = await import('./transfer/index.js');
    const { listAttachments } = await import('./files/index.js');
    return runTransfer(extra, (ctx) => listAttachments(ctx, args));
  },
});
