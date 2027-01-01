import { read, write } from "@/lib/feature-flags/operations";
import { workspaceEndpoint } from "@/lib/workspace-operations/endpoint";

export const dynamic = "force-dynamic";
const operation = workspaceEndpoint({
  feature: "feature-flags",
  read,
  write,
  readers: ["ADMIN", "MANAGER", "MEMBER"],
});
export {
  operation as GET,
  operation as POST,
  operation as PATCH,
  operation as DELETE,
};
