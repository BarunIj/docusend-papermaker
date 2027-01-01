import { read, write } from "@/lib/metric-drift-scanner/operations";
import { workspaceEndpoint } from "@/lib/workspace-operations/endpoint";

export const dynamic = "force-dynamic";
const operation = workspaceEndpoint({
  feature: "metric-drift-scanner",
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
