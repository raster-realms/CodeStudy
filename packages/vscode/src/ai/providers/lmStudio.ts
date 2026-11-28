import { connectReviewTools, repoTools } from "./localTools.js";
import { ServerUnreachableError, listModels, runToolLoop } from "./openAiLoop.js";
import { AiToolNotFoundError, type AiProvider, type AiRunRequest } from "./provider.js";

/** What a local model is told about its tools, on top of CodeStudy's system prompt (written for Claude Code's names). */
const TOOL_NOTE = `
Your tools here: the codestudy review tools (list_reviews, get_review, get_diff, get_file, get_blame, get_commit,
add_comment, set_review_summary), and read_file, search_code and list_files for the working tree. Where the
instructions say Read, Grep or Glob, use read_file, search_code and list_files. Call tools to check facts before
answering; when you have what you need, answer in markdown without calling more tools.`;

/**
 * A model running in LM Studio on this computer, through its OpenAI-compatible server. CodeStudy runs the tool loop
 * itself (openAiLoop.ts). Free and private; answers depend a lot on the model, and tools need a model that supports
 * them (LM Studio marks those).
 */
export class LmStudioProvider implements AiProvider {
  readonly id = "lmStudio";
  readonly label = "LM Studio";
  readonly shortName = "AI";
  /** Every run starts afresh: the notebook's earlier cells go into the prompt as a summary instead. */
  readonly continues = false;
  readonly pathSetting = "codestudy.lmStudio.url";

  constructor(private readonly opts: { url: string; model?: string }) {}

  async run(req: AiRunRequest): Promise<{ exitCode: number | null; stderr: string }> {
    const baseUrl = this.opts.url.replace(/\/+$/, "");
    let model = this.opts.model;
    try {
      if (!model) {
        const models = await listModels(baseUrl);
        model = models.find((m) => !/embed/i.test(m)) ?? models[0];
        if (!model) {
          req.onEvent({ kind: "result", ok: false, text: this.noModelHelp() });
          return { exitCode: 0, stderr: "" };
        }
      }
      const review = await connectReviewTools(req.mcpScript, req.cwd);
      try {
        await runToolLoop({
          baseUrl,
          model,
          system: req.systemPrompt + TOOL_NOTE,
          prompt: req.prompt,
          tools: [...review.tools, ...repoTools(req.cwd)],
          onEvent: req.onEvent,
          signal: req.signal,
        });
      } finally {
        await review.close();
      }
    } catch (e) {
      if (e instanceof ServerUnreachableError) throw new AiToolNotFoundError(e.message);
      if (req.signal.aborted) return { exitCode: null, stderr: "" };
      throw e;
    }
    return { exitCode: 0, stderr: "" };
  }

  notFoundHelp(): string {
    return `## LM Studio isn't answering

CodeStudy couldn't reach LM Studio's server at \`${this.opts.url}\`.

1. Open **LM Studio**, go to the **Developer** tab, and **Start Server**.
2. Load a model there. For CodeStudy, pick one that supports **tool use** (LM Studio marks these), ideally a
   coding model with a large context.
3. If the server runs on another address or port, set **CodeStudy: LM Studio URL** (\`codestudy.lmStudio.url\`).`;
  }

  notSignedInHelp(): string {
    return this.notFoundHelp(); // LM Studio has no sign-in
  }

  private noModelHelp(): string {
    return `## No model loaded in LM Studio

LM Studio's server is running, but no model is loaded. Load one in LM Studio (ideally a coding model that supports
**tool use**), or name one in **CodeStudy: LM Studio Model** (\`codestudy.lmStudio.model\`), then try again.`;
  }
}
