import type { Mode, Result, Schema } from './protocol.ts';

export const CONTROL = '__meantime__';
const CONTROL_SCHEMA = { type: 'string', enum: ['auto', 'foreground', 'background'] };
const COMBINATORS = ['allOf', 'anyOf', 'oneOf'] as const;
const UNSUPPORTED = ['$ref', '$dynamicRef', '$recursiveRef', 'not', 'if', 'then', 'else',
  'patternProperties', 'propertyNames', 'unevaluatedProperties', 'dependencies',
  'dependentSchemas', 'dependentRequired', 'minProperties', 'maxProperties', 'const', 'enum'];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
/** The same flat arguments go to the model. Add the control only to schemas
 * evaluating that root object, including closed alternatives/intersections.
 * Nested business schemas stay untouched. Do not synthesize conditions, expand
 * references, or weaken constraints to fit a provider's schema subset. */
export function decorateSchema(original: unknown): Schema {
  if (!isRecord(original) || original.type !== 'object') throw new Error('Only explicit object-root schemas are supported');
  const copy = structuredClone(original);
  function decorate(schema: unknown): void {
    if (typeof schema === 'boolean') return;
    if (!isRecord(schema)) throw new Error('Invalid schema branch');
    for (const keyword of UNSUPPORTED) {
      if (Object.hasOwn(schema, keyword)) throw new Error(`Unsupported root schema keyword: ${keyword}`);
    }
    if (schema.properties !== undefined && !isRecord(schema.properties)) throw new Error('Invalid properties');
    const properties = (schema.properties ?? {}) as Schema;
    if (Object.hasOwn(properties, CONTROL) || (Array.isArray(schema.required) && schema.required.includes(CONTROL))) throw new Error(`Reserved property collision: ${CONTROL}`);
    schema.properties = { ...properties, [CONTROL]: structuredClone(CONTROL_SCHEMA) };
    for (const key of COMBINATORS) {
      if (schema[key] === undefined) continue;
      if (!Array.isArray(schema[key]) || schema[key].length === 0) throw new Error(`Invalid ${key}`);
      for (const branch of schema[key]) decorate(branch);
    }
  }
  // A nested reference back to a decorated root would allow the transport key
  // inside business data. Permit only definition-local pointer references;
  // inspect their targets too, so indirection cannot hide a back-reference.
  function checkReferences(schema: unknown): void {
    if (!isRecord(schema)) return;
    for (const key of ['$dynamicRef', '$recursiveRef']) {
      if (Object.hasOwn(schema, key)) throw new Error(`Unsupported schema reference: ${key}`);
    }
    if (typeof schema.$ref === 'string' && !/^#\/(?:\$defs|definitions)\//.test(schema.$ref)) throw new Error(`Unsupported schema reference: ${schema.$ref}`);
    for (const key of ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies']) {
      if (isRecord(schema[key])) for (const child of Object.values(schema[key])) checkReferences(child);
    }
    for (const key of [...COMBINATORS, 'prefixItems', 'items']) {
      if (Array.isArray(schema[key])) for (const child of schema[key]) checkReferences(child);
    }
    for (const key of ['not', 'if', 'then', 'else', 'items', 'additionalItems', 'contains', 'additionalProperties', 'unevaluatedProperties', 'unevaluatedItems', 'propertyNames', 'contentSchema']) checkReferences(schema[key]);
  }
  checkReferences(copy);
  decorate(copy);
  return copy;
}
export function splitControl(args: Record<string, unknown>): { mode: Mode; args: Record<string, unknown> } {
  const value = Object.hasOwn(args, CONTROL) ? args[CONTROL] : 'auto';
  if (value !== 'auto' && value !== 'foreground' && value !== 'background') throw new Error(`Invalid ${CONTROL}: use auto, foreground or background`);
  const business = { ...args };
  delete business[CONTROL];
  return { mode: value, args: business };
}
/** Serialize before entering Pi's append path (which advances its memory leaf
 * before writing JSONL). Keep the live Result untouched; optional unknown data
 * must not strand the session tree or discard serializable usage/records. */
export function projectResult(source: Result): Result {
  const result: Result = { content: JSON.parse(JSON.stringify(source.content)), details: undefined,
    ...(source.isError !== undefined ? { isError: source.isError } : {}), ...(source.terminate ? { terminate: true } : {}),
  };
  const omitted = new Set(source.persistenceOmissions);
  for (const key of ['details', 'structuredContent', 'nestedCalls', 'usage'] as const) {
    if (source[key] === undefined) continue;
    try { Object.assign(result, { [key]: JSON.parse(JSON.stringify(source[key])) }); }
    catch { omitted.add(key); }
  }
  if (omitted.size) result.persistenceOmissions = [...omitted];
  return result;
}

export function matches(name: string, patterns: readonly string[]): boolean {
  return patterns.some(pattern => new RegExp(`^${pattern.split('*').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(name));
}
