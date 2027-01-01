import { read, write } from "@/lib/ghost-buyer-alert/operations";
import { workspaceEndpoint } from "@/lib/workspace-operations/endpoint";

export const dynamic = "force-dynamic";
const operation = workspaceEndpoint({
  feature: "ghost-buyer-alert",
  contract: 1,
  readers: ["ADMIN"],
  writers: ["ADMIN"],
  read,
  write,
});
export {
  operation as GET,
  operation as POST,
  operation as PATCH,
  operation as DELETE,
};
