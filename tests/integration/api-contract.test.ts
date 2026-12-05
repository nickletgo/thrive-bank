import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import ts from "typescript";

import { GET as openApi } from "@/app/api/openapi.json/route";
import { publishedSchema } from "./api-contract-validator";

type JsonSchema = object | boolean;
const methods = new Set(["get", "post", "patch", "put", "delete", "head", "options"]);

describe("Published REST contract", () => {
  it("requires the complete Household response envelope, not setup-only Catalog drafts", async () => {
    const document = await openApi().json();
    const schema = document.paths["/api/v1/households/{householdId}"]
      .get.responses["200"].content?.["application/json"].schema;
    expect(schema).toBeDefined();
    const response = publishedSchema(schema);
    const household = {
      id: "fca3a2f9-bc2f-4e9c-90da-4a9a56e87618",
      name: "Rivera Household",
      timeZone: "America/Los_Angeles",
      bankDay: "SATURDAY",
      currency: "USD",
      conversionRate: { stars: 3, minorUnits: 100 },
      awardWarningThreshold: 25,
      role: "OWNER",
      createdAt: "2026-09-13T12:00:00.000Z",
      updatedAt: "2026-09-13T12:00:00.000Z",
    };
    expect(response.safeParse({ data: { household } }).success).toBe(true);
    expect(response.safeParse(household).success).toBe(false);
    expect(response.safeParse({ data: {} }).success).toBe(false);
    const { conversionRate, ...missingRate } = household;
    void conversionRate;
    expect(response.safeParse({ data: { household: missingRate } }).success).toBe(false);
    expect(response.safeParse({
      data: { household: { ...household, awardWarningThreshold: "25" } },
    }).success).toBe(false);
  });

  it("describes every JSON request and response, including replay, rejection and command envelopes", async () => {
    const document = await openApi().json();
    for (const [path, item] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(item as Record<string, {
        requestBody?: { required: boolean; content: Record<string, { schema: JsonSchema }> };
        responses?: Record<string, { content?: Record<string, { schema: JsonSchema }> }>;
      }>)) {
        if (!methods.has(method)) continue;
        if (method === "post" || method === "patch" || method === "put") {
          expect(operation.requestBody?.required, `${method} ${path} request`).toBe(true);
          expect(operation.requestBody?.content["application/json"].schema).toBeDefined();
        }
        for (const [status, response] of Object.entries(operation.responses!)) {
          if (status === "204") {
            expect(response.content).toBeUndefined();
            continue;
          }
          const schema = response.content?.["application/json"].schema;
          expect(schema, `${method} ${path} ${status}`).toBeDefined();
          const validator = publishedSchema(schema!);
          expect(validator.safeParse({}).success, `${method} ${path} ${status} envelope`).toBe(false);
          expect(validator.safeParse({ data: {} }).success, `${method} ${path} ${status} fields`).toBe(false);
          if (Number(status) >= 400) {
            expect(validator.safeParse({
              error: { code: "AUTH_REQUIRED", message: "Sign in to continue." },
            }).success).toBe(true);
            expect(validator.safeParse({ error: { code: "AUTH_REQUIRED" } }).success).toBe(false);
          }
        }
      }
    }
  });

  it("matches the deployed v1 route methods and every required path parameter", async () => {
    const document = await openApi().json();
    const actual: string[] = [];
    const root = join(process.cwd(), "src/app/api/v1");
    for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (file.split("/").at(-1) !== "route.ts") continue;
      const source = ts.createSourceFile(file, readFileSync(join(root, file), "utf8"), ts.ScriptTarget.Latest, true);
      const path = `/api/v1/${file.replace(/\/?route.ts$/, "").replace(/\[([^\]]+)\]/g, "{$1}")}`;
      for (const statement of source.statements) {
        let names: string[] = [];
        if (ts.isExportDeclaration(statement)) {
          expect(statement.exportClause, `Use explicit named route exports in ${file}`).toBeDefined();
          if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
            names = statement.exportClause.elements.map((element) => element.name.text);
          }
        } else if (ts.canHaveModifiers(statement) &&
            ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
          if (ts.isFunctionDeclaration(statement) && statement.name) names = [statement.name.text];
          if (ts.isVariableStatement(statement)) {
            names = statement.declarationList.declarations.flatMap((declaration) =>
              ts.isIdentifier(declaration.name) ? [declaration.name.text] : []);
          }
        }
        actual.push(...names.map((name) => name.toLowerCase()).filter((name) => methods.has(name))
          .map((method) => `${method} ${path}`));
      }
    }
    const documented: string[] = [];
    for (const [path, item] of Object.entries(document.paths)) {
      const pathItem = item as Record<string, unknown>;
      for (const method of Object.keys(pathItem)) {
        if (methods.has(method)) {
          documented.push(`${method} ${path}`);
        }
      }
      const requiredNames = [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
      const parameters = (pathItem.parameters ?? []) as Array<{ name: string; in: string; required: boolean }>;
      expect(parameters.filter((parameter) => parameter.in === "path" && parameter.required)
        .map((parameter) => parameter.name).sort(), path).toEqual(requiredNames);
    }
    expect(documented.sort()).toEqual(actual.sort());
  });

  it("rejects a malformed accepted command result in both synchronization channels", async () => {
    const document = await openApi().json();
    const malformedOutcome = {
      commandId: "fca3a2f9-bc2f-4e9c-90da-4a9a56e87618",
      status: "ACCEPTED",
      result: { data: {} },
    };
    const commandSchema = document.paths["/api/v1/households/{householdId}/commands"]
      .post.responses["200"].content["application/json"].schema;
    expect(publishedSchema(commandSchema).safeParse({
      data: { outcomes: [malformedOutcome], cursor: "opaque-server-cursor" },
    }).success).toBe(false);
    const changesSchema = document.paths["/api/v1/households/{householdId}/changes"]
      .get.responses["200"].content["application/json"].schema;
    const response = {
      data: {
        cursor: "opaque-server-cursor",
        hasMore: false,
        ledgerChanges: [],
        childProfiles: [],
        changes: [{
          id: malformedOutcome.commandId,
          type: "COMMAND_ACCEPTED",
          commandType: "HOUSEHOLD_DELETE",
          result: malformedOutcome.result,
          acceptedAt: "2026-09-13T12:00:00.000Z",
        }],
      },
    };
    const validator = publishedSchema(changesSchema);
    expect(validator.safeParse(response).success).toBe(false);
    response.data.changes[0].result = { data: { deletedHouseholdId: malformedOutcome.commandId } };
    expect(validator.safeParse(response).success).toBe(true);
  });

  it("requires a Redemption only when the Bank Day choice is redeem", async () => {
    const document = await openApi().json();
    const schema = document.paths["/api/v1/households/{householdId}/bank-days/{childProfileId}"]
      .post.requestBody.content["application/json"].schema;
    const validator = publishedSchema(schema);
    const body = {
      commandId: "fca3a2f9-bc2f-4e9c-90da-4a9a56e87618",
      acknowledgments: {
        starAwards: true, pendingRedemptions: true, balances: true, upcomingCatalogChanges: true,
      },
    };
    expect(validator.safeParse({ ...body, choice: "KEEP" }).success).toBe(true);
    expect(validator.safeParse({ ...body, choice: "REDEEM" }).success).toBe(false);
    expect(validator.safeParse({ ...body, choice: "KEEP", redemptionId: body.commandId }).success).toBe(false);
    expect(validator.safeParse({ ...body, choice: "REDEEM", redemptionId: body.commandId }).success).toBe(true);
  });

  it("limits pilot summaries to the retained categorical events", async () => {
    const document = await openApi().json();
    const validator = publishedSchema(document.paths["/api/v1/households/{householdId}/product-events"]
      .get.responses["200"].content["application/json"].schema);
    const data = {
      retentionDays: 90,
      since: "2026-06-15T12:00:00.000Z",
      until: "2026-09-13T12:00:00.000Z",
      events: [{ type: "STAR_AWARD", outcome: "ACCEPTED", count: 3 }],
    };
    expect(validator.safeParse({ data }).success).toBe(true);
    expect(validator.safeParse({ data: { ...data, retentionDays: 365 } }).success).toBe(false);
    expect(validator.safeParse({
      data: { ...data, events: [{ ...data.events[0], type: "USER_EMAIL" }] },
    }).success).toBe(false);
    expect(validator.safeParse({
      data: { ...data, events: [{ ...data.events[0], outcome: "REJECTED" }] },
    }).success).toBe(false);
  });

  it("publishes invitation denial, revoked-session rejection and unavailable delivery or diagnostics", async () => {
    const document = await openApi().json();
    for (const [path, method, status, code] of [
      ["/api/v1/auth/code", "post", 403, "PILOT_INVITATION_REQUIRED"],
      ["/api/v1/auth/session", "post", 403, "PILOT_INVITATION_REQUIRED"],
      ["/api/v1/auth/code", "post", 503, "EMAIL_DELIVERY_FAILED"],
      ["/api/v1/guardian", "get", 401, "AUTH_REQUIRED"],
      ["/api/v1/diagnostics", "post", 503, "DIAGNOSTIC_UNAVAILABLE"],
    ] as const) {
      const schema = document.paths[path][method].responses[status]?.content?.["application/json"].schema;
      expect(schema, `${method} ${path} ${status}`).toBeDefined();
      expect(publishedSchema(schema).safeParse({
        error: { code, message: "Safe Guardian-facing explanation." },
      }).success).toBe(true);
      expect(publishedSchema(schema).safeParse({ data: {} }).success).toBe(false);
    }
  });
});
