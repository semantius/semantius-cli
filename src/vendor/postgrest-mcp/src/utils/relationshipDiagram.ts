/**
 * Relationship diagram: a Mermaid entity relationship diagram of selected entities
 * (the given table names, otherwise all entities of the given module slugs) and the
 * entities they reference through reference and parent fields.
 *
 * Used by generate_module_diagram and generate_spec.
 *
 * - The flowchart runs left to right (layout LR) unless layout is TD. A data model is shallow and
 *   broad: TD makes the widest level of entities the width, LR only the depth of the references.
 * - Outgoing references of the selected entities are always drawn; incoming references (fields of
 *   other entities pointing at a selected one) are added unless include_incoming is false. Entities
 *   that are only on the other end of such a reference count as referenced-only.
 * - The audit fields created_by and updated_by (ctype audit) are left out: the platform gives
 *   every entity both, so their two edges to users per entity say nothing about the model.
 * - Selected entities and referenced-only entities get different colors (fill).
 * - The border width and dash pattern follow the entity_type, for both kinds of node.
 * - Every node is one plain line: the entity label, or the table_name with show_table_name.
 * - Edge labels are the relationship_label of the reference/parent field.
 * - Arrows run from the referenced (one) side to the entity holding the field
 *   (many side); a unique reference is drawn as a flat line (1:1).
 * - A rollup is drawn as a dark orange line ending in a circle, the other way round: from the
 *   entity it aggregates to the entity holding the rollup field, since the parent's value
 *   depends on its children, which the reference arrow of its link_field does not show. Its
 *   color is set with linkStyle, by the line's position among all edges (references first).
 *   One line per pair of entities, labelled
 *   rollup, or rollups when several fields aggregate over that pair. A rollup is drawn
 *   when both entities are on the diagram (its child is there through the incoming reference
 *   of its link_field, so include_incoming false leaves the rollups of selected entities out).
 */

import type { AuthInfoLike, Row } from './postgrest.ts'
import { fetchEntitiesByName, fetchFields, fetchIncomingReferences, fetchModuleEntities, findModule } from './postgrest.ts'

export interface RelationshipDiagramParams {
  /** Module slugs whose entities are diagrammed; ignored when table_names is given. */
  module_slugs?: string[]
  /** Entity table names to diagram. */
  table_names?: string[]
  /** Show the table_name on the nodes instead of the entity label (default false). */
  show_table_name?: boolean
  /** Also include entities that reference a selected entity, and those references (default true). */
  include_incoming?: boolean
  /** Direction of the flowchart: LR, left to right (default), or TD, top down. */
  layout?: 'LR' | 'TD'
}

export interface RelationshipDiagram {
  /** The ```mermaid fenced block. */
  mermaid: string
  entityCount: number
  referencedCount: number
  relationshipCount: number
  unlabelledCount: number
  /** Rollup fields drawn (as fewer arrows when several aggregate over one pair of entities). */
  rollupCount: number
}

export const isRelationship = (f: Row) => (f.format === 'reference' || f.format === 'parent') && !!f.reference_table

/** The reference fields the diagram draws: every relationship but the audit fields created_by and updated_by. */
const isDrawn = (f: Row) => isRelationship(f) && f.ctype !== 'audit'

/** The rollup lines' color: dark orange. */
const ROLLUP_COLOR = '#ea580c'

interface RollupDefinition {
  /** `<child entity>.<reference or parent field pointing at the rollup's entity>` */
  link_field: string
}

/** A field's rollup definition, or null for an ordinary field. */
function rollupOf(f: Row): RollupDefinition | null {
  let r = f.rollup
  if (typeof r === 'string') {
    try {
      r = JSON.parse(r)
    } catch {
      return null
    }
  }
  return r && typeof r === 'object' && typeof r.link_field === 'string' && r.link_field.includes('.') ? r : null
}

interface RollupEdge {
  /** The aggregated (child) entity. */
  from: string
  /** The entity holding the rollup fields. */
  to: string
  /** How many rollup fields of `to` aggregate `from`. */
  count: number
}

/** The rollup arrows between the entities on the diagram: one per pair, however many rollups it carries. */
function rollupEdges(fields: Row[], onDiagram: Set<string>): RollupEdge[] {
  const edges = new Map<string, RollupEdge>()
  for (const f of fields) {
    const r = rollupOf(f)
    if (!r) continue
    const child = r.link_field.slice(0, r.link_field.indexOf('.'))
    if (!onDiagram.has(child) || !onDiagram.has(f.table_name)) continue
    const key = `${child} ${f.table_name}`
    const edge: RollupEdge = edges.get(key) ?? { from: child, to: f.table_name, count: 0 }
    edge.count++
    edges.set(key, edge)
  }
  return [...edges.values()]
}

// ---------- diagram ----------

// Words Mermaid treats specially when used as a bare node id.
const RESERVED = new Set(['end', 'graph', 'flowchart', 'subgraph', 'class', 'classdef', 'style', 'click', 'default'])

/** Border style per entity_type; unknown or missing types fall back to unclassified. */
const TYPE_BORDERS: Record<string, string> = {
  operational_workflow: 'stroke-width:3px',
  operational_record: 'stroke-width:1.5px',
  catalog: 'stroke-width:2px,stroke-dasharray:2 2',
  junction: 'stroke-width:1px,stroke-dasharray:5 3',
  computed: 'stroke-width:1.5px,stroke-dasharray:8 3 2 3',
  unclassified: 'stroke-width:1px',
}
const typeClass = (type: unknown) => `t_${typeof type === 'string' && type in TYPE_BORDERS ? type : 'unclassified'}`

