import { z } from 'zod';
import { defineLocalTool } from './types.js';

export default defineLocalTool({
  name: 'download_file',
  description:
    'Download files of the host (--host) to the local disk: a file field of a record (record and field), or every file of an attachable entity (files by default) attached or linked to the record, into a folder. ' +
    'The bytes are streamed to <path>.part, checked against the sha256 the host names, and only then renamed into place. ' +
    'In a folder, a file takes the name the host gives it (its file_name), made safe for every OS and unique. ' +
    'Returns, per file, the path written, the record, field, file_name, size and sha256.',
  inputSchema: {
    record: z
      .string()
      .min(1)
      .describe(
        'The record, <table>:<key> (orders:42, files:file_01h…): the one whose field is read, or the one the files are attached to',
      ),
    field: z
      .string()
      .min(1)
      .optional()
      .describe(
        'A file field of the record: download that file. Without it, every file attached or linked to the record is downloaded',
      ),
    attachable: z
      .string()
      .min(1)
      .optional()
      .describe(
        'The attachable entity whose files are downloaded, when no field is given (default files)',
      ),
    path: z
      .string()
      .min(1)
      .describe(
        'Where to write: a file, or a folder (one that exists, or a path ending in / ) where the files keep their names. Without field, always a folder',
      ),
    overwrite: z
      .boolean()
      .optional()
      .describe('Replace a file that exists (default: refuse)'),
  },
  async handler(args, extra) {
    const { runTransfer } = await import('./transfer/index.js');
    const { downloadFile } = await import('./files/index.js');
    return runTransfer(extra, (ctx) => downloadFile(ctx, args));
  },
});
