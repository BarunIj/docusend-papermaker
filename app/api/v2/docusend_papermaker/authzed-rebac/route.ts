import { handleDelete, handleGet, handlePatch, handlePost } from "./handlers";

export const dynamic = "force-dynamic";

export const GET = handleGet;
export const POST = handlePost;
export const PATCH = handlePatch;
export const DELETE = handleDelete;
