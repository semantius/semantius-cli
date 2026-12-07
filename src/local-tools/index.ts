/**
 * Registry for the built-in "utils" MCP server.
 *
 * Adding a tool: create a module next to this one that default-exports
 * defineLocalTool({...}) and add it to the localTools array.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { version as VERSION } from '../../package.json' with { type: 'json' };
import downloadFile from './download-file.js';
import exportEntities from './export-entities.js';
import exportModule from './export-module.js';
import generateModuleSchema from './generate-module-schema.js';
import getCsvSchema from './get-csvschema.js';
import importEntities from './import-entities.js';
import importModule from './import-module.js';
import listAttachments from './list-attachments.js';
import type { LocalTool } from './types.js';
import uploadFile from './upload-file.js';

export const UTILS_INSTRUCTIONS =
  "Built-in utility tools bundled with the semantius CLI. get_csvschema and generate_module_schema work locally and make no request to a host; export_entities, export_module, import_entities and import_module move entities and modules between hosts through the host's PostgREST (--host picks the host), file bytes and attachments included; upload_file, download_file and list_attachments move files between the local disk and the file fields of records, and list what is attached to a record. File paths are resolved relative to the current working directory.";

export const localTools: LocalTool[] = [
  getCsvSchema,
  exportEntities,
  exportModule,
  importEntities,
  importModule,
  generateModuleSchema,
  uploadFile,
  downloadFile,
  listAttachments,
];

export function createUtilsServer(): McpServer {
  const server = new McpServer(
    { name: 'utils', version: VERSION },
    { instructions: UTILS_INSTRUCTIONS },
  );
  for (const tool of localTools) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.inputSchema },
      tool.handler,
    );
  }
  return server;
}
