import { z } from "zod";

import * as households from "@/server/households/contract";
import * as profiles from "@/server/child-profiles/contract";
import * as catalog from "@/server/catalog/contract";
import * as ledger from "@/server/star-ledger/contract";
import * as redemptions from "@/server/redemptions/contract";
import * as contributions from "@/server/purchase-contributions/contract";
import * as commands from "@/server/offline-commands/contract";
import { api, type Operation } from "./api";
import { errorResponseSchema } from "./shared";

function jsonSchema(schema: z.ZodType, io: "input" | "output" = "output") {
  const { $schema, ...document } = z.toJSONSchema(schema, {
    io,
    override: ({ jsonSchema }) => {
      // Equivalent forms preserve the published integer/nullable representations.
      if (jsonSchema.type === "integer" && typeof jsonSchema.exclusiveMinimum === "number") {
        jsonSchema.minimum = Math.floor(jsonSchema.exclusiveMinimum) + 1;
        delete jsonSchema.exclusiveMinimum;
      }
      const variants = jsonSchema.anyOf;
      if (variants?.length === 2 && variants[1].type === "null" && typeof variants[0].type === "string") {
        delete jsonSchema.anyOf;
        Object.assign(jsonSchema, variants[0], { type: [variants[0].type, "null"] });
      }
    },
  });
  void $schema;
  return document;
}

function operationDocument(operation: Operation) {
  return {
    summary: operation.summary,
    ...(operation.description && { description: operation.description }),
    security: operation.public ? [] : [{ guardianSession: [] }],
    ...(operation.body && {
      requestBody: {
        required: true,
        description: "Validated by the shared server schema. Whitespace normalization and state-dependent domain rules are enforced by the server.",
        content: { "application/json": { schema: jsonSchema(operation.body, "input") } },
      },
    }),
    ...(operation.query && {
      parameters: Object.entries(operation.query).map(([name, parameter]) => ({
        in: "query",
        name,
        required: false,
        description: parameter.description,
        schema: jsonSchema(parameter.schema, "input"),
      })),
    }),
    responses: Object.fromEntries(Object.entries(operation.responses).map(([status, schema]) => [
      status,
      {
        description: schema === null
          ? "Session ended; no response body"
          : Number(status) >= 400
            ? "Rejected request with a stable code and safe message"
            : status === "201"
              ? "Created and accepted"
              : "Accepted resource or original command outcomes on retry",
        ...(schema && { content: { "application/json": { schema: jsonSchema(schema) } } }),
      },
    ])),
  };
}

/** Generated on demand: no checked-in JSON artifact can go stale. */
export function createOpenApiDocument() {
  return {
    openapi: "3.1.0",
    info: {
      title: "Thrive Bank REST interface",
      version: "1.0.0",
      description: "Guardian-facing symbolic Star Ledger. Schemas and application types share the server's Zod contracts. Authorization, causal order, normalization, valid time zones and financial rules are revalidated at acceptance.",
    },
    paths: Object.fromEntries(Object.entries(api).map(([path, methods]) => [
      path,
      {
        ...(path.includes("{") && {
          parameters: [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
            in: "path",
            name,
            required: true,
            schema: { type: "string", format: "uuid" },
          })),
        }),
        ...Object.fromEntries(Object.entries(methods).map(([method, operation]) => [
          method, operationDocument(operation),
        ])),
      },
    ])),
    components: {
      securitySchemes: {
        guardianSession: {
          type: "apiKey",
          in: "cookie",
          name: "better-auth.session_token",
          description: "HttpOnly session cookie issued at sign-in; the secure deployment uses the __Secure- prefix.",
        },
      },
      schemas: {
        Error: jsonSchema(errorResponseSchema),
        ConversionRate: jsonSchema(households.createHouseholdBody.shape.conversionRate),
        HouseholdInput: jsonSchema(households.createHouseholdBody, "input"),
        Household: jsonSchema(households.householdViewSchema),
        ChildProfileInput: jsonSchema(profiles.createChildProfileBody),
        ChildProfile: jsonSchema(profiles.childProfileViewSchema),
        ThresholdAcknowledgment: jsonSchema(ledger.thresholdAcknowledgment, "input"),
        StarAwardInput: jsonSchema(ledger.createStarAwardBody, "input"),
        CatalogRewardInput: jsonSchema(catalog.createCatalogRewardBody, "input"),
        CatalogReward: jsonSchema(catalog.catalogRewardViewSchema),
        RedemptionInput: jsonSchema(redemptions.createRedemptionBody, "input"),
        RedemptionFulfillInput: jsonSchema(redemptions.fulfillRedemptionBody, "input"),
        RedemptionCancelInput: jsonSchema(redemptions.cancelRedemptionBody, "input"),
        Redemption: jsonSchema(redemptions.redemptionViewSchema),
        PurchaseContributionInput: jsonSchema(contributions.createPurchaseContributionBody, "input"),
        OfflineCommandEnvelope: jsonSchema(commands.offlineCommandSchema, "input"),
        OfflineCommandAcceptedOutcome: jsonSchema(commands.acceptedCommandOutcomeSchema),
        OfflineCommandRejectedOutcome: jsonSchema(commands.rejectedCommandOutcomeSchema),
        OfflineCommandResponse: jsonSchema(commands.syncResponseSchema),
      },
    },
  };
}
