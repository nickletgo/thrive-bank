import { readFile } from "node:fs/promises";

export const runtime = "nodejs";

type OutboxMessage = {
  email: string;
  code: string;
};

export async function GET(request: Request) {
  if (
    process.env.NODE_ENV === "production" ||
    process.env.EMAIL_DELIVERY !== "file" ||
    !process.env.TEST_EMAIL_OUTBOX_PATH
  ) {
    return Response.json(
      { error: { code: "NOT_FOUND", message: "Not found." } },
      { status: 404 },
    );
  }

  const email = new URL(request.url).searchParams.get("email");
  if (!email) {
    return Response.json(
      { error: { code: "EMAIL_REQUIRED", message: "Email is required." } },
      { status: 400 },
    );
  }

  let contents: string;
  try {
    contents = await readFile(process.env.TEST_EMAIL_OUTBOX_PATH, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return Response.json(
        { error: { code: "CODE_NOT_FOUND", message: "Code not found." } },
        { status: 404 },
      );
    }
    throw error;
  }

  const message = contents
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as OutboxMessage)
    .findLast((entry) => entry.email === email);

  if (!message) {
    return Response.json(
      { error: { code: "CODE_NOT_FOUND", message: "Code not found." } },
      { status: 404 },
    );
  }

  return Response.json({ code: message.code });
}
