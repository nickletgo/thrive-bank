import Ajv from "ajv";

// Generated schemas use the draft-07-compatible subset of OpenAPI 3.1's dialect.
// AJV checks the delivered JSON independently of the Zod schemas that generated it.
const ajv = new Ajv({ allErrors: true, strictKeywords: true });

export function publishedSchema(schema: object | boolean) {
  const validate = ajv.compile(schema);
  return {
    safeParse(value: unknown) {
      const success = validate(value) === true;
      return {
        success,
        data: value,
        error: success ? undefined : { issues: validate.errors },
      };
    },
  };
}
