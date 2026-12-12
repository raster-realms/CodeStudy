import * as vscode from "vscode";
import {
  addConversation,
  addReply,
  addThread,
  fileAtRevision,
  findThread,
  makeComment,
  visibleComments,
  type Review,
  type Thread,
} from "@codestudy/core";
import type { TypedBlock } from "../ai/notebook/blocks.js";
import { fromComments } from "../ai/notebook/cells.js";
import { AnswerPanel } from "../ai/panel/answerPanel.js";
import type { AiRunner, RunResult } from "../ai/runner.js";
import { getRepo, userName } from "../repo.js";
import { parseRevisionUri } from "../uris.js";
import { leftSideLines } from "./changes.js";
import { threadCode } from "./threadCode.js";

/**
 * Questions about a review live in the review, not in study sessions: a question about the review as a whole is a
 * review-level conversation (a thread with no file), a question about lines is a comment thread on those lines.
 * The question and every answer and follow-up are comments, so Sync shares them with the team.
 */

/** Where a notebook's questions and answers are kept. No threadId yet: the first answer starts the thread. */
export interface ReviewThreadTarget {
  reviewId: string;
  threadId?: string;
  /** What a new conversation covers, when it's an AI review (reviewTopic): reviewing that again reopens it. */
  topic?: string;
  /** Which part of the review it's about, for prompts: ", file `a.ts`". */
  where?: string;
  /** Comments the notebook shows already. */
  seen?: Set<string>;
  /** For a question about lines: where to anchor the thread. */
  lines?: { path: string; revision: string; startLine: number; endLine: number; fileContent: string };
}

/** An answer as Markdown: the text of a free answer, or a notebook answer's blocks written out. */
export function answerMarkdown(result: Pick<RunResult, "text" | "reply">): string {
  if (!result.reply) return result.text.trim();
  return result.reply.blocks.map(blockMarkdown).filter(Boolean).join("\n\n");
}

const at = (ref?: string) => (ref ? ` (\`${ref}\`)` : "");

