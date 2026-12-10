"use strict";
/**
 * @fileoverview Logging helpers: content-free descriptions of request options
 * for debug logs, and hiding fields that hold credentials from inspection.
 *
 * Options can carry a system prompt (often with retrieved context or user
 * details), tool definitions and arbitrary provider passthrough values, so
 * logs record which options were set and how large the prompt is, never the
 * values themselves.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.describeOptionsForLog = describeOptionsForLog;
exports.hideFromInspection = hideFromInspection;
/**
 * Summarizes an options object for logging: option names, system prompt
 * length and tool count only.
 */
function describeOptionsForLog(options) {
    if (!options) {
        return { optionKeys: [] };
    }
    const record = options;
    const optionKeys = Object.keys(record).filter((key) => record[key] !== undefined);
    const summary = { optionKeys };
    if (typeof record.systemPrompt === 'string') {
        summary.systemPromptLength = record.systemPrompt.length;
    }
    if (Array.isArray(record.tools)) {
        summary.toolCount = record.tools.length;
    }
    return summary;
}
/**
 * Makes an existing own property non-enumerable so it is left out of
 * `util.inspect`, `console.log`, `Object.keys` and `JSON.stringify`, while
 * reads and writes keep working exactly as before. Used for fields that hold
 * API keys or SDK clients configured with them.
 */
function hideFromInspection(target, key) {
    Object.defineProperty(target, key, { enumerable: false });
}
//# sourceMappingURL=log-helpers.js.map