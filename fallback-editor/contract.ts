// Shared between server.ts and host.ts. The host entry runs on the machine
// that holds the file, so the project's own formatters run where they live.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const diagnosticSchema = z.object({
  line: z.number().int().min(1),
  column: z.number().int().min(1),
  endLine: z.number().int().min(1).nullable(),
  endColumn: z.number().int().min(1).nullable(),
  severity: z.enum(["error", "warning", "info"]),
  message: z.string(),
  source: z.string(),
});

export type FormatDiagnostic = z.infer<typeof diagnosticSchema>;

export const formatOutputSchema = z.object({
  /** The text after every tool that ran; equal to the input when none changed it. */
  content: z.string(),
  /** Tools that ran successfully, in order (e.g. ["prettier", "eslint"]). */
  applied: z.array(z.string()),
  /** Problems the linter left in `content`. */
  diagnostics: z.array(diagnosticSchema),
  /** Tools that were found but failed; the save goes on without them. */
  warnings: z.array(z.string()),
});

export type FormatOutput = z.infer<typeof formatOutputSchema>;

export const hostContract = defineRpcContract({
  format: {
    input: z
      .object({
        path: z.string().min(1),
        content: z.string(),
        format: z.boolean(),
        lint: z.boolean(),
      })
      .strict(),
    output: formatOutputSchema,
  },
});
