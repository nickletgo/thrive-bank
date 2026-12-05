import { createOpenApiDocument } from "@/contracts/openapi";

export function GET() {
  return Response.json(createOpenApiDocument());
}
