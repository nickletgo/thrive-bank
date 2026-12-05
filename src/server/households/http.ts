import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import type { createAuth } from "@/server/auth/auth";
import type { database } from "@/server/db";
import { catalogReward, household } from "@/server/db/schema";
import {
  bankDays,
  createHouseholdBody,
  updateHouseholdBody,
} from "./contract";
import {
  listOwnedHouseholds,
  toHouseholdView,
} from "./repository";

type Auth = ReturnType<typeof createAuth>;
type Database = typeof database.db;

export function createHouseholdHandlers(db: Database, auth: Auth) {
  async function getGuardianId(request: Request) {
    const session = await auth.api.getSession({ headers: request.headers });
    return session?.user.id;
  }

  return {
    async list(request: Request) {
      const ownerGuardianId = await getGuardianId(request);
      if (!ownerGuardianId) {
        return authRequired();
      }

      return Response.json({
        data: {
          households: await listOwnedHouseholds(db, ownerGuardianId),
        },
      });
    },

    async create(request: Request) {
      const ownerGuardianId = await getGuardianId(request);
      if (!ownerGuardianId) {
        return authRequired();
      }

      const rawBody = await readJson(request);
      if (!rawBody.ok) {
        return validationError();
      }
      const body = createHouseholdBody.safeParse(rawBody.value);
      if (!body.success) {
        return validationError();
      }

      const created = await db.transaction(async (tx) => {
        const [createdHousehold] = await tx
          .insert(household)
          .values({
            id: randomUUID(),
            ownerGuardianId,
            name: body.data.name,
            timeZone: body.data.timeZone,
            bankDay: bankDays.indexOf(body.data.bankDay),
            currency: body.data.currency,
            conversionRateStars: body.data.conversionRate.stars,
            conversionRateMinorUnits: body.data.conversionRate.minorUnits,
            awardWarningThreshold: body.data.awardWarningThreshold,
          })
          .returning();
        if (body.data.catalogRewards?.length) {
          await tx.insert(catalogReward).values(
            body.data.catalogRewards.map((reward) => ({
              id: randomUUID(),
              householdId: createdHousehold.id,
              name: reward.name,
              currentPrice: reward.price,
            })),
          );
        }
        return createdHousehold;
      });

      return Response.json(
        { data: { household: toHouseholdView(created) } },
        { status: 201 },
      );
    },

    async read(request: Request, householdId: string) {
      const ownerGuardianId = await getGuardianId(request);
      if (!ownerGuardianId) {
        return authRequired();
      }

      const [ownedHousehold] = await db
        .select()
        .from(household)
        .where(
          and(
            eq(household.id, householdId),
            eq(household.ownerGuardianId, ownerGuardianId),
          ),
        )
        .limit(1);

      if (!ownedHousehold) {
        return householdNotFound();
      }

      return Response.json({
        data: { household: toHouseholdView(ownedHousehold) },
      });
    },

    async update(request: Request, householdId: string) {
      const ownerGuardianId = await getGuardianId(request);
      if (!ownerGuardianId) {
        return authRequired();
      }

      const parsedBody = await readJson(request);
      if (!parsedBody.ok) {
        return validationError();
      }
      const rawBody = parsedBody.value;
      if (
        typeof rawBody === "object" &&
        rawBody !== null &&
        ("currency" in rawBody || "conversionRate" in rawBody)
      ) {
        return Response.json(
          {
            error: {
              code: "HOUSEHOLD_RATE_IMMUTABLE",
              message:
                "Household currency and Conversion Rate cannot change after setup.",
            },
          },
          { status: 409 },
        );
      }

      const body = updateHouseholdBody.safeParse(rawBody);
      if (!body.success) {
        return validationError();
      }

      const [updated] = await db
        .update(household)
        .set({
          ...body.data,
          bankDay:
            body.data.bankDay === undefined
              ? undefined
              : bankDays.indexOf(body.data.bankDay),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(household.id, householdId),
            eq(household.ownerGuardianId, ownerGuardianId),
          ),
        )
        .returning();

      if (!updated) {
        return householdNotFound();
      }

      return Response.json({
        data: { household: toHouseholdView(updated) },
      });
    },
  };
}

function authRequired() {
  return Response.json(
    {
      error: {
        code: "AUTH_REQUIRED",
        message: "Sign in to continue.",
      },
    },
    { status: 401 },
  );
}

function validationError() {
  return Response.json(
    {
      error: {
        code: "HOUSEHOLD_INVALID",
        message: "Check the Household setup details and try again.",
      },
    },
    { status: 400 },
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