const nodeId = (table: string) => (RESERVED.has(table.toLowerCase()) ? `${table}_` : table)
const esc = (s: string) => s.replace(/"/g, '#quot;')
const hasLabel = (f: Row) => typeof f.relationship_label === 'string' && f.relationship_label.trim() !== ''

/** The selected entities: the given table names, otherwise all entities of the given module slugs. */
async function selectEntities(params: RelationshipDiagramParams, authInfo: AuthInfoLike | undefined): Promise<Row[]> {
  const tableNames = (params.table_names ?? []).map((t) => t.trim()).filter(Boolean)
  const moduleSlugs = (params.module_slugs ?? []).map((m) => m.trim()).filter(Boolean)
  if (!tableNames.length && !moduleSlugs.length) throw new Error('Provide at least one of module_slugs or table_names.')

  if (tableNames.length) {
    const found = await fetchEntitiesByName(tableNames, authInfo)
    const missing = tableNames.filter((t) => !found.has(t))
    if (missing.length) throw new Error(`Entities not found: ${missing.join(', ')}`)
    return [...found.values()].sort((a, b) => a.table_name.localeCompare(b.table_name))
  }

  const ids: number[] = []
  for (const slug of moduleSlugs) {
    const m = await findModule(slug, authInfo)
    if (!m) throw new Error(`Module not found: ${slug}`)
    ids.push(m.id)
  }
  return await fetchModuleEntities(ids, authInfo)
}

/**
 * Builds the relationship diagram for the given parameters.
 * Throws when nothing is selected or a table name or module does not exist.
 */
export async function buildRelationshipDiagram(
  params: RelationshipDiagramParams,
  authInfo: AuthInfoLike | undefined,
): Promise<RelationshipDiagram> {
  const entities = await selectEntities(params, authInfo)
  if (!entities.length) throw new Error('No entities found for the selection.')

  const selected = new Set(entities.map((e) => e.table_name as string))
  const selectedFields = await fetchFields([...selected], authInfo)
  const relationships = selectedFields.filter(isDrawn)
  if (params.include_incoming !== false) {
    // Fields of non-selected entities that point at a selected entity.
    relationships.push(...(await fetchIncomingReferences([...selected], authInfo)).filter(isDrawn))
  }
  const referencedNames = [...new Set(relationships.flatMap((f) => [f.reference_table as string, f.table_name as string]))]
    .filter((t) => !selected.has(t))
  const referenced = await fetchEntitiesByName(referencedNames, authInfo)

  // A referenced-only entity may hold a rollup over a selected one (orders over a selected order_details).
  const rollups = rollupEdges(
    [...selectedFields, ...await fetchFields(referencedNames, authInfo)],
    new Set([...selected, ...referencedNames]),
  )

  const label = (e: Row | undefined, table: string) =>
    esc(params.show_table_name === true ? table : e?.plural_label || e?.singular_label || table)

  const lines: string[] = [
    '```mermaid',
    `flowchart ${params.layout ?? 'LR'}`,
    // Fill, border color and text color: selected vs referenced-only.
    '  classDef module fill:#dbeafe,stroke:#1d4ed8,color:#1e3a8a;',
    '  classDef external fill:#d4f4dd,stroke:#27ae60,color:#1a4d2e;',
    // Border width and dash pattern: entity_type (same for selected and referenced-only).
    ...Object.entries(TYPE_BORDERS).map(([type, border]) => `  classDef ${typeClass(type)} ${border};`),
  ]
  const classes: string[] = []
  const addClasses = (table: string, e: Row | undefined, fill: 'module' | 'external') => {
    classes.push(`  class ${nodeId(table)} ${fill};`)
    classes.push(`  class ${nodeId(table)} ${typeClass(e?.entity_type)};`)
  }

  for (const e of entities) {
    lines.push(`  ${nodeId(e.table_name)}["${label(e, e.table_name)}"]`)
    addClasses(e.table_name, e, 'module')
  }
  for (const name of referencedNames.sort()) {
    const e = referenced.get(name)
    lines.push(`  ${nodeId(name)}["${label(e, name)}"]`)
    addClasses(name, e, 'external')
  }

  for (const f of relationships) {
    const from = nodeId(f.reference_table) // referenced (one) side
    const to = nodeId(f.table_name) // entity holding the field (many side)
    const connector = f.unique_value ? '---' : '-->'
    lines.push(hasLabel(f)
      ? `  ${from} ${connector}|"${esc(f.relationship_label.trim())}"| ${to}`
      : `  ${from} ${connector} ${to}`)
  }
  for (const r of rollups) {
    lines.push(`  ${nodeId(r.from)} --o|"${r.count > 1 ? 'rollups' : 'rollup'}"| ${nodeId(r.to)}`)
  }
  if (rollups.length) {
    // linkStyle counts every edge in the order written: the rollups follow the relationships.
    // No trailing ';': Mermaid reads '#ea580c;' as an HTML entity code and fails to parse.
    // It strips that ';' itself only on lines starting with 'style' or 'classDef', not 'linkStyle'.
    const indexes = rollups.map((_, i) => relationships.length + i)
    lines.push(`  linkStyle ${indexes.join(',')} stroke:${ROLLUP_COLOR}`)
  }
  lines.push(...classes, '```')

  return {
    mermaid: lines.join('\n'),
    entityCount: entities.length,
    referencedCount: referencedNames.length,
    relationshipCount: relationships.length,
    unlabelledCount: relationships.filter((f) => !hasLabel(f)).length,
    rollupCount: rollups.reduce((n, r) => n + r.count, 0),
  }
}
