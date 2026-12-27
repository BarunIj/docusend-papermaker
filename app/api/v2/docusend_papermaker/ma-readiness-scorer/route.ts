import { read, write } from "@/lib/ma-readiness-scorer/operations";
import { workspaceEndpoint } from "@/lib/workspace-operations/endpoint";

export const dynamic = "force-dynamic";
const operation = workspaceEndpoint({
  feature: "ma-readiness-scorer",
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
