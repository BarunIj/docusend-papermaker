import { createCapTableSandboxHandlers } from "./handlers";

export const dynamic = "force-dynamic";

const handlers = createCapTableSandboxHandlers();

export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
export const DELETE = handlers.DELETE;
