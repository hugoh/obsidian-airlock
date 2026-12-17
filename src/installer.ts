import { INSTALLED_FILES } from "./types";

export interface Files {
  read(path: string): Promise<Uint8Array | null>;
  write(path: string, data: Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
}

const queues = new Map<string, Promise<void>>();

export function writePluginFiles(
  fs: Files,
  dir: string,
  next: Record<string, Uint8Array>,
): Promise<void> {
  const write = (queues.get(dir) ?? Promise.resolve()).then(() =>
    replaceFiles(fs, dir, next),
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
): Promise<void> {
  const previous = new Map<string, Uint8Array | null>();
  for (const name of INSTALLED_FILES) {
    previous.set(name, await fs.read(`${dir}/${name}`));
  }
  try {
    for (const name of INSTALLED_FILES) {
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
