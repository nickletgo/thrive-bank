# REST contract

`GET /api/openapi.json` generates OpenAPI 3.1 directly from `api.ts`.
There is no checked-in JSON artifact to regenerate or accidentally leave stale.

- Request schemas are the Zod validators in `src/server/*/contract.ts`.
- Response schemas infer the existing server and application types with `z.infer`.
- `api.ts` selects the request and response schemas for each path, method and status.
  `ApiRequest` and `ApiResponse` derive application types from that selection.
- `command-results.ts` exhaustively maps every offline command to its response schema.
  Both command outcomes and incremental change results use these schemas, including
  archive, restore and the minimal Household deletion receipt.
- The generator distinguishes raw request inputs from normalized outputs. For
  example, display-name whitespace is normalized before the server enforces the
  normalized length. The existing `ChildProfileInput` component describes that
  normalized shape; the operation's request body describes the raw wire input.
  Authorization, valid time zones, normalization and state-dependent financial
  rules still require server validation; JSON Schema is not a replacement.

## Change a resource

1. Change its shared Zod schema, not an independent TypeScript response shape.
2. Select that schema in `api.ts`, including error/replay statuses, query parameters
   and authentication. Path parameters are generated from the path template.
3. For a new command, add its result to `getCommandResultSchemas`; TypeScript rejects
   missing command variants.
4. Extend the public REST conformance journey and compile-time type checks.

## Checks

```sh
npx vitest run tests/integration/api-contract.test.ts tests/integration/api-contract-rest.test.ts
npm run typecheck
```

The contract tests independently validate delivered JSON Schemas with AJV, check
required/malformed envelopes and discover the deployed v1 route methods and path
parameters. The REST journey uses real isolated PostgreSQL and validates every
resource response, malformed-request errors, retries, lifecycle outcomes and cursor
pages. `api-contract.typecheck.ts` checks exact equality with types imported by the
application, including negative checks for missing fields and nonexistent methods
or statuses. Both commands must block release.

Generated schemas currently use the draft-07-compatible subset of OpenAPI 3.1's
JSON Schema dialect. AJV rejects unknown keywords rather than silently ignoring
newer unsupported validation features; upgrade that validator when adding such
features.
