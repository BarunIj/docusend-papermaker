import { read, write } from "@/lib/dual-custody-release/operations";
import { workspaceEndpoint } from "@/lib/workspace-operations/endpoint";

export const dynamic = "force-dynamic";
const operation = workspaceEndpoint({
  feature: "dual-custody-release",
  read,
  write,
  readers: ["ADMIN", "MANAGER"],
  writers: ["ADMIN", "MANAGER"],
});
export {
  operation as GET,
  operation as POST,
  operation as PATCH,
  operation as DELETE,
};
