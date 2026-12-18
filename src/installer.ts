import { INSTALLED_FILES } from "./types";

export interface Files {
  read(path: string): Promise<Uint8Array | null>;
  write(path: string, data: Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
}

const queues = new Map<string, Promise<void>>();

/** Replaces `names` in `dir` with `next`, all or nothing. */
export function writePluginFiles(
  fs: Files,
  dir: string,
  next: Record<string, Uint8Array>,
  names = INSTALLED_FILES,
): Promise<void> {
  const write = (queues.get(dir) ?? Promise.resolve()).then(() =>
    replaceFiles(fs, dir, next, names),
  );
  queues.set(
    dir,
    write.catch(() => undefined),
  );
  return write;
}

async function replaceFiles(
  fs: Files,
  dir: string,
  next: Record<string, Uint8Array>,
  names: string[],
): Promise<void> {
  const previous = new Map<string, Uint8Array | null>();
  for (const name of names) {
    previous.set(name, await fs.read(`${dir}/${name}`));
  }
  try {
    for (const name of names) {
      const data = next[name];
      if (data) await fs.write(`${dir}/${name}`, data);
      else if (previous.get(name)) await fs.remove(`${dir}/${name}`);
    }
  } catch (error) {
    for (const [name, data] of previous) {
      if (data) await fs.write(`${dir}/${name}`, data);
      else if (await fs.read(`${dir}/${name}`))
        await fs.remove(`${dir}/${name}`);
    }
    throw error;
  }
}
