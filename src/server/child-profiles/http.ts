import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import type { createAuth } from "@/server/auth/auth";
import { bankDayStatusFor } from "@/server/bank-days/calendar";
import type { database } from "@/server/db";
import { childProfile, household } from "@/server/db/schema";
import { lockOwnedHousehold } from "@/server/households/locking";
import {
  createChildProfileBody,
  normalizeDisplayName,
} from "./contract";
import {
  listChildProfiles,
  toChildProfileView,
} from "./repository";

type Auth = ReturnType<typeof createAuth>;
type Database = typeof database.db;

export function createChildProfileHandlers(
  db: Database,
  auth: Auth,
  clock: () => Date = () => new Date(),
) {
  async function getGuardianId(request: Request) {
    const session = await auth.api.getSession({ headers: request.headers });
    return session?.user.id;
  }

  async function ownsHousehold(householdId: string, ownerGuardianId: string) {
    const [ownedHousehold] = await db
      .select({ id: household.id })
      .from(household)
      .where(
        and(
          eq(household.id, householdId),
          eq(household.ownerGuardianId, ownerGuardianId),
        ),
      )
      .limit(1);
    return Boolean(ownedHousehold);
  }

  return {
    async list(request: Request, householdId: string) {
      const ownerGuardianId = await getGuardianId(request);
      if (!ownerGuardianId) {
        return authRequired();
      }
      if (!(await ownsHousehold(householdId, ownerGuardianId))) {
        return householdNotFound();
      }

      return Response.json({
        data: {
          childProfiles: await listChildProfiles(
            db,
            householdId,
            ownerGuardianId,
            { includeArchived: new URL(request.url).searchParams.get("includeArchived") === "true" },
          ),
        },
      });
    },

    async create(request: Request, householdId: string) {
      const ownerGuardianId = await getGuardianId(request);
      if (!ownerGuardianId) {
        return authRequired();
      }
      if (!(await ownsHousehold(householdId, ownerGuardianId))) {
        return householdNotFound();
      }

      const rawBody = await readJson(request);
      if (!rawBody.ok) {
        return validationError();
      }
      const body = createChildProfileBody.safeParse(rawBody.value);
      if (!body.success) {
        return validationError();
      }

      try {
        const now = clock();
        const created = await db.transaction(async (tx) => {
          const ownedHousehold = await lockOwnedHousehold(tx, householdId, ownerGuardianId);
          if (!ownedHousehold) return undefined;
          const [created] = await tx
          .insert(childProfile)
          .values({
            id: randomUUID(),
            householdId,
            displayName: body.data.displayName,
            normalizedDisplayName: normalizeDisplayName(body.data.displayName),
            createdAt: now,
            updatedAt: now,
          })
          .returning();
          return toChildProfileView(created, 0, 0, bankDayStatusFor(
            created.createdAt, undefined, now, ownedHousehold.timeZone, ownedHousehold.bankDay,
          ));
        });

        if (!created) return householdNotFound();
        return Response.json(
          { data: { childProfile: created } },
          { status: 201 },
        );
      } catch (error) {
        if (isUniqueViolation(error)) {
          return duplicateName();
        }
        throw error;
      }
    },
  };
}

function authRequired() {
  return Response.json(
    { error: { code: "AUTH_REQUIRED", message: "Sign in to continue." } },
    { status: 401 },
  );
}

function validationError() {
  return Response.json(
    {
      error: {
        code: "CHILD_PROFILE_INVALID",
        message: "Enter a display name for the Child Profile.",
      },
    },
    { status: 400 },
  );
}

function duplicateName() {
  return Response.json(
    {
      error: {
        code: "CHILD_PROFILE_NAME_EXISTS",
        message: "Use a different display name in this Household.",
      },
    },
    { status: 409 },
  );
}

function householdNotFound() {
  return Response.json(
    {
      error: {
        code: "HOUSEHOLD_NOT_FOUND",
        message: "That Household is not available.",
      },
    },
    { status: 404 },
  );
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  if ("code" in error && error.code === "23505") {
    return true;
  }
  return "cause" in error && isUniqueViolation(error.cause);
}

async function readJson(
  request: Request,
): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await request.json() };
  } catch (error) {
    if (error instanceof SyntaxError) {
      return { ok: false };
    }
    throw error;
  }
}
