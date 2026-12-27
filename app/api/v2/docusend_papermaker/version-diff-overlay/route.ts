import { read, write } from "@/lib/version-diff-overlay/operations";
import { workspaceEndpoint } from "@/lib/workspace-operations/endpoint";

export const dynamic = "force-dynamic";
const operation = workspaceEndpoint({
  feature: "version-diff-overlay",
  contract: 1,
  readers: ["ADMIN", "MANAGER"],
  writers: ["ADMIN", "MANAGER"],
  read,
  write,
});
export {
  operation as GET,
  operation as POST,
  operation as PATCH,
  operation as DELETE,
};
