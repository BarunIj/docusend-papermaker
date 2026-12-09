import { PDF } from "@libpdf/core";
import assert from "node:assert/strict";
import test from "node:test";

import {
  createForensicWatermark,
  getDownloadWatermark,
} from "./forensic-watermark";
import { buildWatermarkedPdf } from "./watermark-pdf";

const time = new Date("2026-12-09T12:00:00Z");
const address = "2001:db8::42";
const stamp = "IP: 2001:db8::42 | UTC: 2026-12-09T12:00:00.000Z";
const link = {
  enableWatermark: false,
  enableScreenshotProtection: false,
  watermarkConfig: null,
};

test("uses a UTC timestamp and validates the IP address", () => {
  assert.equal(createForensicWatermark(address, time), stamp);
  assert.equal(
    createForensicWatermark("arbitrary forwarded header", time),
    "IP: unavailable | UTC: 2026-12-09T12:00:00.000Z",
  );
});

test("keeps unprotected downloads unchanged and stamps protected PDFs", async () => {
  assert.equal(getDownloadWatermark(link, address, time), undefined);
  const config = getDownloadWatermark(
    { ...link, enableScreenshotProtection: true },
    address,
    time,
  );
  assert.ok(config);
  assert.equal(config.text, stamp);

  const source = PDF.create();
  source.addPage({ width: 612, height: 792 });
  const bytes = await buildWatermarkedPdf({
    fileBytes: await source.save(),
    fileType: "pdf",
    watermarkConfig: { ...config, isTiled: false, rotation: 0 },
    viewerData: {},
    numPages: 1,
  });
  const [page] = (await PDF.load(bytes)).getPages();
  assert.ok(page.extractText().text.includes(stamp));
});

test("retains the owner's watermark text and applies a visible stamp", () => {
  const watermarkConfig = {
    text: "Confidential - {{email}}",
    isTiled: true,
    position: "middle-center",
    rotation: 30,
    color: "#222222",
    fontSize: 24,
    opacity: 0,
  };
  const configured = { ...link, enableWatermark: true, watermarkConfig };
  assert.deepEqual(
    getDownloadWatermark(configured, address, time),
    watermarkConfig,
  );
  const protectedConfig = getDownloadWatermark(
    { ...configured, enableScreenshotProtection: true },
    address,
    time,
  );
  assert.equal(protectedConfig?.text, `${stamp} | Confidential - {{email}}`);
  assert.equal(protectedConfig?.opacity, 0.25);
});
