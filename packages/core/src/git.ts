import { spawn } from "node:child_process";

export class GitError extends Error {
  constructor(
    message: string,
    public readonly args: string[],
    public readonly code: number | null,
    public readonly stderr: string,
  ) {
    super(message);
  }
}

export interface GitRunOptions {
  input?: string;
  env?: Record<string, string>;
  /** Return null instead of throwing when git exits non-zero. */
  allowFailure?: boolean;
}

/** Thin wrapper over the git CLI. Every repo operation goes through here. */
export class Git {
  constructor(public readonly cwd: string) {}

  run(args: string[], opts: GitRunOptions & { allowFailure: true }): Promise<string | null>;
  run(args: string[], opts?: GitRunOptions): Promise<string>;
  run(args: string[], opts: GitRunOptions = {}): Promise<string | null> {
    return new Promise((resolve, reject) => {
      const child = spawn("git", args, {
        cwd: this.cwd,
        env: { ...process.env, ...opts.env },
        windowsHide: true,
      });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout.on("data", (d: Buffer) => out.push(d));
      child.stderr.on("data", (d: Buffer) => err.push(d));
      child.on("error", reject);
      child.on("close", (code) => {
        const stdout = Buffer.concat(out).toString("utf8");
        const stderr = Buffer.concat(err).toString("utf8");
        if (code === 0) return resolve(stdout);
        if (opts.allowFailure) return resolve(null);
        reject(new GitError(`git ${args.join(" ")} failed: ${stderr.trim()}`, args, code, stderr));
      });
      if (opts.input !== undefined) child.stdin.end(opts.input, "utf8");
      else child.stdin.end();
    });
  }

  async revParse(rev: string): Promise<string> {
    return (await this.run(["rev-parse", "--verify", `${rev}^{commit}`])).trim();
  }

  async toplevel(): Promise<string> {
    return (await this.run(["rev-parse", "--show-toplevel"])).trim();
  }

  /** `git config user.name`, or null if none is set. */
  async userName(): Promise<string | null> {
    return (await this.run(["config", "user.name"], { allowFailure: true }))?.trim() || null;
  }
}
