/**
 * The key of an entity: what kind of value it is, and what a well-formed key
 * of that kind looks like on the platform.
 *
 *   number      auto_increment, bigint: a whole number, from an id sequence
 *   text, uuid  a string the writer chooses
 *   typeid      a Typed Id: `<prefix>_` and 26 base32 characters (sample-id.ts)
 *   typenumber  a Typed Number: `<PREFIX>-<n>`, the number zero-padded to the
 *               entity's type_digits, from a per-entity counter
 *
 * An is_a or has_a entity has its root's kind: its keys are of the family the
 * chain of bases ends in. An is_a entity carries a prefix of its own (and a
 * counter of its own, for a Typed Number); a has_a entity takes the key of the
 * base record it extends.
 *
 * The rules below copy the platform's key triggers (common.typeid_assign and
 * common.typenumber_assign, 0045_typeid.sql): a key the writer supplies must
 * carry the table's current prefix (90237), and a Typed Number's number must
 * be spelled with the current digits, no further leading zeros (90287).
 */

import { isTypeId, padSampleId, typeIdPrefix } from './sample-id.js';

export type KeyKind = 'number' | 'text' | 'uuid' | 'typeid' | 'typenumber';

export interface KeySpec {
  idColumn: string;
  /** id_type as stored: auto_increment, bigint, text, uuid, typeid, typenumber, is_a or has_a. */
  idType: string;
  kind: KeyKind;
  /** The table's own type_prefix, '' when it has none. */
  prefix: string;
  /** The width of a Typed Number: the root's type_digits (0 for the other kinds). */
  digits: number;
  /** Whether the table exists on the target (the check also reads the file). */
  onTarget: boolean;
}

const TYPENUMBER = /^([A-Za-z][A-Za-z0-9]{0,9})-([0-9]{1,18})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The kind of a key of `idType`; an is_a or has_a entity has its root's. */
export function keyKindOf(idType: string, rootIdType: string): KeyKind {
  const type = idType === 'is_a' || idType === 'has_a' ? rootIdType : idType;
  switch (type) {
    case 'typeid':
    case 'typenumber':
    case 'text':
    case 'uuid':
      return type;
    // A based entity whose root the catalog cannot see: the platform allowed
    // only Typed Id roots before Typed Numbers, so that is the safe reading.
    case 'is_a':
    case 'has_a':
      return 'typeid';
    default:
      return 'number';
  }
}

/** Whether the key is a Typed Id or a Typed Number: the kinds with a prefix. */
export const hasPrefix = (kind: KeyKind): boolean =>
  kind === 'typeid' || kind === 'typenumber';

/** The prefix a well-formed key of `kind` carries, or undefined. */
export function keyPrefix(kind: KeyKind, id: unknown): string | undefined {
  if (kind === 'typeid') return isTypeId(id) ? typeIdPrefix(id) : undefined;
  if (kind === 'typenumber' && typeof id === 'string') {
    return TYPENUMBER.exec(id)?.[1];
  }
  return undefined;
}

/** `value` with a sample id padded to its Typed Id; only a typeid key has one. */
export function padKey(kind: KeyKind, value: unknown): unknown {
  return kind === 'typeid' ? padSampleId(value) : value;
}

/** How a Typed Number's number is written at `digits`: the platform's typenumber_text. */
export function spellNumber(id: string, digits: number): string | undefined {
  const match = TYPENUMBER.exec(id);
  if (!match) return undefined;
  return `${match[1]}-${BigInt(match[2]).toString().padStart(digits, '0')}`;
}

/** The number of a Typed Number key, or undefined. */
export function typeNumberOf(id: unknown): bigint | undefined {
  if (typeof id !== 'string') return undefined;
  const match = TYPENUMBER.exec(id);
  return match ? BigInt(match[2]) : undefined;
}

/**
 * Why `id` is not a key of `spec`, or undefined: a phrase the caller ends
 * with the table. `own`: the table's own key, which must also carry the
 * table's prefix (90237) and digits (90287) (a reference only needs
 * the form, as it may name a record of a subtype or one keyed before a prefix
 * change). Pass a sample id already padded.
 */
export function keyProblem(
  spec: KeySpec,
  id: unknown,
  own: boolean,
): string | undefined {
  switch (spec.kind) {
    case 'typeid': {
      if (!isTypeId(id)) {
        return 'is not a Typed Id (the prefix, "_", then 26 characters) nor a sample id such as <prefix>_sr1';
      }
      if (own && spec.prefix && typeIdPrefix(id) !== spec.prefix) {
        return `does not carry the prefix ${spec.prefix}`;
      }
      return undefined;
    }
    case 'typenumber': {
      if (typeof id !== 'string' || !TYPENUMBER.test(id)) {
        return 'is not a Typed Number (the prefix, "-", then the number, such as TASK-12)';
      }
      if (!own) return undefined;
      if (spec.prefix && keyPrefix('typenumber', id) !== spec.prefix) {
        return `does not carry the prefix ${spec.prefix}`;
      }
      const spelled = spellNumber(id, spec.digits);
      if (spelled !== id) {
        return `is written ${spelled} at the ${spec.digits} digits`;
      }
      return undefined;
    }
    case 'uuid':
      return typeof id === 'string' && UUID.test(id)
        ? undefined
        : 'is not a UUID';
    case 'text':
      return typeof id === 'string' && id !== ''
        ? undefined
        : 'is not a text key';
    default: {
      const whole =
        (typeof id === 'number' && Number.isInteger(id)) ||
        (typeof id === 'string' && /^-?\d+$/.test(id));
      return whole ? undefined : 'is not a whole number';
    }
  }
}

/**
 * Whether writing explicit keys leaves a counter behind that fix_id_sequence
 * must move: an id sequence, or a Typed Number's counter (an is_a subtype has
 * one of its own). A has_a entity takes its base's keys and has none.
 */
export const needsSequence = (spec: KeySpec): boolean =>
  spec.idType !== 'has_a' &&
  (spec.kind === 'number' || spec.kind === 'typenumber');
