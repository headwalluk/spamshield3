/**
 * v3/classify/ignored-keys.ts — a note for each request key the kind's schema does not name.
 *
 * See `docs/api-v3.md` (*Requests and responses*). The schema is the list of known keys, so the
 * notes cannot drift from what the route validates.
 */

/** The part of a JSON Schema this walk reads. */
interface ObjectSchema {
  properties?: Record<string, unknown>;
}

/** Whether a value is a plain object. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The schema's own `properties`, or undefined when it declares none. */
function propertiesOf(schema: unknown): Record<string, unknown> | undefined {
  const properties = isPlainObject(schema) ? (schema as ObjectSchema).properties : undefined;
  return isPlainObject(properties) ? properties : undefined;
}

/** Notes for one level, then each known child that is itself an object with properties. */
function collectNotes(
  schema: unknown,
  value: unknown,
  path: readonly string[],
  notes: string[],
): void {
  const properties = propertiesOf(schema);
  if (!properties || !isPlainObject(value)) {
    return;
  }

  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(properties, key)) {
      notes.push(`Ignored a key this server does not use: ${[...path, key].join('.')}`);
    }
  }

  for (const [key, childSchema] of Object.entries(properties)) {
    if (Object.hasOwn(value, key)) {
      collectNotes(childSchema, value[key], [...path, key], notes);
    }
  }
}

/** A note for every key in the request that `schema` does not name, outer levels first. */
export function ignoredKeyNotes(schema: unknown, body: unknown): string[] {
  const notes: string[] = [];
  collectNotes(schema, body, [], notes);
  return notes;
}
