import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isYearlyInvoiceLine,
  readSubscriptionDiscount,
  readSubscriptionPeriod,
} from "./subscription-shapes";

test("uses subscription dates from the pinned API before item-level dates", () => {
  const subscription = { current_period_start: 10, current_period_end: 20 };
  const item = { current_period_start: 30, current_period_end: 40 };
  assert.deepEqual(readSubscriptionPeriod(subscription, item), {
    start: 10,
    end: 20,
  });
  assert.deepEqual(readSubscriptionPeriod({}, item), { start: 30, end: 40 });
  assert.throws(
    () =>
      readSubscriptionPeriod(
        { current_period_start: 20, current_period_end: 10 },
        null,
      ),
    /no valid billing period/,
  );
});

test("reads a legacy discount only when the coupon fields are valid", () => {
  assert.deepEqual(
    readSubscriptionDiscount({
      discount: {
        end: 20,
        coupon: {
          id: "coupon",
          percent_off: 15,
          duration: "repeating",
          duration_in_months: 3,
          valid: true,
        },
      },
    }),
    {
      couponId: "coupon",
      percentOff: 15,
      amountOff: undefined,
      duration: "repeating",
      durationInMonths: 3,
      valid: true,
      end: 20,
    },
  );
  assert.equal(
    readSubscriptionDiscount({ discount: { coupon: "unexpanded" } }),
    null,
  );
  assert.equal(readSubscriptionDiscount({ discount: null }), null);
});

test("recognizes annual prices and 12-month cycles in legacy invoices", () => {
  const line = (interval: string, interval_count: number) => ({
    price: { recurring: { interval, interval_count } },
  });
  assert.equal(isYearlyInvoiceLine(line("year", 1)), true);
  assert.equal(isYearlyInvoiceLine(line("month", 12)), true);
  assert.equal(isYearlyInvoiceLine(line("month", 1)), false);
  assert.equal(isYearlyInvoiceLine({ price: { recurring: null } }), false);
});
