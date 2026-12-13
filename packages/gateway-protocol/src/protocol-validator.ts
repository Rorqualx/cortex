import { normalizeTypeBoxValidationErrors } from "@openclaw/normalization-core/json-schema";
import type { Static, TSchema } from "typebox";
import { Compile, Errors, type Validator as TypeBoxValidator } from "typebox/schema";
import type { ValidationError } from "./validation-errors.js";

/** Runtime validator shape shared by gateway clients and server handlers. */
export type ProtocolValidator<T = unknown> = ((data: unknown) => data is T) & {
  errors: ValidationError[] | null; // Ajv-style last validation errors.
  /** Original schema used by the validator, exposed for diagnostics/tests. */
  schema: unknown;
};

// Defer TypeBox compilation because the protocol entrypoint is common on startup paths.
export function lazyCompile<const Schema extends TSchema>(
  schema: Schema,
  precheck?: (data: unknown) => ValidationError | undefined,
): ProtocolValidator<Static<Schema>>;
// Keep compact hand-authored public types where schema-derived declarations are intentionally avoided.
export function lazyCompile<T>(
  schema: TSchema,
  precheck?: (data: unknown) => ValidationError | undefined,
): ProtocolValidator<T>;
/* @__NO_SIDE_EFFECTS__ */
export function lazyCompile<T = unknown>(
  schema: TSchema,
  precheck?: (data: unknown) => ValidationError | undefined,
): ProtocolValidator<T> {
  let compiled: TypeBoxValidator | undefined;
  let errors: ValidationError[] | null = null;

  const validate = ((data: unknown): data is T => {
    const precheckError = precheck?.(data);
    if (precheckError) {
      errors = [precheckError];
      return false;
    }
    const current = (compiled ??= Compile(schema));
    const valid = current.Check(data);
    errors = valid ? null : normalizeTypeBoxValidationErrors(current.Errors(data)[1]);
    return valid;
  }) as ProtocolValidator<T>;

  Object.defineProperties(validate, {
    errors: {
      configurable: true,
      enumerable: true,
      get: () => errors,
      set: (nextErrors: ValidationError[] | null | undefined) => {
        // Preserve Ajv-compatible mutability for callers/tests that clear errors.
        errors = nextErrors ?? null;
      },
    },
    schema: {
      configurable: true,
      enumerable: true,
      get: () => schema,
    },
  });

  return validate;
}

// --- createProtocolValidator ported from upstream (sandbox experiment) ---
type ValidationDiagnostics = (data: unknown) => ValidationError[] | undefined;

export function createProtocolValidator<T>(
  schema: TSchema,
  check: (data: unknown) => data is T,
  precheck?: (data: unknown) => ValidationError | undefined,
  diagnostics?: ValidationDiagnostics,
): ProtocolValidator<T> {
  let errors: ValidationError[] | null = null;
  const properties: { errors: ValidationError[] | null; schema: unknown } = {
    errors: null,
    schema,
  };
  const validate = Object.assign((data: unknown): data is T => {
    const precheckError = precheck?.(data);
    if (precheckError) {
      errors = [precheckError];
      return false;
    }
    const valid = check(data);
    if (valid) {
      errors = null;
    } else {
      const originalErrors = Errors(schema, data)[1];
      errors = normalizeTypeBoxValidationErrors(
        (diagnostics?.(data) ?? originalErrors).slice(0, originalErrors.length),
      );
    }
    return valid;
  }, properties);

  Object.defineProperties(validate, {
    errors: {
      configurable: true,
      enumerable: true,
      get: () => errors,
      set: (nextErrors: ValidationError[] | null | undefined) => {
        errors = nextErrors ?? null;
      },
    },
    schema: {
      configurable: true,
      enumerable: true,
      get: () => schema,
    },
  });

  return validate;
}
