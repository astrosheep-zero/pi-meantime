import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Ajv } from 'ajv';
import { Ajv2019 } from 'ajv/dist/2019.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { CONTROL, decorateSchema, splitControl } from '../src/schema.ts';

const samples = [{}, { a: 1 }, { a: 'x' }, { b: true }, { a: 1, b: true }, { a: 1, extra: 2 }, { child: {} }, { child: { [CONTROL]: 'business' } }];
const branches = [
  { properties: { a: { type: 'number' } }, required: ['a'], additionalProperties: false },
  { properties: { b: { type: 'boolean' } }, required: ['b'], additionalProperties: false },
];
for (const [name, Constructor, dialect] of [
  ['draft-07', Ajv, 'http://json-schema.org/draft-07/schema#'],
  ['2019-09', Ajv2019, 'https://json-schema.org/draft/2019-09/schema'],
  ['2020-12', Ajv2020, 'https://json-schema.org/draft/2020-12/schema'],
] as const) {
  test(`${name}: flat control preserves composition and nested business constraints`, () => {
    const cases = [
      ...branches,
      { anyOf: branches }, { oneOf: branches },
      { allOf: [{ anyOf: branches }, { oneOf: [{ required: ['a'] }, { required: ['b'] }] }] },
      { anyOf: [true, false] },
      { properties: { a: {}, b: {} }, anyOf: [{ required: ['a'] }, { required: ['b'] }], additionalProperties: false },
      { properties: { child: { type: 'object', maxProperties: 0, additionalProperties: false } } },
      { $defs: { value: { type: 'number' } }, properties: { a: { $ref: '#/$defs/value' } } },
      { properties: { child: { type: 'object', properties: { [CONTROL]: { const: 'business' } }, additionalProperties: false } } },
    ];
    for (const body of cases) {
      const original = { type: 'object', $schema: dialect, ...body };
      const saved = structuredClone(original), decorated = decorateSchema(original);
      const before = new Constructor({ strict: false }).compile(original);
      const after = new Constructor({ strict: false }).compile(decorated);
      for (const sample of samples) for (const mode of [undefined, 'auto', 'foreground', 'background', 'yes', 'no', null, 1]) {
        const args = mode === undefined ? sample : { ...sample, [CONTROL]: mode };
        assert.equal(after(args), before(sample) && (mode === undefined || ['auto', 'foreground', 'background'].includes(String(mode))), JSON.stringify({ original, args, errors: after.errors }));
      }
      assert.deepEqual(original, saved);
    }
  });
}

test('control stripping rejects old values and explicit null without touching nested names', () => {
  for (const value of ['yes', 'no', null, undefined, false]) assert.throws(() => splitControl({ [CONTROL]: value }), /Invalid/);
  assert.deepEqual(splitControl({ [CONTROL]: 'background', child: { [CONTROL]: 'business' } }), { mode: 'background', args: { child: { [CONTROL]: 'business' } } });
});

test('constraints requiring semantic rewriting stay native, including inside alternatives', () => {
  for (const constraint of [
    { maxProperties: 1 }, { const: {} }, { not: {} }, { if: {} },
    { propertyNames: { pattern: '^[a-z]+$' } }, { patternProperties: { '.*': {} } },
    { unevaluatedProperties: false }, { dependencies: { a: ['b'] } },
    { $ref: '#/$defs/x', $defs: { x: {} } },
  ]) {
    assert.throws(() => decorateSchema({ type: 'object', ...constraint }), /Unsupported/);
    assert.throws(() => decorateSchema({ type: 'object', anyOf: [constraint] }), /Unsupported/);
  }
});

test('nested references cannot re-enter the decorated root, even indirectly', () => {
  for (const ref of ['#', '#/anyOf/0', '#root', 'https://example.test/root']) {
    assert.throws(() => decorateSchema({ type: 'object', properties: { child: { $ref: ref } } }), /Unsupported/);
    assert.throws(() => decorateSchema({ type: 'object', $defs: { x: { $ref: ref } }, properties: { child: { $ref: '#/$defs/x' } } }), /Unsupported/);
  }
});

test('reserved collisions in same-instance branches fail without changing the original', () => {
  const original = { type: 'object', anyOf: [{ properties: { [CONTROL]: {} } }] };
  const saved = structuredClone(original);
  assert.throws(() => decorateSchema(original), /collision/);
  assert.deepEqual(original, saved);
});
