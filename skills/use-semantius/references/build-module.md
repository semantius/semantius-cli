# Building a module from a request

_Read this when the user asks you to build or set up something new that needs its own records, however it is phrased: a module, app, platform, system, tracker or tool, or "a way to see and manage X" ("build my SaaS management platform", "set up a vendor tracker", "I need a way to track renewals"). Adding a field, entity or permission to an existing module is not a build._

## Contents

- [Default deliverable](#default-deliverable)
- [Model it like the leading products](#model-it-like-the-leading-products)
- [A build a playbook runs](#a-build-a-playbook-runs)
- [Order of a build](#order-of-a-build)
- [Decide per entity](#decide-per-entity)
- [Settle matches and choices locked at creation](#settle-matches-and-choices-locked-at-creation)
- [Confirm the entity list](#confirm-the-entity-list)
- [The sample-data question](#the-sample-data-question)
- [Sample-data size](#sample-data-size)
- [Verify, then stop](#verify-then-stop)
- [Only when the user asked](#only-when-the-user-asked)
- [Final response](#final-response)
- [After the seed](#after-the-seed)

A build request means: create the module, its entities, fields, relationships, permissions and roles, then return the module's UI link. It does not mean a large sample dataset, a spec, a diagram, CSV exports or an analytics report. Deliver the smallest result that satisfies the request; the user asks for more when they want more.

## Default deliverable

1. The module with its entities, fields and relationships, modeled like the leading products when the domain is well known, and created in the order below.
2. The module's permissions, permission hierarchy, roles and default roles, created by `module-rbac-setup.ts`. They are part of every module, never an extra.
3. Verification (see "Verify, then stop").
4. The final response, which ends with the sample-data question (see "Final response").
5. Sample data, only after the user says yes ("The sample-data question"), and the response after the seed (see "After the seed").

## Model it like the leading products

When the request is similar to a well-known domain, the module follows how that domain is actually modeled, not an invented shape. When it is not (a one-off internal process, a niche tool no product category covers), skip this section and model from the user's description. When a playbook runs the build, "A build a playbook runs" decides the scope, the products and the opening lines of step 5. Before the first write:

1. **Pick two or three leading products** for the domain (a CRM: Salesforce, HubSpot), from the market segment the request names: a company size, or a segment such as enterprise or small business. When it names none, take the leaders of the mid-market, the products that companies of about 100 to 1,000 people buy and set up without an implementation partner. A product the user names to mirror is always one of them. Take their shape from what you know of the category: the set of entities, the fields a user expects on each, the lifecycle states and which role takes each step, and how the records relate. Do not search to confirm a shape you already hold. Search only when the domain is niche or vertical and your knowledge is thin, the category is newer than your knowledge, the user names a product to mirror, or the model depends on a regulated standard whose exact identifiers matter (control IDs, tax codes, statutory leave types; never invent these). When you search, make one pass per product, for its shape only (its API or data-model reference, not feature or pricing pages), and then stop.
2. **Keep what the products agree on, plus the mechanism the user's goal turns on.** To find what they agree on, work out, without showing it, each product's own list of entities under that product's names for them, then match the lists: an entity two or more of them keep is one they agree on, whatever each calls it (one CRM's Deals are another's Opportunities). Each such entity is in the outline or, when the user's goal does not need it, a next step in the final response with its reason. The mechanism is the one or two details that make the module better than a spreadsheet, even when only one product has it (a request to never miss a renewal needs a notice deadline computed from the auto-renew flag and the notice period). A mechanism that derives a value is a computed field or a rollup on the record people filter by, never a field a person fills in. Skip what only one product has otherwise.
3. **Name things by our rules,** not the products' (`data-modeling.md` → "Entity Naming Rules", `fields.md` → "Field Naming Rules"). A product's own names are used only when the user asks to follow them.
4. **Build only what the user's goal needs.** The products are the benchmark for structure, not a feature checklist. Leave out modules of theirs the request does not touch.
5. **Tell the user what the module is based on, once.** Two or three lines that open the message confirming the entity list ("Confirm the entity list"), with no question of their own: the products it follows, where their shape comes from, the mechanism from step 2 with the field that carries it and what fills it, and any deliberate difference from the products. The source is one of two, and only the one used is named: "from my knowledge of the category", or "checked with a search" when a search in this session returned the products. The final response does not repeat these lines.

Each field, entity and permission is then created under the rules that already govern it (`SKILL.md` → Quick Decision Guide); this file adds no second set of rules for them.

## A build a playbook runs

A playbook is a skill that builds the module of one domain through this skill. It brings the domain's entities, and may bring notes on how the leading products model them, the products the module follows, and the decisions where implementations of the domain diverge, which it asks the user before the build. When a playbook runs the build, it takes the place of the scope this file otherwise works out:

1. **The scope is the playbook's.** The outline holds the playbook's entities as the user's answers shape them, named by this skill's rules, plus what they need to relate (a junction, a family base). An entity an answer rules out is not in it, and one an answer calls for is, whatever the products keep. A reply that takes the playbook's recommended options takes each answer it recommends, and so does a run where nobody answers. A playbook with entities alone has them as the scope.
2. **Its notes decide what they say.** A note on how something is modeled (a status rather than an entity, a value derived rather than stored) decides it.
3. **The products are the playbook's.** The products it names are the pick of step 1 of "Model it like the leading products", and they go in the access record's `products`. A product the user names to mirror joins them; named in a reply to the entity list, the list is worked out again and shown again. When the playbook names none, pick them as step 1 says. What the playbook leaves open (fields, lifecycle states, who takes each step, the facts of each relationship field, the lists and their windows, the mechanism of step 2) comes from those products, as everywhere in this file.
4. **A playbook entity that matches an existing one** is settled as `SKILL.md` → "Before any new entity: compare it with the instance" says, like any match. A reused entity keeps its states and fields: a field a note needs is asked like any missing field, and a note the entity does not meet is named on its line of the entity list and as a next step.
5. **The opening lines** of the entity-list message (step 5 of "Model it like the leading products") name the playbook as the source of the shape and, when it asked decisions, one line names each with the answer taken, marking the recommended ones.
6. **The entity list** has no A and B at any count, and with no answer the whole list is built ("Confirm the entity list").
7. **Next steps:** an entity the products keep that the playbook leaves out is a next step in the final response, with its reason; an entity an answer ruled out is not.
8. Everything else runs as in any build: preflight, the comparison with the instance and its matches, the choices locked at creation, "Decide per entity", the access record, step 5 of "Order of a build", the verification, the final response and the sample-data question. A module name and slug the playbook gives are used as given.

## Order of a build

`preflight.md` runs first (`SKILL.md` → "Environment Setup"). Steps 1 to 4 need only this file, with its "Decide per entity", plus `attachments-and-files.md` when a record of the outline exists to get someone to act, `entity-families.md` when the outline contains any other `is_a` / `has_a` family, and `data-modeling.md` → "Choosing the Right Format" for step 3; read nothing else before them, and do not run `lucide-icon-finder.ts`: icons are chosen in step 5, from the confirmed model.

1. Outline the entities, after taking the shape of the leading products when the domain is well known, or the playbook's scope when a playbook runs the build ("A build a playbook runs"). Ask of every entity on it, whatever it came from, whether its records exist to get someone to act (`SKILL.md` → "What someone must act on is a task"): one that does is a kind of the platform's `tasks`, or no entity at all. Then compare the outline with the instance (`SKILL.md` → "Before any new entity: compare it with the instance"). Decide each entity's key type and prefix, attachments, multi-references and lists by "Decide per entity" below, and read the prefixes in use with one `read_entity` (`type_prefix=in.(<the chosen prefixes>)`); an entity with an `auto_increment` key has no prefix.
2. Settle what the comparison found, including a key prefix that is already taken (asked like a name clash), then any choice locked at creation (next section).
3. Confirm the entity list (after that), in a message that opens with what the module is based on (above).
4. Ask nothing more before the first write. Every question of steps 1 to 3 is asked on its own, one at a time, and the build waits for each answer. The sample-data question comes only with the final response (step 6).
5. Create the module, then what goes in it, in exactly this order:
   1. **Find the icons of the module and of every new entity on the confirmed list, in one call,** never from memory. Each label maps to an array of up to five queries of one or two words each, most specific first. Take the first hit that fits; when none fits, a module uses `box` and an entity's `icon_name` is `"none"`: `writeModel` and `call-file.ts` refuse a new entity without an `icon_name`.
      ```bash
      echo '{"Vendor Tracker":["handshake","store"],"Vendors":["store","building"],"Contracts":["file signature","file text"]}' | bun "<skill-folder>/references/lucide-icon-finder.ts" --batch -
      ```
   2. **Create the module with this command.** It also creates the viewer, manager and admin permissions, their hierarchy, roles, grants and default roles, and sets the color. Never create those with `create_*` calls. The script creates no gate and no role beyond those three here: step 5.8 writes them from the access record. Step 5.7 writes the view access to a reused entity, a build's only `create_*` calls for access.
      ```bash
      bun "<skill-folder>/references/module-rbac-setup.ts" --name "<Module Name>" --slug <module-slug> --description "<at most 60 characters>" --icon <icon-name>
      ```
      Take `module_id` from the first line of its output. On a non-zero exit, do what the last line it prints says; exit 1 means stop and tell the user, and only exit 3, a write the platform keeps refusing, can end in manual calls, after telling the user.
   3. **Now read** `data-modeling.md`, `fields.md`, `rbac.md` as far as the heading "Controls on a gate", `rollup-fields.md` when one new entity has a relationship to another or a kind of `tasks` belongs to one, `multi-reference-and-filters.md` when the model has a multi-reference or a reference that narrows its pick list to some records of an entity other than `users`, and any other reference whose condition in the Quick Decision Guide holds for the confirmed scope, except `rbac.md` and `jsonlogic.md`: read the rest of those two only as the next two points say.
      - Read `rbac.md` from "Controls on a gate" as far as "A gate in a `raci` module" only when "Work out who takes each step" gives a role other than the everyday person an approval (a step where one person authorizes what someone else prepared, and the record waits for it, as a purchase request does), a step the user asked four eyes for, or a step the leading products assign to one person per record (the hiring manager named on a job opening). When no entity list was shown, work out who takes each step now. A new module is never `raci`, so a build never reads "A gate in a `raci` module".
      - Read `jsonlogic.md` only when the pass of step 5.4 finds a field that applies only to some enum or boolean values, or when the model needs a rule that the kit functions of `data-modeling.md` → "Mandatory Creation Order" do not build.
   4. **Run the pass** in `fields.md` → "Fields that apply only to some enum or boolean values" on every entity with an enum or a boolean, and read `jsonlogic.md` when it finds one. Then **write the access record** (`rbac.md` → "Restricted steps (gates)" → "The access record"): who does the everyday work, every other kind of person who uses the module in the leading products, for each new entity with a `workflow_state` the person who moves a record into each of its states, whom each user field names, and each entity's lists from "Decide per entity". Its answers are the ones "Work out who takes each step" works out, on every build: before the list ("Confirm the entity list"), or, when no list was shown, now. It goes in the builder's `writeModel` call (step 7), which refuses a lifecycle the record does not cover, and so does `call-file.ts`.

      No gate, bundle, role, grant, gate rule, control, stamp, named-person field, `select_rule` of a role or filter field of a list is written by hand, and no `create_entity` or `create_field` payload carries one: step 8 writes them from the record, with each affected entity's class and `edit_permission`. A new entity gets its class from `data-modeling.md` → "Classifying an entity"; step 8 makes an entity with a gate `operational_workflow`.
   5. **Finish the enums.** Every enum entry gets a label, a color and an icon (`fields.md` → "Enum values and labels"). Its color comes from "Enum colors", or is `"none"` on every entry of an enum that table leaves without colors. Its icon comes from the "Enum icons" table; when the table does not cover some entries, make one more `--batch -` call with all of them, and an entry that nothing fits gets `"none"`. Write no icon from memory: `call-file.ts` and `writeModel` refuse a name that is not a Lucide icon, and an entry without a label, a color or an icon.
   6. **Write down every relationship field.** Before the first `create_entity`, write the relationship record: one entry for every `reference` and `parent` field, keyed `<table>.<field>`, with the facts the three questions of `data-modeling.md` → "Choosing the Right Format" turn on, taken from how the leading products handle these records. It goes in the builder's `writeModel` call as `relationships`, which writes `.tmp_deploy/relationships.json`. Each person is the everyday person, a role or a key of `people` in the access record of step 5.4:
      - `format` and `delete`: the field's format and delete mode, from the same section.
      - `savedWithout` (question 1): true when any way of saving the child (a form, a draft, an import, an integration) saves it without its parent, or when it must outlive its parent.
      - `createdBy` and `parentWorkedBy` (question 2): the people who create the child, and the people who work the parent.
      - `reachedBy` (question 3): for the everyday person and each role, how they find these records: `"parent"` when they open them only from the parent's page, `"list: <name>"` when they work or read them in a list across parents (a queue, a board, a calendar, a list of their own items), and `"never"` when they do not use them.
      - `citedByNumber` (question 3): true when people cite one by its own number.
      - `label`: the label sentence of "Relationship labels". Rewrite any label whose sentence is not true.
      - `movesParent`, when both entities are new and the child has a `workflow_state`: true when the child's records move the parent's work forward ("Decide per entity", Rollups).
      - `addsUp`, when both entities are new and the child has a number field: each number field whose total a person would otherwise type on the parent, with the states in which it counts, or `"all"`; `{}` when there is none.

      The facts decide the format. A field is a `parent` only when `savedWithout` is false, everyone in `createdBy` is also in `parentWorkedBy`, every `reachedBy` is `"parent"` or `"never"`, and `citedByNumber` is false; otherwise it is a `reference`. `writeModel` and `call-file.ts` refuse a `parent` field with no entry, with an entry that leaves out the everyday person or a role, or with facts that make it a `reference`, they refuse any field whose entry names another format or delete mode, and they refuse a chain of `parent` relationships with more than three entities:
      ```json
      {
        "order_lines.order_id": { "format": "parent", "delete": "cascade", "savedWithout": false, "createdBy": ["sales_rep"], "parentWorkedBy": ["sales_rep"], "reachedBy": { "sales_rep": "parent" }, "citedByNumber": false, "label": "Order contains Order Line", "addsUp": { "amount": "all" } },
        "issues.project_id": { "format": "reference", "delete": "restrict", "savedWithout": false, "createdBy": ["developer", "reporter"], "parentWorkedBy": ["developer", "project_lead"], "reachedBy": { "developer": "list: My Issues", "project_lead": "list: Board" }, "citedByNumber": true, "label": "Project tracks Issue", "movesParent": true }
      }
      ```
      The last two facts decide the rollups: `movesParent: true` takes the two counts, and each field of `addsUp` its sum, as "Decide per entity" says. `writeModel` refuses a relationship that lacks a fact it calls for and a model that lacks a rollup the facts call for, and prints the definition of each missing one.

      The `create_field` calls use these entries.
   7. **Create the entities, fields and `label_parent`** in the order of `data-modeling.md` → "Mandatory Creation Order", steps 6 to 8. `entity-match-checker.ts` must exit 0 for the confirmed list before the first `create_entity`, and every `has_permission` and `require_permission` name in the entity payloads comes back from one `read_permission` with `permission_name=in.(…)` (`rbac.md` → "Restricted steps (gates)"): the platform saves a misspelled name and closes the step to everyone. Every `view_permission` and `edit_permission` comes back from that read too, and is one of the module's tier permissions (`<slug>:read`, and `<slug>:manage` or `<slug>:admin`; a kind of `tasks` is written with `public:write`): step 8 creates `<slug>:write_<entity>` for an entity a role that does part of the work writes and switches the entity to it (`rbac.md` → "Choosing an entity's permissions"). A reused entity gets no `create_entity`: its view access is written with the permission hierarchy (`rbac.md` → "Viewing an entity of another module"), an approved field goes in a `create_field` call on that entity, and the relationship to it is a field of the new entity, or, from a kind of tasks, files or comments, `attached_to`, for which the reused entity switches the kind on (`reusedAttachables`). Every `create_entity` and `create_field` file of a build is written by one builder script on `jsonlogic-kit.ts` that holds the entities, their fields, the access record, the relationship record and the navigation order and writes them with `writeModel`, as `data-modeling.md` → "Mandatory Creation Order" says, never typed by hand. The builder's `writeModel` call carries `asksToAct`: for each new operational entity that is no kind of `tasks`, one line that says why its records do not exist to get someone to act (`SKILL.md` → "What someone must act on is a task"). When a kind of tasks, files or comments belongs to records of an entity the build reuses, it carries `reusedAttachables` (`attachments-and-files.md` → "Switching attachments on"). It also carries `navigation`: when the new entities are steps of a process or a cycle, their table names in the order of the confirmed list, otherwise `"default"` (`data-modeling.md` → "Navigation order"). `writeModel` sets each `name_sort` from it and prints the order; no entity item carries a `name_sort` of its own. The rules that the pass of step 5.4 found go in the `create_entity` payload; `writeModel` refuses a field required in some states with no validation rule that reads it, and a `workflow_state` the access record does not cover. Each entity's key type and label column follow `data-modeling.md` → "Choosing the key type" and "Choosing the label"; they are modeled, never asked.
   8. **Write the access** from the record: `bun "<skill-folder>/references/module-rbac-setup.ts" --slug <module-slug> --access .tmp_deploy/access.json` (`data-modeling.md` → "Mandatory Creation Order", step 9). It writes the gates, the roles, their fields, rules and `select_rule`s, each lifecycle's class and the filter fields of the lists, and prints the access summary. On exit 2, fix the record as its lines say and run it again; nothing was written. On exit 4, do what each `warning:` says and run it again.
   9. **Verify the module**, before any sample row: run the command of step 8 once more, or `bun "<skill-folder>/references/module-rbac-setup.ts" --slug <module-slug>` when the build has no access record (no lifecycle, no role beyond viewer, manager and admin, and no list). This run is the module's verification ("Verify, then stop") and must end `Nothing created or changed.`; a run of step 8 that already ended so is this verification.
6. Send the final response ("Final response"). It ends with the sample-data question ("The sample-data question") and ends the turn.
7. When the user says yes, seed the sample data as `seed-data.md` says, read the seed's report ("Verify, then stop"), then send the response after the seed ("After the seed").

No write happens before step 5. From the first write of step 5 to the final response, every response carries the next tool call, unless a problem only the user can resolve stops the build: a line of text sent alone ends the turn and leaves the build half done (`SKILL.md` → Golden Rule 12). The same holds for the seed, from the user's yes to the response after the seed.

## Decide per entity

Modeled, never asked: decide these for each new entity of the outline, from what its records are. A reused entity keeps what it has; only a kind of tasks, files or comments that belongs to its records is added to what it switches on.

**Key type** (`data-modeling.md` → "Choosing the key type" has the full rules):

| The records | `id_type` | `type_prefix` |
|---|---|---|
| Are quoted by number: tickets, incidents, cases, requests, orders, invoices, purchase orders | `typenumber` (`INC-1`) | 2 to 5 uppercase letters for the plural: `INC`, `REQ`, `PO` |
| Are a family base (`entity-families.md`) | `typenumber` when quoted by number, otherwise `typeid` | as above, or the singular (`vendor_contract`) |
| Are an `is_a` subtype | `is_a` | its own, by its root's kind: the singular, or uppercase letters (`BUG` under `TASK`) |
| Anything else | leave it out (`auto_increment`); `typeid` only when the user asked for ids that leave Semantius | none, or the singular for `typeid` |

**Attachments** (`attachables_set`; `attachments-and-files.md` → "Which entities get tasks, files and comments"):

| Switch on | When the entity's records |
|---|---|
| `files` | are records people collect documents, emails or photos for. A file with a fixed role (a contract's signed PDF) is a `file` field instead |
| `comments` | are discussed by people over their life |
| `tasks` | lead to something a person or a role has to do or decide (a contract to renew, a request that waits for its approval); beside a kind of `tasks` only when people need to put other to-dos on these records too. Not on records that one person works from start to end, with no part of the work handed to anyone else |
| a kind of one the module has (`onboarding_tasks`) | are what the kind's records are made for. By its own name: its base's name does not admit it |
| none | junctions, `catalog` and `computed` entities, `parent` children shown on their parent's page, records a system writes |

**Tasks** are decided by `SKILL.md` → "What someone must act on is a task", never by their name. A kind of the platform's tasks, files or comments (an `is_a` subtype, such as project tasks) belongs to the records it is made for (a project task to its project), and every entity of those records switches the kind on by its own name (`"project_tasks"`, never `"tasks"` for it), one the build reuses included. When the same action is done on records of several entities (an inspection of a vehicle or of a building), one kind serves them all, and each of those entities switches it on. Each record of the kind names one record in `attached_to`, which gives it that record's access, and the kind takes no `reference` or `parent` field to those entities. A field to another entity stays (a project task's goal): it relates a record and gives it no access (`attachments-and-files.md` → "Switching attachments on", "Records").

**Multi-references:** on each pure junction (only its two `parent` fields), one `multi-reference` on the entity whose form people pick from (a project picks its skills); none when the junction has fields of its own or the entity is in a family (`multi-reference-and-filters.md`).

**Lists** (the lists people open every day in the leading products; they go in the access record, `rbac.md` → "The access record", question 4, and `module-rbac-setup.ts` writes them as filter fields):

| The entity | Its lists |
|---|---|
| Has a `workflow_state` | `"open"`: a word as the title shows it (`"Open"`, `"Active"`, `"Scheduled"`) and the states its records are in while people work them or while they are in effect, never all of them |
| Has a user field that makes a record someone's (an owner, an assignee, a role's `limitedTo` field), or records a person files and works | `"mine"`: that field, or `created_by` |
| Has a date that drives the work | `"dates"`: `"past"` for a date before today (overdue, expired, end of life), `"next"` with the days the leading products look ahead (due soon, expiring, upcoming) |
| Has an approval | its queue, written from the approval with no key of its own |

No list for one state (people filter `workflow_state` for it), for recent records or for a calendar period.

**Rollups** (numbers a record keeps from other records, `rollup-fields.md`; decided with the relationship record, step 5.6, once the fields and the lists are known). For each `reference` or `parent` field between two new entities, the entity that holds the field is the child, and the entity it points at gets the rollup:

| The child's records | The parent gets |
|---|---|
| Have a `workflow_state` and move the parent's work forward (the interviews of an application) | a `count` of all, and a `count` of those in the states of the child's everyday list, named and titled after the child: `interview_count` ("Interviews") and `open_interview_count` ("Open Interviews"), with the word of that list. Two entities get one such pair, over the field that says which record the child is for |
| Are about a parent that goes on whatever happens to them (the HR cases of an employee), or only say where a record came from; or the parent is a `catalog` | no count |
| Hold an amount or a quantity whose total a person would otherwise type on the parent, whatever the parent's class (the total of an order, the stock of a product) | a `sum` over only the states in which the amount counts (a failed payment is not paid). None when the amounts replace each other (the revisions of a quote) |

None for a junction, an entity's relationship to itself, an `is_a` or `has_a` entity on either side of a relationship field, or a relationship field with `unique_value`.

A record whose work consists of its tasks gets two counts over them, a count of all and a count of the open ones (`status` below `50`), with `link_field` `<kind>.attached_to`, or `tasks.attached_to` when the module has no kind of its own for them (a count over `tasks` includes the tasks of every kind). When tasks of several kinds belong to it, each kind has its own two counts. Named and titled like the counts above: `inspection_task_count` ("Inspection Tasks") and `open_inspection_task_count` ("Open Inspection Tasks"). The record's entity may not be in a family. `rollup-fields.md` → "Attached records" has the definition.

Any other rollup (an average, a first or last date, a count the table does not give) only when the request calls for it.

**References to users:** `users:is_active` when a person picks the user (owner, assignee, approver); `users` when a rule or the platform fills it (`data-modeling.md` → "Relationships to users").

**Long text** a person writes as prose is `markdown` with `searchable: true` (`fields.md` → "Choosing a text format").

## Settle matches and choices locked at creation

Each match from the comparison is settled first, as `SKILL.md` → "Before any new entity: compare it with the instance" says.

An `is_a` / `has_a` family, or a separate entity instead (`entity-families.md`), cannot be changed after creation. When the outline contains such a case, confirm it with the user as its own question before anything is written. For a kind of `tasks`, that is the platform-entity question of the comparison, asked once for each kind.

The fields of new entities, lifecycle states and classes are modeled from the request and the leading products, never asked about. Beyond the questions this file names, ask only what only the user can answer and where a wrong guess is costly to undo, each as its own question before the first write.

## Confirm the entity list

Every build confirms its entity list before the first write, whatever its size. List every entity this build would create, including the base of an `is_a` / `has_a` family, and every existing entity it will reuse, marked as existing.

The list and its choice go in one message with no tool call, which ends the turn. Never ask this with `AskUserQuestion` or a picker, on any host: text sent beside a tool call can be hidden from the user, and a dialog cannot show the list the user reads to choose.

- Show one bullet per entity, in the order of the module's work: the entities the work starts from first, each before the entities that follow from it. When the entities are steps of a process or a cycle, this order becomes the module's navigation order (step 5.7). Each bullet gives the entity's plural label, a one-line purpose, its key relationships, including those to entities of other modules, and the tasks, files, comments and kinds of them it gets ("Contracts: what each vendor has signed; each belongs to a Vendor; with Renewal Reviews, files and comments"; "Vendors: existing, in Procurement; view only"). A kind of `tasks` says that it is one and what its tasks are about ("Renewal Reviews: tasks, each about a Contract; they appear in the assignee's task list"). A reused entity that will get its own view permission says so on its line. In a build a playbook runs, a reused entity's line also names each note of the playbook it does not meet.
- **Work out who takes each step, without showing it.** This is the test in `rbac.md` → "Restricted steps (gates)":
  1. Work out the answers of the module's access record (step 5.4, `rbac.md` → "The access record"), taken from how the leading products split the work: who does the everyday work (they hold the module's Manager role, `<slug with - as _>_manager`), every other kind of person who uses the module, and, for each state of each new entity, the person who changes a record into it. A state another person moves records into is a gate for that person. Points 2 to 7 say what that means. The answers go in the access record, and the final response shows the access as built ("Final response").
  2. A state another role usually moves records into is a gate for that role (a Hiring Manager who approves offers, an Approver who approves purchase requests, a Buyer who issues orders). Each such role gets its own bundle.
  3. A step the request restricts ("only team leads close tickets") is a gate for the role it names.
  4. A record only some of the roles that do the everyday work may create is a gate for those roles.
  5. A module where one role does all the work has no gate.
  6. A role that does only part of the work (a requester, a technician, an interviewer: it writes only some entities and, where the products limit it, sees only the records that name it) is no gate role and never gets `<slug>:manage` (`rbac.md` → "Roles that do part of the work").
  7. `approved`, `signed`, `issued`, `released`, `posted`, `committed`, `hired`, and `void` or `terminated` on a financial or contractual record are where the role usually changes. They are examples, not the test: the test is who takes the step.
- A difference that narrows a relationship two or more of the leading products agree on (one record where they relate many) never goes in the recommended list; name it as a simplification the user can choose instead. A choice one of a playbook's decisions asked about is settled by the answer and is not offered again.
- **Close the message with the choice, as plain text.**
  - With more than 4 new entities, when no playbook runs the build: the line "How should I design the \<Module\>?", then two options, each its own paragraph with a blank line before it and each naming its entities by plural label, in the list's order: A, with all of them (recommended), and B, with only the core ones. Then the line "Reply with A or B, or tell me what to add, drop or rename." The count in each option is the number of entities it names.
  - With 4 or fewer, or at any count when a playbook runs the build: one line, "Build the \<Module\> with these \<N\> entities? Reply yes, or tell me what to add, drop or rename."

  > How should I design the Vendor Tracker?
  >
  > A. With all 5: Vendors, Vendor Contacts, Contracts, Renewals, Invoices (recommended).
  >
  > B. With the core 4: Vendors, Contracts, Renewals, Invoices.
  >
  > Reply with A or B, or tell me what to add, drop or rename.
- A reply that changes the list gets the changed list and its choice again, in the same kind of message.
- A reply that confirms the list (A, B or yes) is followed straight by the first tool call of step 5, with no text before it: no line that confirms the choice and none that announces the next step. The reply is the record of the choice, on every host, also where a question format opens the next message with the chosen answer.
- The confirmed list is the build scope. Entities left out go under next steps in the final response.
- With no answer (a non-interactive run, or no reply), the list is still shown before the first write. Build the four most central entities, or all of them when there are fewer, and list the rest as next steps; when a playbook runs the build, build the whole list. An entity left out by an unanswered similar-name match stays out. The gates and roles worked out for the entities built go in the access record; a left-out entity's gate is listed with it among the next steps.

## The sample-data question

Ask it once the module is verified (step 5.9), as the last part of the final response ("Final response"), so the user decides with the module's UI link and the rest of the final response in front of them. Ask it as plain text in this form, never with `AskUserQuestion` or a picker, on any host: a question dialog covers the text sent before it, and the final response stands before the question. Give the exact total and the tables the seed writes: those this build created, and the platform's tasks, comments and files it attaches to their records. The total is the sum of the rows you plan for each table, counting each record of a family once. The consent rules below hold on every host.

> Should I add a small demo dataset so you can review the module, or leave the tables empty for your real data?
>
> A. Sample data (recommended): \<M\> records across \<N\> tables (\<Plural Labels\>).
>
> B. Empty tables: nothing is seeded.
>
> Reply with A or B.

Consent rules. Sample data is never written without an explicit yes to this question:

- **Ask, then stop.** Do not build the seed rows, run anything, or prepare to seed in the turn that asks.
- **A request that already asks for demo data** ("with a small demo", "with realistic data") does not skip the question: it is still asked, with the exact total, so the cap and the total are shown.
- **A clear yes is consent.** "A", "yes", "sample data", "go ahead and create the sample data", and a plain "ok" or "sure" in answer to this question are consent. A reply that names counts ("10 each", "20 vendors") is consent and sets those counts.
- **Not consent:** `continue`, `proceed`, `next`, a thumbs-up, silence, or a yes that arrives bundled with an unrelated instruction. A count in the same reply beats a continuation word ("ok, but 30 vendors" seeds).
- **Default is no.** An ambiguous reply, a topic change or a non-interactive run seeds nothing. Re-ask the single question when in doubt.
- **A yes goes straight to the seed.** The response to a yes starts with the seed's first tool call (`seed-data.md` → "Set up"), with no text before it: no line that confirms the choice and none that announces the seed.

## Sample-data size

| Entity kind | Rows |
|---|---|
| Parent, catalog and reference entities | 5 to 10 |
| Child entities (lines, seats, licenses, renewals) | about 3 per parent row, at most 20 per entity |
| Connecting records (junctions) | at most 20 |
| People rosters | at most 10 |
| Tasks, comments and files on records | on about half the records of an entity that switches them on: 1 to 3 tasks or comments, 1 or 2 files; at most 20 per table |

- Five parents give 15 to 20 children, not one child per real-world item. A 500-seat company still gets about 20 rows.
- A parent's stored figure that its children itemize stays at the scale of the seeded records, between their number and twice it: 3 to 6 seats purchased over 3 seat records, never 120.
- Parents get different numbers of children (1 to 5), not exactly 3 each: a rollup that counts them would hold one value on every parent (`seed-data.md` → "Records that read as records").
- A larger dataset is created only when the user names a row count or asks for volume testing (a company size such as "500 people" is not a row count); state the number in the question.
- Realistic labels, not hundreds of synthetic records. Spread every enum across its values, vary names, companies and cities; a column that repeats one value on every row reads as a defect.

Which tables get rows:

- Only entities this build created, and the platform's tasks, comments and files attached to their records (`seed-data.md` → "Tasks, comments and files"). Never write sample rows into an existing entity.
- Never into the other built-in tables: `users`, `roles`, `permissions`, `permission_hierarchy`, `role_permissions`, `user_roles`, `modules`, `entities`, `fields`, `webhook_receivers`, `webhook_receiver_logs`. Sample users cannot sign in and pollute the audit trail.
- A required relationship into an existing entity takes a real record of that entity, named by its stored id; a user, a role or a module is named by the `external_id`, `slug` or `module_name` that `seed-lib.ts --describe` lists. Never an invented record. When the entity has no records, skip the field if it is optional, or seed fewer records with a stated reason.

How to write them: read `seed-data.md` and follow it. In short:

- One records file, `.tmp_deploy/seed_<module_slug>.json`, loaded by the CLI's import, is the only write path. One command checks its email addresses and sample files, checks its records against the catalog and lists every problem in one answer, imports it, and reports. No probe or test inserts. If a record violates a rule, fix the record, not the rule, except for an approval stamp on a state the gate's `after` leaves out, which is fixed in the access record (`seed-data.md` → "Approval stamps"). The same problem on five runs in a row ends the seed (`seed-data.md` → "Run").
- A record of an entity with a Typed Id key names itself `<prefix>_sr<n>` (`vendor_contract_sr1`), a record of an entity with a Typed Number key takes its number as the key prints it (`INC-1`, `INC-2`), a record of an entity with an `auto_increment` key takes the number 1, 2, 3, …, and a relationship column holds the id of the record it means, as that record writes it. Tables go in any order: the import writes parents first.
- `bun "<skill-folder>/references/seed-lib.ts" --describe <tables>` prints the file's skeleton and what a record of each table carries, with the tasks, comments and files the tables switch on. Each of those is attached to a record of the file, and a file field takes one of the sample files it lists. Never add a field to the schema to ease a seed.
- Where each chain of records stands is decided first: a parent's state and its children's states. `--describe` lists the tables whose states must agree. Each record's dates and notes follow from its state. A terminal state never carries an ongoing note ("seat still billing").
- A `computed` or `rollup` column is never written, except an approval stamp on a record seeded past its step. The report reads each of them back and names one that holds a single value on every record.
- An entity whose key type is `bigint` or `text` needs its own `id` on every record; the records of an entity with an `auto_increment` key take the numbers 1, 2, 3.

## Verify, then stop

Verify once: the module with the run of step 5.9, before any sample record, and the sample data with the seed's report. No `module-rbac-setup.ts` run follows the seed: seeding writes no schema, so a run after it repeats the report of step 5.9. The checks catch the mistakes that matter: an entity left `unclassified`, a process whose steps the navigation lists out of order, a missing permission, a rule that checks a name that is not a permission, and, in sample data, a record that names no record, a record of the file that is not on the host, and a computed column with one value on every record.

- **The module's setup and access:** the run of step 5.9, `bun "<skill-folder>/references/module-rbac-setup.ts" --slug <module-slug> --access .tmp_deploy/access.json`, must end `Nothing created or changed.` (without `--access` when the build has no access record: no lifecycle, no role beyond viewer, manager and admin, and no list). It compares the module with the record itself: if it filled anything, the build had missed it, it is repaired now, and the final response names it. A run that ends `Not verified` is not a verification: do what each `warning:` says and run it again. This one run is the whole read of the verification: send no other `read_entity`, `read_permission_hierarchy`, `read_role` or `read_role_permission` for it.
- **The module's entities:** the `report` lines of that same run: the module's `access_scope`, one per entity (its class, key type and prefix, attachments, view and edit permission, the names of its validation rules and computed fields, and whether it has a `select_rule`), one per hierarchy row whose including permission is `<slug>:*`, and one per role of the module with its grants. No entity is `unclassified`, each class fits its write tier (`rbac.md` → "Choosing an entity's permissions"), and each entity has the attachments "Decide per entity" gave it. The `report navigation` line lists the entries of the module's navigation in the order it shows them, each with its `name_sort`: the steps of a process or a cycle in the order they have in the confirmed list, and in a module without one, the operational entities first, then the catalogs, then the rest (`data-modeling.md` → "Navigation order"). A `report filters` line names the filter fields of one entity, each with its title: every entity with a `workflow_state` has its everyday list among them. A `report rollups` line names the rollups of one entity, each with its title, its function and the entity it reads. A `report note` line names a choice to fix by those rules (a picked user without `:is_active`, attachments on a junction, an entry with no `name_sort` beside entries that have one); a `name_sort` is fixed with `update_entity`. Fix what it shows and run the same command again.
- **Only when sample data was seeded:** the output of the seed command, run through to its last step. It prints `Report finished: <n> record(s) in <k> table(s) on the host.`, and shows a `✓ <table>: <n> records` line for each table, a line for each computed or rollup column with its number of distinct values, and, for each parent table and child table that both carry `workflow_state`, each parent state with the states of its child records. Read those state lines: a parent state its children contradict is fixed in the file and imported again. A command that stopped before the report is not verified: fix what it named and run it again, or, when the same problem keeps coming back, end the seed (`seed-data.md` → "Run"). A `✗` line or a line under `Look at` goes in the response after the seed. An empty module has no records to check.

Then stop adding value.

Verification is not analysis. Do not run cube or aggregate queries "to show value". Analytics is a separate request: run it when the user asks what the data says (trends, top-N, waste, spend, anything else about the contents).

## Only when the user asked

Do none of these in a build unless the user asked for that artifact:

- a spec, a diagram, an export, or any CSV or report file
- dashboards, saved views, email reminders or scripts
- an analytics narrative

When the user did ask for one, produce exactly that, with the built-in tool (`SKILL.md` → "Find the built-in tool before building"), and nothing beside it. The tool's output is the artifact (`SKILL.md` Golden Rule 10): use it unchanged, with no hand-drawn companion diagram and no re-rendering in another style. "Build X and show me spend by category" is a build plus analytics. "Build X, then generate the spec" is a build plus the spec, and no reports.

## Final response

The build's last message, sent once step 5.9 has verified the module and before any sample record. When the user says no to its question, or does not answer, nothing follows it.

It says what exists, each thing once. An item below that starts with "When" appears only when its condition holds; otherwise it is left out, with no line saying so. Nothing is said about what the build did not do or what the module does not have, beyond what an item below asks for; the first sentence and the access summary stay as the verification run prints them.

- First, one line: what was built, then what it is for. Its first sentence is the `first line:` line the verification run prints after its `report` lines, without that prefix and otherwise unchanged; a second sentence says what the module is for: "Built your Vendor Contracts module with 5 entities, 48 fields, 12 rules and 19 relationships. One place for every contract and its renewals." Never count anything for it by hand: when the run printed no `first line:` line, the first sentence is "Built your <Module Name> module." with no counts. The products, their source, the mechanism and any deliberate difference were said in the message confirming the entity list and are not repeated.
- The module's UI link (`{ui_baseurl}/{module_slug}`), and no link to an entity list or a record. Take `ui_baseurl` from `getCurrentUser`, never hardcode the host (`SKILL.md` → "Linking to the web UI").
- When the build reused entities from other modules: one line naming them, any view permission added to one (`rbac.md` → "Viewing an entity of another module"), any new entity that got a name in full because its first name belongs to a different thing and the question went unanswered, and anything left out because a match or a field question went unanswered.
- When the build set `include_hidden_rows` on a rollup (the `access rollups:` line of step 5.8, a reused entity's rollups, or a rollup created with it): one line naming each, saying that every reader of its entity sees its total, also over records they cannot open (`rollup-fields.md` → "Hidden child rows").
- The access summary, always: the lines the verification run prints between `access summary:` and `end of access summary`, unchanged, which say what was built, never what was planned. A build without an access record writes it in the form of `rbac.md` → "The access summary": the access level, the table of what each role does and sees, the entities only an admin can change, each restricted step with who takes it, any named person, an approval's controls with its four-eyes rule or that it has none, the four-eyes rule of any other step that has one, and the entities with a `workflow_state` and no restricted step. The user can name another role for a step (`rbac.md` → "Restricted steps (gates)" → "Another role for a step, or none").
- When the module has a role that takes gates or does part of the work: one line listing those roles by their `role_name`, to assign to people.
- When entities have tasks, files or comments switched on: one line naming which, by plural label ("Contracts and Customers take tasks, files and comments; Onboardings take Onboarding Tasks").
- When the verification run printed `report filters` lines: the lists people pick in the web app, one line per entity with their titles as those lines give them, without the field names ("Contracts: Active contracts, Expiring contracts").
- When the verification run printed `report rollups` lines: the numbers the records keep up to date on their own, one line per entity with their titles as those lines give them, without the field names ("Applications: Interviews, Open Interviews").
- When the verification run filled anything, or the setup was finished by hand after exit 3: one line naming it.
- Two or three next steps, including any entities left out of the confirmed scope, each entity the products agree on that the outline left out, with its reason (never one a playbook's answer ruled out), and each note of a playbook that a reused entity does not meet, such as "Add your first record", "Import a CSV", "Assign roles", "Ask me for a reminder when you want one".
- Last, the sample-data question, as plain text in the form "The sample-data question" gives.
- No "what the data says" section, unless the user asked for analytics.

## After the seed

The response to the user's yes, sent once the seed command has run through to its report, or once the seed has ended before it (`seed-data.md` → "Run"). As in the final response, an item that starts with "When" appears only when its condition holds, and nothing is said about what does not exist beyond what an item asks for:

- The module's UI link again, the same `{ui_baseurl}/{module_slug}` the final response gave.
- When sample data was seeded: the sample-data line the report's last line gives, `Generated <n> sample records.`, as it is written there and with no count per table; then every line the report put under `Look at`.
- When an approval's four-eyes rule bars the person who created the record (`"notBy"` with `created_by`): that the user who seeded created every sample record and cannot approve one. When the module has an approval and no sample record could be seeded past it (the instance has only that one user, or that user is not the module's admin): that none was and why.
- When the seed moved a state from a gate's `notAfter` to its `after` (`seed-data.md` → "Approval stamps"): the problem, in plain words, because the access summary of the final response listed the step without that state. The step did not cover the state, so a record could reach it without passing the step and, on an approval, without its locks and stamps; the import showed this by refusing the approval stamp of a sample record in that state. Say which step and which state, and that the step now covers the state.
- When the seed ended before its report: one line saying the module is built but its sample data is incomplete, which step stopped and what it named (or that the seed command stopped itself after ten runs, `SEED STOPPED`), in plain words, and which tables hold records, or that none was written; the user can ask to try again.
- No "what the data says" section, unless the user asked for analytics.
