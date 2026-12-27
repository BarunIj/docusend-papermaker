import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";
import {
  signTelemetryChecksum,
  verifyTelemetryChecksum,
} from "@/lib/telemetry-slo/crypto";

import { OperationError } from "./endpoint";

function material(domain: string, row: object) {
  const data = Object.fromEntries(
    Object.entries(row).filter(
      ([k]) => !["auditChecksum", "createdAt", "updatedAt"].includes(k),
    ),
  );
  return { domain, schemaVersion: 1, data: JSON.parse(JSON.stringify(data)) };
}
const key = () => resolveSigningSecret(["WORKSPACE_EVIDENCE_SECRET"]);
export function sealed<T extends object>(domain: string, row: T) {
  return {
    ...row,
    auditChecksum: signTelemetryChecksum(material(domain, row), key()),
  };
}
export function verified<T extends { auditChecksum: string }>(
  domain: string,
  row: T,
) {
  if (!verifyTelemetryChecksum(material(domain, row), row.auditChecksum, key()))
    throw new OperationError(409, "EVIDENCE_CHANGED");
  return row;
}
