import { read, write } from "@/lib/smart-folder-indexer/operations";
import { workspaceEndpoint } from "@/lib/workspace-operations/endpoint";

export const dynamic = "force-dynamic";
const operation = workspaceEndpoint({
  feature: "smart-folder-indexer",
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
