const { deliverOne } = require("../lib/cloudevents-outbox/operations");
const prisma = require("../lib/prisma").default;

async function drain() {
  try {
    for (let i = 0; i < 50; i++) {
      if (!(await deliverOne())) break;
    }
  } finally {
    await prisma.$disconnect();
  }
}
drain().catch(() => {
  console.error(
    "Workflow polling failed. Check configuration and database health.",
  );
  process.exitCode = 1;
});
