import { runDueDigests } from "@/lib/ghost-buyer-alert/operations";
import prisma from "@/lib/prisma";

runDueDigests()
  .then((count) => console.log("Processed schedules", count))
  .catch(() => {
    console.error("Digest worker failed");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
