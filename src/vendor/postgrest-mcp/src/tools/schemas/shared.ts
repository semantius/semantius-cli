/**
 * Description text that several tools share, kept in one place so a change is
 * made once.
 */

/** The columns `*` leaves out; shared by the read_* tools and postgrestRequest. */
export const COMPUTED_COLUMNS =
  'Computed columns are read-only, never part of * and must be selected by name: the composed labels _label and <fk>_label (one per reference or parent field, created_by_label and updated_by_label among them), ' +
  'attached_to_label, <field>_get (the values of a multi-reference), <field>_url (a signed download path of a file field) and filter fields (booleans; filter by them only with <field>=eq.true).'

/** What a `select` reaches beyond `*`; shared by the read_* tools. */
export const SELECT_NOTE =
  'Supports nested resources and related data using PostgREST embedded resource syntax. ' +
  'Embedding users needs a hint such as users!created_by(display_name), since every table references users more than once (created_by, updated_by); without one PostgREST answers PGRST201. ' +
  COMPUTED_COLUMNS

/** How the `<field>_set` write column of a multi-reference behaves; shared by the schemas that expose one. */
export const SET_COLUMN_RULES =
  'The array replaces the whole set: a value left out is removed, and a concurrent write of the set loses one of the two changes, so to add or remove a single value write the junction directly instead. ' +
  'null leaves the set unchanged and [] removes every value. The response shows the values from before the write. ' +
  'The junction\'s own permissions and rules apply, and a value the caller may not remove fails the write (91106).'
