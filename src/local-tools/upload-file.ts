import { z } from 'zod';
import { defineLocalTool } from './types.js';

export default defineLocalTool({
  name: 'upload_file',
  description:
    'Upload a local file to the host (--host): into a file field of a record (record and field), or as a new record of an attachable entity (files by default) attached to the record. ' +
    'The bytes travel base64 in one request, as the platform takes a file; the MIME type comes from the file name unless content_type is given. ' +
    'The size and sha256 the host stores are checked against the local file. ' +
    'Returns the record written (<table>:<key>), the field, file_name, content_type, size and sha256.',
  inputSchema: {
    path: z
      .string()
      .min(1)
      .describe('The local file (absolute or relative to cwd)'),
    record: z
      .string()
      .min(1)
      .describe(
        'The record, <table>:<key> (orders:42, tickets:TKT-0007): the one whose field is written, or the one the new record is attached to',
      ),
    field: z
      .string()
      .min(1)
      .optional()
      .describe(
        'A file field of the record: write the file there. Without it, a new record of `attachable` is created, attached to the record',
      ),
    attachable: z
      .string()
      .min(1)
      .optional()
      .describe(
        "The attachable entity of the new record, when no field is given (default files); it must have one file field and be switched on for the record's entity",
      ),
    file_name: z
      .string()
      .min(1)
      .optional()
      .describe("The stored file_name (default: the local file's name)"),
    content_type: z
      .string()
      .min(1)
      .optional()
      .describe('The stored content_type (default: from the file name)'),
    name: z
      .string()
      .min(1)
      .optional()
      .describe('The label of a new record (default: the file name)'),
  },
  async handler(args, extra) {
    const { runTransfer } = await import('./transfer/index.js');
    const { uploadFile } = await import('./files/index.js');
    return runTransfer(extra, (ctx) => uploadFile(ctx, args));
  },
});
