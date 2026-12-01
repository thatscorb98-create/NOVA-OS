import type { JsonSchema } from './types.ts';

/**
 * Input validation for the tool registry.
 *
 * Deliberately a small, readable subset of JSON Schema — the fields declared in
 * `JsonSchema`. Anything the schema cannot express should be checked inside the
 * tool, where it can return a structured error.
 *
 * Returns a list of human-readable issues; an empty list means valid.
 */

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const t = typeof value;
  if (t === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return t;
}

function article(type: string): string {
  return type === 'integer' || type === 'array' || type === 'object' ? `an ${type}` : `a ${type}`;
}

export function validateInput(schema: JsonSchema, input: unknown): string[] {
  const issues: string[] = [];
  visit(schema, input, '', issues);
  return issues;
}

function visit(schema: JsonSchema, value: unknown, path: string, issues: string[]): void {
  const at = path || 'value';

  if (schema.type) {
    const actual = typeOf(value);
    // An integer passes a number check; a float does not pass an integer check.
    const matches = schema.type === 'number'
      ? actual === 'number' || actual === 'integer'
      : actual === schema.type;
    if (!matches) {
      issues.push(`${at} must be ${article(schema.type)}`);
      return;
    }
  }

  if (schema.enum && !schema.enum.includes(value as string | number)) {
    issues.push(`${at} must be one of: ${schema.enum.join(', ')}`);
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      issues.push(`${at} must be at least ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      issues.push(`${at} must be at most ${schema.maximum}`);
    }
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      issues.push(`${at} must be at least ${schema.minLength} characters`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      issues.push(`${at} must be at most ${schema.maxLength} characters`);
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      issues.push(`${at} must have at least ${schema.minItems} items`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      issues.push(`${at} must have at most ${schema.maxItems} items`);
    }
    if (schema.items) {
      value.forEach((item, index) => visit(schema.items!, item, `${path}[${index}]`, issues));
    }
  }

  if (schema.type === 'object' && value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const prefix = path ? `${path}.` : '';

    for (const key of schema.required ?? []) {
      if (!(key in record)) issues.push(`${prefix}${key} is required`);
    }

    const properties = schema.properties ?? {};
    for (const [key, child] of Object.entries(record)) {
      const childSchema = properties[key];
      if (childSchema) {
        visit(childSchema, child, `${prefix}${key}`, issues);
      } else if (schema.additionalProperties === false) {
        issues.push(`${prefix}${key} is not an allowed field`);
      }
    }
  }
}
