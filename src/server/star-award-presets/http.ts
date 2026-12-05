import { randomUUID } from "node:crypto";

import { and, eq, isNull } from "drizzle-orm";

import type { createAuth } from "@/server/auth/auth";
import type { database } from "@/server/db";
import { childProfile, household, starAwardPreset } from "@/server/db/schema";
import { lockOwnedHousehold } from "@/server/households/locking";
import { starAwardPresetCreateInput, starAwardPresetInput } from "./contract";

const presetColumns = {
  id: starAwardPreset.id,
  amount: starAwardPreset.amount,
  note: starAwardPreset.note,
};

function activeProfile(householdId: string, childProfileId: string) {
  return and(
    eq(childProfile.householdId, householdId),
    eq(childProfile.id, childProfileId),
    isNull(childProfile.archivedAt),
  );
}

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

function authRequired() {
  return json({ error: { code: "AUTH_REQUIRED", message: "Sign in to continue." } }, 401);
}

function notFound() {
  return json({
    error: { code: "STAR_AWARD_PRESET_NOT_FOUND", message: "That Child Profile or preset is not available." },
  }, 404);
}

async function readBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

export function createStarAwardPresetHandlers(
  db: typeof database.db,
  auth: ReturnType<typeof createAuth>,
) {
  async function getGuardianId(request: Request) {
    const session = await auth.api.getSession({ headers: request.headers });
    return session?.user.id;
  }

  async function save(
    request: Request,
    householdId: string,
    childProfileId: string,
    presetId?: string,
  ) {
    const guardianId = await getGuardianId(request);
    if (!guardianId) return authRequired();

    const schema = presetId === undefined ? starAwardPresetCreateInput : starAwardPresetInput;
    const body = schema.safeParse(await readBody(request));
    if (!body.success) {
      return json({
        error: {
          code: "STAR_AWARD_PRESET_INVALID",
          message: "Enter a positive whole-star amount and a short note.",
        },
      }, 400);
    }

    const { amount, note } = body.data;
    const saved = await db.transaction(async (tx) => {
      if (!(await lockOwnedHousehold(tx, householdId, guardianId))) return;
      const [child] = await tx.select({ id: childProfile.id }).from(childProfile)
        .where(activeProfile(householdId, childProfileId));
      if (!child) return;

      if (presetId !== undefined) {
        const [updated] = await tx.update(starAwardPreset).set({ amount, note })
          .where(and(eq(starAwardPreset.id, presetId), eq(starAwardPreset.childProfileId, child.id)))
          .returning(presetColumns);
        if (updated) return { preset: updated, status: 200 };
        return;
      }

      const id = "id" in body.data && typeof body.data.id === "string"
        ? body.data.id
        : randomUUID();
      const [created] = await tx.insert(starAwardPreset)
        .values({ id, childProfileId: child.id, amount, note })
        .onConflictDoNothing({ target: starAwardPreset.id })
        .returning(presetColumns);
      if (created) return { preset: created, status: 201 };

      const [existing] = await tx.select(presetColumns).from(starAwardPreset)
        .where(and(eq(starAwardPreset.id, id), eq(starAwardPreset.childProfileId, child.id)));
      if (existing) return { preset: existing, status: 200 };
    });
    return saved ? json({ data: { preset: saved.preset } }, saved.status) : notFound();
  }

  return {
    async list(request: Request, householdId: string, childProfileId: string) {
      const guardianId = await getGuardianId(request);
      if (!guardianId) return authRequired();

      const rows = await db.select({ preset: presetColumns }).from(childProfile)
        .innerJoin(household, eq(household.id, childProfile.householdId))
        .leftJoin(starAwardPreset, eq(starAwardPreset.childProfileId, childProfile.id))
        .where(and(activeProfile(householdId, childProfileId), eq(household.ownerGuardianId, guardianId)))
        .orderBy(starAwardPreset.id);
      if (!rows.length) return notFound();
      return json({ data: { presets: rows.flatMap(({ preset }) => preset ? [preset] : []) } });
    },
    create(request: Request, householdId: string, childProfileId: string) {
      return save(request, householdId, childProfileId);
    },
    update(request: Request, householdId: string, childProfileId: string, presetId: string) {
      return save(request, householdId, childProfileId, presetId);
    },
  };
}
