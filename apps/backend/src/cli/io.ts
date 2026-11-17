import { createInterface } from "node:readline";
import { Writable, type Readable } from "node:stream";

/** The streams a CLI command talks to. Scripts pass process streams; tests pass in-memory ones. */
export type CliIO = {
  input: Readable & { isTTY?: boolean };
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
};

export class PromptClosedError extends Error {
  constructor() {
    super("Input ended before all answers were given");
  }
}

export type Prompter = {
  /** Shows `question` and returns the next line, trimmed. */
  ask(question: string): Promise<string>;
  /**
   * Shows `question` and returns the next line exactly as typed, without
   * echoing it on a terminal. Use for passwords; never print the result.
   */
  askSecret(question: string): Promise<string>;
  close(): void;
};

/**
 * Line prompts over `io.input`. Works on a terminal (secret answers are not
 * echoed) and on piped input (one answer per line), so the scripts can be
 * scripted without ever putting a password in argv or the shell history.
 */
export function createPrompter(io: CliIO): Prompter {
  const terminal = Boolean(io.input.isTTY);
  // Readline echoes keystrokes through this stream; muting it hides them.
  // Muted except while a non-secret prompt is waiting, and re-muted
  // synchronously the moment any line ends (below). Readline handles a pasted
  // or typed-ahead chunk in one go, echoing each character as it goes, so
  // muting only when the next prompt starts would be too late: a password
  // pasted along with the email would already be on screen.
  let muted = true;
  const echo = new Writable({
    // decodeStrings (the default) turns every chunk into a Buffer.
    write(chunk: Buffer, _encoding, callback) {
      if (!muted) io.stdout.write(chunk);
      callback();
    },
  });
  const rl = createInterface({ input: io.input, output: echo, terminal });
  // Whether each line's Enter was shown, in the order the iterator yields them.
  const echoed: boolean[] = [];
  rl.on("line", () => {
    echoed.push(!muted);
    muted = true;
  });
  // Ctrl-C ends input; the pending prompt rejects with PromptClosedError.
  rl.on("SIGINT", () => rl.close());
  // The iterator buffers lines, so piped input that arrives all at once isn't lost between prompts.
  const lines = rl[Symbol.asyncIterator]();
  // Piped input closes the interface as soon as it ends, while answers are
  // still buffered in the iterator.
  let closed = false;
  rl.once("close", () => (closed = true));

  function showPrompt(question: string, secret: boolean): void {
    // `echoed` holds one entry per finished line not yet consumed, so non-empty
    // means this prompt's answer is already queued and readline's current line
    // holds typed-ahead text meant for a later prompt, possibly a password.
    const answerQueued = echoed.length > 0;
    if (secret || closed || answerQueued) {
      muted = true;
      // Straight to the terminal: readline's prompt() would redraw its current
      // line after the question, showing the typed-ahead text.
      io.stdout.write(question);
      return;
    }
    // Through readline on a terminal, so line redraws keep the question.
    muted = false;
    rl.setPrompt(question);
    rl.prompt();
  }

  async function nextLine(question: string, secret: boolean): Promise<string> {
    showPrompt(question, secret);
    const { value, done } = await lines.next();
    // The answer may have been buffered already (no line event to re-mute).
    muted = true;
    if (done) throw new PromptClosedError();
    // A muted Enter (a secret, or a line typed ahead of its prompt) never
    // reached the terminal; end the line ourselves. Piped input never echoes.
    if (!echoed.shift() && (secret || terminal)) io.stdout.write("\n");
    return value;
  }

  return {
    async ask(question) {
      return (await nextLine(question, false)).trim();
    },
    askSecret(question) {
      return nextLine(question, true);
    },
    close() {
      rl.close();
    },
  };
}

/**
 * Script arguments for node:util parseArgs, minus the `--` separator that
 * `pnpm <script> -- --flag` may pass through (parseArgs would treat
 * everything after it as positionals).
 */
export function scriptArgs(argv: string[]): string[] {
  return argv[0] === "--" ? argv.slice(1) : argv;
}

/** Writes one line to a stream. */
export function println(stream: NodeJS.WritableStream, line = ""): void {
  stream.write(`${line}\n`);
}
