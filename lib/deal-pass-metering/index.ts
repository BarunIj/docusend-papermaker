export * from "./types";
export * from "./crypto";
export * from "./repository";
export * from "./service";

import { PrismaDealPassRepository } from "./repository";
import {
  DealPassMeteringService,
  type DealPassServiceOptions,
} from "./service";

export function createDefaultDealPassService(
  options: DealPassServiceOptions = {},
): DealPassMeteringService {
  return new DealPassMeteringService(new PrismaDealPassRepository(), options);
}
