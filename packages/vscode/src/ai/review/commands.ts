import * as vscode from "vscode";
import { findReviewConversation, reviewTopic, visibleComments, type Review } from "@codestudy/core";
import { getRepo, requireRepo } from "../../repo.js";
import { openConversation } from "../../reviews/conversations.js";
import { parseRevisionUri } from "../../uris.js";
import { AnswerPanel } from "../panel/answerPanel.js";
import type { AiRunner } from "../runner.js";
import { LARGE_REVIEW_FILES, again, askPrompt, reviewFilePrompt, reviewPrompt } from "./prompts.js";

type ReviewNode = { review?: Review; file?: { path: string } };

/** Review with Claude, Review This File with Claude, Ask Claude about This Review. */
export function reviewCommands(runner: AiRunner): vscode.Disposable[] {
  /** Reviews a file, or all of the review; `panel` is the conversation it was reviewed in before. */
  const run = (review: Review, path: string | undefined, prompt: string, panel?: AnswerPanel) =>
    runner.run(`${runner.aiName} review: ${path?.split("/").pop() ?? review.title}`, panel ? again(prompt) : prompt, {
      changesReviews: true,
      kind: "review",
      panel,
      reviewId: review.id,
      reviewThread: { reviewId: review.id, topic: reviewTopic(path), where: path && `, file \`${path}\`` },
      cellType: "review",
      question: path ? `Review ${path}` : `Review "${review.title}"`,
    });

  /**
   * Opens the conversation of an earlier review of the same thing, if there is one, with "Review Again" to run `anew`
   * in it. Returns whether there was one.
   */
  const reopen = async (given: Review, path: string | undefined, anew: (review: Review, panel: AnswerPanel) => unknown): Promise<boolean> => {
    const running = [...AnswerPanel.open].find((p) => p.running && p.reviewThread?.reviewId === given.id && p.reviewThread.topic === reviewTopic(path));
    if (running) {
      running.reveal();
      return true;
    }
    const review = (await (await getRepo())?.store.load(given.id)) ?? given;
    const thread = findReviewConversation(review, path);
    if (!thread) return false;
    openConversation(runner, review, thread);
    const date = visibleComments(thread).at(-1)!.createdAt.slice(0, 10);
    // Not awaited: the conversation is open, and the button works whenever it's clicked.
    void vscode.window.showInformationMessage(`CodeStudy: opened the saved review of ${path ?? `"${review.title}"`} from ${date}.`, "Review Again").then((pick) => {
      // The notebook may have been closed, or be answering a question, by then.
      const now = pick && openConversation(runner, review, thread);
      if (now && !now.running) void anew(review, now);
    });
    return true;
  };

  const reviewFile = async (review: Review, path: string) => {
    if (await reopen(review, path, (r, panel) => run(r, path, reviewFilePrompt(r.id, path), panel))) return;
    await run(review, path, reviewFilePrompt(review.id, path));
  };

  const reviewAll = async (review: Review, panel?: AnswerPanel) => {
    const files = review.files.length;
    if (files > LARGE_REVIEW_FILES) {
      const path = await askHowToReviewLarge(review, runner.aiName);
      if (path === undefined) return;
      if (path) return reviewFile(review, path);
    }
    await run(review, undefined, reviewPrompt(review.id, files), panel);
  };

  return [
    vscode.commands.registerCommand("codestudy.claude.review", async (node?: ReviewNode) => {
      const review = await pickReview(node);
      if (review && !(await reopen(review, undefined, reviewAll))) await reviewAll(review);
    }),

    // From a file row in the sidebar ({review, file}), the review diff's title bar (a Uri), or the active editor.
    vscode.commands.registerCommand("codestudy.claude.reviewFile", async (arg?: ReviewNode | vscode.Uri) => {
      if (arg && !(arg instanceof vscode.Uri) && arg.review && arg.file) return void (await reviewFile(arg.review, arg.file.path));
      const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
      const ref = uri && parseRevisionUri(uri);
      const review = ref?.reviewId ? await (await getRepo())?.store.load(ref.reviewId) : null;
      if (ref && review) await reviewFile(review, ref.path);
      else vscode.window.showInformationMessage("CodeStudy: open a file's diff from a review in the CodeStudy sidebar first.");
    }),

    vscode.commands.registerCommand("codestudy.claude.ask", async (node?: ReviewNode) => {
      const review = await pickReview(node);
      const question = review && (await vscode.window.showInputBox({ prompt: `Ask ${runner.aiName} about "${review.title}"` }));
      if (review && question) await runner.run(`${runner.aiName}: ${question.slice(0, 40)}`, askPrompt(review.id, question), { kind: "ask", reviewId: review.id, question });
    }),
  ];
}

/** The review a sidebar row stands for, or one the user picks (trash left out). */
async function pickReview(node?: ReviewNode): Promise<Review | undefined> {
  if (node?.review) return node.review;
  const repo = await requireRepo();
  if (!repo) return;
  const reviews = (await repo.store.loadAll()).filter((r) => !r.trashed);
  const picked = await vscode.window.showQuickPick(
    reviews.map((r) => ({ label: r.title, description: r.id, review: r })),
    { placeHolder: "Which review?" },
  );
  return picked?.review;
}

/** For a big review: "" to review the riskiest files, a path to review one file, undefined if cancelled. */
async function askHowToReviewLarge(review: Review, ai: string): Promise<string | undefined> {
  const pick = await vscode.window.showWarningMessage(
    `"${review.title}" changes ${review.files.length} files, too many for ${ai} to read in one go.`,
    { modal: true, detail: `${ai} can pick the 15–25 files where bugs are most likely and review those, or you can choose one file to review in depth.` },
    "Review the Most Important Files",
    "Choose One File...",
  );
  if (pick !== "Choose One File...") return pick ? "" : undefined;
  const file = await vscode.window.showQuickPick(
    review.files.map((f) => ({ label: f.path, description: f.status })),
    { placeHolder: `Which file should ${ai} review?`, matchOnDescription: true },
  );
  return file?.label;
}
