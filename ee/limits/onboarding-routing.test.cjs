const { test } = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { encode } = require("next-auth/jwt");
const middleware = require("../../lib/middleware/app").default;
test("a new account reaches onboarding without losing billing returns and explicit deep links", async () => {
  const origin = "http://localhost:3000";
  const jwt = await encode({
    secret: process.env.NEXTAUTH_SECRET,
    token: {
      email: "onboarding@example.invalid",
      user: { createdAt: new Date().toISOString() },
    },
  });
  async function destination(path, authenticated = true) {
    const response = await middleware(
      new NextRequest(origin + path, {
        headers: authenticated
          ? { cookie: "next-auth.session-token=" + jwt }
          : {},
      }),
    );
    return response.headers.get("location");
  }
  assert.equal(await destination("/dashboard"), origin + "/welcome");
  assert.equal(await destination("/settings/billing/upgrade"), null);
  assert.equal(await destination("/preview/room"), null);
  assert.equal(
    await destination("/login?next=/settings/billing/upgrade"),
    origin + "/settings/billing/upgrade",
  );
  assert.equal(
    await destination("/settings/billing/upgrade", false),
    origin + "/login?next=%2Fsettings%2Fbilling%2Fupgrade",
  );
});
