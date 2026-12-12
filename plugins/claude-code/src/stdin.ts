// Reading a hook's input: shared by the hook (run.ts) and the background hook (background.ts).

/** The most stdin a hook reads. More is not a hook input this plugin captures from. */
const MAX_STDIN_BYTES = 8 * 1024 * 1024;

/** Reads the hook's input, or undefined when it is larger than MAX_STDIN_BYTES. */
export async function readStdin(): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.byteLength;
    if (size > MAX_STDIN_BYTES) return undefined;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Parses `stdin`, or undefined when it is not JSON. */
export function parsed(stdin: string | undefined): { raw: unknown } | undefined {
  if (stdin === undefined) return undefined;
  try {
    return { raw: JSON.parse(stdin) };
  } catch {
    return undefined;
  }
}
