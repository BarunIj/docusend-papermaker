import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const FEATURE_ID = "R35-F51" as const;

export const EVENT_TYPE =
  "com.signet.r35.cell_level_excel_csv_formula_tab_masking_viewer.v1" as const;

export const EVENT_SOURCE =
  "/api/v2/docusend_papermaker/excel-cell-masking" as const;

export const MASKED_CELL_PLACEHOLDER = "[MASKED]" as const;

export type ExcelCellMaskingStatus =
  "ACTIVE" | "PAUSED" | "REVOKED" | "DEGRADED";

export interface ExcelCellInput {
  column: string;
  displayValue: string;
  formula?: string | null;
}

export interface ExcelSheetInput {
  tabName: string;
  hidden?: boolean;
  rows: ExcelCellInput[][];
}

export interface MaskedExcelCell {
  column: string;
  displayValue: string;
  masked: boolean;
  formulaStripped: boolean;
}

export interface MaskedExcelSheet {
  tabName: string;
  rows: MaskedExcelCell[][];
}

export interface MaskWorkbookResult {
  visibleTabs: MaskedExcelSheet[];
  hiddenTabCount: number;
  maskedColumnCount: number;
  formulasStrippedCount: number;
  allowRawDownload: false;
}

export interface ExcelCellMaskingPolicyRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  maskedTabsJson: unknown;
  maskedColumnsJson: unknown;
  stripFormulas: boolean;
  allowRawDownload: boolean;
  status: ExcelCellMaskingStatus;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ExcelCellMaskingPolicyDTO {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  maskedTabs: string[];
  maskedColumns: string[];
  stripFormulas: boolean;
  allowRawDownload: boolean;
  status: ExcelCellMaskingStatus;
  version: number;
  auditChecksum: string;
  maskedPreview: MaskWorkbookResult | null;
  payload: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateExcelCellMaskingInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  maskedTabs: string[];
  maskedColumns: string[];
  stripFormulas: boolean;
  allowRawDownload: boolean;
  sheets?: ExcelSheetInput[];
  metadata?: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateExcelCellMaskingInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  status?: ExcelCellMaskingStatus;
  maskedTabs?: string[];
  maskedColumns?: string[];
  stripFormulas?: boolean;
  allowRawDownload?: boolean;
  metadata?: Record<string, unknown>;
}

export interface ServiceMutationResult<T> {
  item: T;
  replayed: boolean;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export class ExcelCellMaskingServiceError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = "ExcelCellMaskingServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
