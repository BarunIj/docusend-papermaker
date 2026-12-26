import { read, write } from "@/lib/captable-sandbox/operations";
import { workspaceEndpoint } from "@/lib/workspace-operations/endpoint";

export const dynamic = "force-dynamic";
const operation = workspaceEndpoint({
  feature: "captable-sandbox",
  read,
  write,
});
export {
  operation as GET,
  operation as POST,
  operation as PATCH,
  operation as DELETE,
};
