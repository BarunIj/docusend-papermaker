/** Internal intelligence triggers complement the existing visitor-routing engine.
 * The evaluator returns action intents; the caller atomically persists delivery
 * claims before acting and keeps external messages subject to human approval.
 */
export { evaluateIntelligenceTriggers } from "@/ee/features/deal-intelligence/insights/automation";
