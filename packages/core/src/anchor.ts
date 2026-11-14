import { createHash } from "node:crypto";

/**
 * Hash of the anchored lines with whitespace normalised, so a comment can be re-found
 * after reformatting or after the lines move. Re-anchoring itself is a later step.
 */
export function contextHash(fileContent: string, startLine: number, endLine: number): string {
  const lines = fileContent.split(/\r?\n/).slice(startLine - 1, endLine);
  const normalised = lines.map((l) => l.trim().replace(/\s+/g, " ")).join("\n");
  return createHash("sha1").update(normalised).digest("hex").slice(0, 16);
}
