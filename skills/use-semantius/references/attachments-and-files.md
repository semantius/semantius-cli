# Attachments and files

How a record keeps files, tasks and comments: a file field for the file that belongs to the record itself, and the platform's attachable entities `tasks`, `files` and `comments` for what comes with a record in any number. This file decides which entity of a build gets which, switches them on, and covers the records, the uploads and the downloads.

## Contents

- [Field or attachment](#field-or-attachment)
- [Which entities get tasks, files and comments](#which-entities-get-tasks-files-and-comments)
- [The platform's tasks, files and comments](#the-platforms-tasks-files-and-comments)
- [Switching attachments on](#switching-attachments-on)
- [Records](#records): record references, the parent and the access it gives, creating and listing what is attached, `my_tasks`
- [File fields](#file-fields): writing, reading, downloading, limits
- [The CLI's file tools](#the-clis-file-tools)
- [A module's own attachable entity](#a-modules-own-attachable-entity)

## Field or attachment

A file is kept in one of two ways. Decide per file the record needs, from what the file is to the record:

| The file | Keep it as | Examples |
|---|---|---|
| Is part of the record itself: one file with a fixed role, which the record names | A field of format `file` on the entity, one field per role | the signed PDF of a contract (`signed_contract`), the receipt of an expense, a candidate's resume, a product's photo |
| Comes with the record in any number, with no fixed role | File attachments: the platform's `files`, switched on for the entity | the emails and photos sent in with a complaint, the documents collected for a case |

An entity may have both: a contract has its signed PDF as a field and its correspondence as attachments. Salesforce keeps every file as an attachment; ServiceNow and Dataverse offer both, a file field for the one file a record names and an attachment list for the rest.

## Which entities get tasks, files and comments

The platform's three attachable entities are switched on per entity of the build, in the same `create_entity` call (`attachables_set`). Decide each entity by these tests:

| Attachable | The entity gets it when its records | It does not get it when |
|---|---|---|
| `files` | Are records people collect documents, emails or photos for | Its files each have a fixed role: those are file fields |
| `comments` | Are discussed by people over the record's life: a case, a contract under negotiation, a request, a candidate | Nobody discusses a record: it is set once and read |
| `tasks` | Lead to something a person or a role has to do or decide: a contract to renew, a customer to call back, an asset to service, a request that waits for its approval. Always on an entity whose records a kind of `tasks` belongs to | One person works the record itself from start to end, and no part of that work is handed to anyone else |

**None of the three goes on:**

- a junction, a `catalog` entity (lookup data such as currencies or categories) or a `computed` entity: `call-file.ts` refuses `attachables_set` on these classes;
- a `parent` child shown on its parent's page (an order line): attach to the parent;
- records a system writes and nobody works: logs, readings, records an integration fills.

| Entity | `attachables_set` |
|---|---|
| `contracts` | `["tasks", "files", "comments"]` |
| `customers` | `["tasks", "files", "comments"]` |
| `complaints` (each worked by one person) | `["files", "comments"]` |
| `assets` | `["tasks", "files"]` |
| `order_lines` (shown on the order's page) | none |
| `currencies` (catalog) | none |

The entity list a build confirms shows each entity's attachments (`build-module.md` → "Confirm the entity list").

## The platform's tasks, files and comments

They belong to the platform's `_core` module and are switched on, never recreated:

| Entity | Key | Fields people write | Notes |
|---|---|---|---|
| `tasks` | Typed Number `TASK-1` | `title` (label), `description`, `status` (`10` Open, the default; `30` In progress; `50` Done; `90` Canceled), `priority` (`10` Low; `30` Normal, the default; `50` High), `due_at`, `snoozed_until`, `assigned_user`, `assigned_role` | `completed_at` is set by the database. A task without an assignee waits in its role's queue; a member of that role who is neither its assignee nor its creator may only claim it (`90279`) |
| `files` | Typed Id `file_…` | `name` (label), `content` (a file field) | `size` is set by the database |
| `comments` | Typed Id `comment_…` | `body` (`markdown`) | The label is the start of the body. A comment's author edits it with only the view permission on its parent; a comment without a parent is a personal note |

**Whether a new entity is a task** is decided by what its records are for, not by its name: `SKILL.md` → "What someone must act on is a task".

**A new entity that means one of them is a match.** `entity-match-checker.ts` flags a new entity that the words for tasks, files or comments name (a to-do, an action item, a document, a note), or whose name ends in a word for tasks, as a "platform entity" match, settled like any match (`SKILL.md` → "Before any new entity"):

1. **Use the platform's (recommended for files and comments, and for tasks that need nothing of their own):** no new entity; switch the platform's on for the entities whose records they belong to.
2. **A kind of it, with a list and fields of its own (recommended for tasks that need something of their own):** an `is_a` subtype of the platform's entity (`entity-families.md`), such as a contract document with a signed date and its signer under `files`. The records of a kind of `tasks` are tasks: they are assigned, claimed and completed as tasks are, and stand in the assignee's `my_tasks`. The kind is read with the module's `<slug>:read` and written with `public:write` (`rbac.md` → "Choosing an entity's permissions"). Its `status` says whether a task is open or done; a result (approved, rejected) or a stage of its own is a field of the kind. A subtype of `tasks` takes a Typed Number prefix of its own (`BUG`; `data-modeling.md` → "Choosing the key type"). Its records belong to the records they are made for (a contract document to its contract), of an entity of the module, which switches the platform's entity on, or of one the build reuses that has it switched on already. One kind may serve several entities (an inspection of a vehicle or of a building): each of them switches the platform's on. Each record names one record in `attached_to`, as the platform's do, and the subtype takes no `reference` or `parent` field to those entities. A relationship field to another entity stays, as on any entity: it relates a record and gives it no access ("Records").
3. **A separate entity,** only when the user chooses it, with a name that states its concept in full. Its records are no tasks, files or comments of the platform: those of a separate entity for tasks stand in nobody's `my_tasks`.

## Switching attachments on

`attachables_set` on the entity lists the attachable entities switched on for its records. It goes in `create_entity`, and later in `update_entity`, where it replaces the whole list: send every attachable the entity keeps.

```json
{"data": [{"table_name": "contracts", "module_id": 7, "entity_type": "operational_workflow", "view_permission": "clm:read", "edit_permission": "clm:manage", "attachables_set": ["tasks", "files", "comments"]}]}
```

- **Writing it needs `admin`.** `call-file.ts` refuses a name that is not an attachable entity of the host (`91019` when it reaches a record), and an entity of the classes above.
- **In a family:** a `has_a` extension takes none (`91011`): switch them on at its base. The base's admit the records of its `is_a` subtypes, so a subtype gets its own only when its kind alone needs them.
- **It is read back** as `attachables_get` on the entity (`read_entity` with `select=table_name,attachables_get`), and `get_schema` lists `attachables` on every entity. `module-rbac-setup.ts --slug` reports each entity's attachments.
- **Nothing else is granted.** A record attached to a parent is read by whoever reads the parent, and changed by whoever may edit the parent, by its creator, by an assignee it names, and by holders of `<attachable>:manage_all`. A record without a parent is its creator's and its assignees', and is read with `<attachable>:view_all` too. Every user holds `public:write`, the edit permission of the three; the Administrator role holds their `view_all` and `manage_all`. Attaching needs to see the target for tasks and comments, and to edit it for files (`91020`).
- **Deleting a record deletes what is attached to it as its parent** (the three cascade), and removes the attachments that only name it.

## Records

**A record reference** names one record of any entity: `<table>:<key>`, such as `contracts:42`, `tasks:TASK-7` or `files:file_01h2x…`. The platform stores and compares it as text in its canonical spelling: the current table name of the record's most specific entity (an `is_a` record by its subtype) and the key as its type prints it (`users:42`, never `users:042`). `POST /rpc/record_ref_canonical` with `{"p_ref": "<reference>"}` returns that spelling.

- **A record of an attachable entity has an optional parent** in `attached_to`, set when it is inserted (`""` for none) and never changed (`91025`): delete the record and attach a new one. An `is_a` record of one (a subtype of `tasks`) takes `attached_to` in its own insert, with its other fields (`entity-families.md` → "Writing").
- **The parent decides who sees and changes the record** ("Switching attachments on" → "Nothing else is granted"). A record without one is only its creator's, its assignees' and the holders of `<attachable>:view_all`, whatever other permission a reader holds. A `reference` or `parent` field grants nothing, so a record that belongs to a record names it in `attached_to`, and an attachable entity, or a kind of one, takes no relationship field to an entity it attaches to: `call-file.ts` refuses such a field on `create_field`. A kind of one always belongs to records of an entity that switches it on, of its module or of another module the module relates to: `call-file.ts` refuses the kind on `create_entity` when no entity, in the same call or on the host, switches it on, and the module's verification run (`module-rbac-setup.ts`) ends `Not verified` when no entity of the module, nor one it relates to, switches it on, or when the kind has a relationship field to one that does.

  ```bash
  semantius call crud postgrestRequest '{"method":"POST","path":"/tasks","body":{"title":"Prepare the renewal","attached_to":"contracts:42","assigned_user":1003,"due_at":"2026-12-20T17:00:00Z","priority":"50"}}'
  semantius call crud postgrestRequest '{"method":"POST","path":"/comments","body":{"body":"The customer **accepted** the new terms.","attached_to":"contracts:42"}}'
  ```

- **What is attached to a record**, whatever its entity: `semantius call utils/list_attachments '{"record":"contracts:42"}'`, or per attachable entity `GET /tasks_links?attached_to=eq.contracts:42&select=tasks_id,is_parent`, then the records by those keys. `is_parent` is true for the record's parent.
- **Attach a record to a further record:** `POST /tasks_links {"tasks_id": "TASK-7", "attached_to": "orders:15"}`. The database writes the parent's row itself (`91027`, `91028`), and adding or removing a row needs the right to change the attached record (`91023`).
- **The caller's open tasks:** `POST /rpc/my_tasks` returns the tasks below status `50` that are assigned to the caller, or that have no assignee and wait in the queue of one of the caller's roles, leaving out those snoozed until later, by due date, then priority.
- **`attached_to_label`** names the parent in words; select it by name.
- **Sample data attaches tasks, comments and files to the records it seeds** (`seed-data.md` → "Tasks, comments and files").

## File fields

A field of format `file` holds one file. Its column holds the file's metadata; the bytes are stored apart from the record, in `<table>_blobs`.

- **Writing.** Send an object with the bytes in `content`, base64-encoded, and the names a download uses: `{"signed_contract": {"content": "<base64>", "file_name": "msa-acme.pdf", "content_type": "application/pdf"}}`. From the disk, `upload_file` does this and checks the size and the sha256 the host stores (below).
  - `{}`, `[]`, `null` and `""` mean "no file" and delete the stored one.
  - Sending back the metadata the record holds keeps the file. Any other value without `content` is refused (`90294`), so changing only the file name sends `content` again. `content` that is not base64 is refused (`22023`).
- **Reading.** The record's field holds `file_name`, `content_type`, `size`, `sha256`, and the `entity`, `id` and `field` that `get_file_url` takes, never the bytes.
  - `<field>_url`, named in `select`, is a signed download URL, valid 5 to 15 minutes.
  - `POST /rpc/get_file_url` with `entity`, `id`, `field` and `expires_in` (1 second to 24 hours; 3600 by default) returns a relative URL: put `files_baseurl` from `getCurrentUser` before it (it is `null` when the host cannot be determined: download with `download_file` then). It returns `null` when the caller may not read the record or the field holds no file.
  - `get_file_content` returns the bytes to a signed-in caller; `download_file` writes them to the disk. `postgrestRequest` cannot download a file: it reads the answer as text.
  - No record, a record the caller cannot see and no file all answer `90295` (HTTP 404).
- **Limits.** A file field takes no `default_value` (`90294`), no rule computes it (`90293`), and its format never changes (`90290`). An entity with file fields cannot become unmanaged (`90296`), and neither the entity nor a file field is renamed while files are stored (`90299`). Deleting a file field deletes its files. A file larger than the host accepts in one request is refused (`413`).

## The CLI's file tools

They move files between the disk and the host, which `postgrestRequest` cannot. A record is `<table>:<key>`.

| Tool | Parameters | What it does |
|---|---|---|
| `upload_file` | `path`, `record`; `field`, or `attachable` (default `files`) and `name`; `file_name`, `content_type` | With `field`: writes the file into that file field of the record. Without: creates a record of the attachable entity attached to the record (`91019` when that entity is not switched on), named `name` or the file's name. Returns the record written, the size and the sha256, checked against the host |
| `download_file` | `record`, `path`; `field`, or `attachable` (default `files`); `overwrite` | With `field`: writes that file to `path`, or into the folder `path` names. Without: every file attached to the record, as its parent or as a further record, into the folder. Writes `<path>.part` and renames it once the sha256 matches; an existing file is kept unless `overwrite` is true |
| `list_attachments` | `record`; `attachables` (a comma-separated list) | The records attached to the record, by attachable entity, each with `is_parent` |

```bash
semantius call utils/upload_file '{"path":"msa-acme.pdf","record":"contracts:42","field":"signed_contract"}'
semantius call utils/upload_file '{"path":"photo.jpg","record":"complaints:17"}'
semantius call utils/download_file '{"record":"complaints:17","path":"complaint-17/"}'
```

## A module's own attachable entity

Only when the user asks for one: an entity whose records attach to records of several other entities, as the platform's three do (for example call logs on accounts and on tickets). Set `attachable: true` with `attach_permission` (`view` or `edit`: what attaching needs of the target) and `attach_on_target_delete` (`cascade` or `restrict`) in `create_entity`, then list its targets in their `attachables_set`.

- It is a managed entity, not `is_a` / `has_a` (`91002`), named in at most 22 bytes (`91004`), with no field named `attached_to` of its own (`91022`); `attachable` cannot change while it has records.
- The platform creates `attached_to`, the table `<entity>_links`, and the permissions `<entity>:view_all` and `<entity>:manage_all`. Ask the user which roles see and change the records that have no parent, and grant those two (`rbac.md` → "Adding permissions and roles to an existing module").
- A reference to `users` or `roles` that names who a record is for takes `ctype: "assignee"` (`update_field`), which makes the record "mine" for the user or the members of the role it names (`91029` on any other field).
