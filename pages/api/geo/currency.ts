import type { NextApiRequest, NextApiResponse } from "next";

const euroCountries = new Set(
  "AD AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MC ME MT NL PT SI SK SM VA XK".split(
    " ",
  ),
);

export default function geoCurrency(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).end();
  }
  res.setHeader("Cache-Control", "private, no-store");
  const header = req.headers["x-vercel-ip-country"];
  const country =
    typeof header === "string" && /^[A-Z]{2}$/.test(header) ? header : null;
  // IP location is only a display hint. Checkout uses the actual Stripe price.
  return res.status(200).json({
    country,
    currency: country && euroCountries.has(country) ? "eur" : "usd",
  });
}
