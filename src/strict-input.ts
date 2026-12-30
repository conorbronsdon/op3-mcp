import { z } from "zod";

/**
 * Tool input schema that rejects arguments the tool does not have. A plain raw
 * shape drops them silently, so a mistyped filter returns an answer that looks
 * filtered but is not. Also advertises `additionalProperties: false`.
 *
 * The valid names are read from the schema that failed, not from `shape`, so
 * they stay right when agent feedback extends a tool's schema with `intent`.
 */
export function strictInput<S extends z.ZodRawShape>(shape: S) {
  return z.strictObject(shape, {
    error: (issue) => {
      if (issue.code !== "unrecognized_keys") return undefined;
      const schema = issue.inst instanceof z.ZodObject ? issue.inst.shape : shape;
      const unknown = issue.keys.map((key) => JSON.stringify(key)).join(", ");
      return `Unknown argument${issue.keys.length > 1 ? "s" : ""} ${unknown}. Valid arguments: ${Object.keys(schema).join(", ")}.`;
    },
  });
}
