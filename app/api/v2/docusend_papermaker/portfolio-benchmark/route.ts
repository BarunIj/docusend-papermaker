import { read, write } from "@/lib/portfolio-benchmark/operations";
import { workspaceEndpoint } from "@/lib/workspace-operations/endpoint";

export const dynamic = "force-dynamic";
const operation = workspaceEndpoint({
  feature: "portfolio-benchmark",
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