function blockMarkdown(b: TypedBlock): string {
  const title = "title" in b && b.title ? `**${b.title}**\n\n` : "";
  switch (b.type) {
    case "answer":
    case "text":
      return b.text;
    case "points":
      return title + b.items.map((i) => `- ${i.text}${i.why ? ` — ${i.why}` : ""}${at(i.ref)}`).join("\n");
    case "flow":
      return title + b.steps.map((s, i) => `${i + 1}. ${s.text}${at(s.ref)}`).join("\n");
    case "findings":
      return title + b.items.map((i) => `- **${i.severity}**: ${i.text}${at(i.ref)}`).join("\n");
    case "code":
      return `${title}\`\`\`${b.lang ?? ""}\n${b.code}\n\`\`\``;
    case "diagram":
      return `${title}\`\`\`mermaid\n${b.mermaid}\n\`\`\``;
    case "formula":
      return `${title}$$${b.latex}$$`;
    case "table":
      return title + [`| ${b.columns.join(" | ")} |`, `|${b.columns.map(() => "---").join("|")}|`, ...b.rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
    case "details":
      return `**${b.title}**\n\n${b.text}`;
    default:
      return "";
  }
}

/**
 * Keep a finished notebook answer in its review (Review with Claude, Ask about the review, a line question, and every
 * follow-up in such a notebook). Returns false for notebooks that aren't about a review: those are study sessions.
 */
export async function recordAnswer(panel: AnswerPanel, question: string, answer: string, aiName: string): Promise<boolean> {
  const target: ReviewThreadTarget | undefined = panel.reviewThread ?? (panel.reviewId ? { reviewId: panel.reviewId } : undefined);
  const repo = target && (await getRepo());
  if (!target || !repo || !answer) return false;
  const user = await userName(repo);
  try {
    await repo.store.update(
      target.reviewId,
      (r) => {
        const asked = makeComment(user, "human", question);
        const answered = { ...makeComment(aiName, "ai", answer), status: "active" as const };
        if (target.threadId && r.threads.some((t) => t.id === target.threadId)) {
          // A follow-up: unless it's the question the thread started with, it's a new reply first.
          const thread = findThread(r, target.threadId);
          const last = visibleComments(thread).at(-1);
          if (!(last?.authorKind === "human" && last.body === question)) addReply(r, thread.id, asked);
          addReply(r, thread.id, answered);
        } else {
          const thread = target.lines
            ? addThread(r, { ...target.lines, severity: "question", comment: asked })
            : addConversation(r, asked, target.topic);
          addReply(r, thread.id, answered);
          target.threadId = thread.id;
        }
        target.seen = new Set([...(target.seen ?? []), asked.id, answered.id]);
      },
      `${aiName} answer`,
    );
  } catch (e) {
    vscode.window.showErrorMessage(`CodeStudy: couldn't keep the answer in the review: ${(e as Error).message}`);
    return false;
  }
  panel.reviewThread = target;
  return true;
}

export function conversationTitle(thread: Thread): string {
  const first = thread.comments[0]?.body.split("\n").find((l) => l.trim()) ?? "Conversation";
  return first.length > 70 ? `${first.slice(0, 67)}…` : first;
}

/** Which part of the review a thread is about, for prompts. */
function whereOf(thread: Thread): string {
  const a = thread.anchor;
  if (a.path) return `, file \`${a.path}\` at commit ${a.revision}, lines ${a.startLine}-${a.endLine}`;
  const path = /^review:(.+)$/.exec(thread.topic ?? "")?.[1];
  return path ? `, file \`${path}\`` : "";
}

const panelOf = (threadId: string) => [...AnswerPanel.open].find((p) => p.reviewThread?.threadId === threadId);

/** Opens a saved conversation as a notebook to read and continue, without running the AI. One that's open comes forward. */
export function openConversation(runner: AiRunner, review: Review, thread: Thread): AnswerPanel {
  const open = panelOf(thread.id);
  if (open) {
    open.reveal();
    runner.lastPanel = open;
    return open;
  }
  const comments = visibleComments(thread);
  const reviewed = thread.topic ? true : /^Review /.test(comments[0]?.body ?? "") && comments[1]?.authorKind === "ai";
  const panel = runner.openPanel(conversationTitle(thread));
  Object.assign(panel, {
    kind: reviewed ? "review" : "ask",
    reviewId: review.id,
    reviewThread: { reviewId: review.id, threadId: thread.id, topic: thread.topic, where: whereOf(thread), seen: new Set(comments.map((c) => c.id)) } satisfies ReviewThreadTarget,
  });
  panel.addCells(fromComments(comments, reviewed ? "review" : "chat"));
  panel.setStatus("done", `Saved conversation · ${comments.at(-1)?.createdAt.slice(0, 10) ?? ""}`);
  return panel;
}

/** Open conversations show messages added elsewhere (a reply, a teammate's after a sync). */
export async function refreshConversations(): Promise<void> {
  const repo = await getRepo();
  for (const panel of AnswerPanel.open) {
    const target = panel.reviewThread;
    if (!repo || !target?.threadId || panel.running) continue;
    const thread = (await repo.store.load(target.reviewId).catch(() => null))?.threads.find((t) => t.id === target.threadId);
    if (!thread || panel.running) continue;
    const seen = (target.seen ??= new Set());
    const added = visibleComments(thread).filter((c) => !seen.has(c.id));
    added.forEach((c) => seen.add(c.id));
    if (added.length) panel.addCells(fromComments(added));
  }
}

/** Ask about These Lines, Ask a Follow-up, Reply, and opening a conversation. */
export function conversationCommands(runner: AiRunner, onChanged: () => void): vscode.Disposable[] {
  const load = async (arg?: { reviewId: string; threadId: string } | { review: Review; thread: Thread }) => {
    const reviewId = arg && ("review" in arg ? arg.review.id : arg.reviewId);
    const threadId = arg && ("thread" in arg ? arg.thread.id : arg.threadId);
    const review = reviewId ? await (await getRepo())?.store.load(reviewId) : undefined;
    const thread = review?.threads.find((t) => t.id === threadId);
    return review && thread ? { review, thread } : undefined;
  };
  /** Opens a thread's notebook, with the code its lines are in: every kind of cell can work on it. */
  const openThread = async ({ review, thread }: { review: Review; thread: Thread }) => {
    const panel = openConversation(runner, review, thread);
    const repo = panel.code ? null : await getRepo();
    const code = repo && (await threadCode(repo, review, thread).catch(() => undefined));
    if (code && !panel.code) panel.pin(code);
    return panel;
  };
  const followUp = async (arg?: Parameters<typeof load>[0], asked?: string) => {
    const found = await load(arg);
    if (!found) return;
    const question = (asked ?? (await vscode.window.showInputBox({ prompt: `Ask ${runner.aiName} a follow-up`, ignoreFocusOut: true })))?.trim();
    if (!question) return;
    const panel = await openThread(found);
    if (panel.running) return void vscode.window.showInformationMessage(`CodeStudy: ${runner.aiName} is still answering in this conversation.`);
    await panel.run({ type: "chat", question });
  };

  return [
      vscode.commands.registerCommand("codestudy.conversation.open", async (node?: Parameters<typeof load>[0]) => {
        const found = await load(node);
        if (found) await openThread(found);
      }),
      vscode.commands.registerCommand("codestudy.conversation.followUp", followUp),
      vscode.commands.registerCommand("codestudy.conversation.reply", async (node?: { review: Review; thread: Thread }) => {
        const repo = await getRepo();
        if (!node?.thread || !repo) return;
        const text = (await vscode.window.showInputBox({ prompt: "Your reply", ignoreFocusOut: true }))?.trim();
        if (!text) return;
        const user = await userName(repo);
        await repo.store.update(node.review.id, (r) => addReply(r, node.thread.id, makeComment(user, "human", text)), `reply by ${user}`);
        onChanged();
      }),
      vscode.commands.registerCommand("codestudy.askLines", async () => {
        const editor = vscode.window.activeTextEditor;
        const ref = editor && parseRevisionUri(editor.document.uri);
        const repo = await getRepo();
        if (!editor || !ref?.reviewId || !ref.revision || !repo) {
          vscode.window.showInformationMessage("CodeStudy: open a file's diff from a review, then select the lines to ask about.");
          return;
        }
        const sel = editor.selection;
        const shown = [sel.start.line + 1, sel.end.line + 1 - (sel.end.character === 0 && sel.end.line > sel.start.line ? 1 : 0)];
        const question = (await vscode.window.showInputBox({ prompt: `Ask ${runner.aiName} about lines ${shown[0]}-${shown[1]}`, ignoreFocusOut: true }))?.trim();
        if (!question) return;
        // The left side has reviewed changes applied: the thread is anchored on the base revision's own lines.
        const map = await leftSideLines(editor.document.uri).catch(() => undefined);
        const [startLine, endLine] = shown.map((l) => (map ? map.toOld(l) : l));
        const fileContent = (await fileAtRevision(repo.git, ref.revision, ref.path)) ?? editor.document.getText();
        const code = editor.document.getText(new vscode.Range(shown[0] - 1, 0, shown[1] - 1, Number.MAX_SAFE_INTEGER));
        const prompt = `About CodeStudy review ${ref.reviewId}, file \`${ref.path}\` at commit ${ref.revision}, lines ${startLine}-${endLine}:

\`\`\`
${code}
\`\`\`

${question}

Call get_review and the other tools as needed. Answer in markdown, citing \`path:line\`.`;
        await runner.run(`${runner.aiName}: ${question.slice(0, 40)}`, prompt, {
          kind: "ask",
          reviewId: ref.reviewId,
          reviewThread: { reviewId: ref.reviewId, where: `, file \`${ref.path}\` at commit ${ref.revision}, lines ${startLine}-${endLine}`, lines: { path: ref.path, revision: ref.revision, startLine, endLine, fileContent } },
          question,
        });
      }),
  ];
}
