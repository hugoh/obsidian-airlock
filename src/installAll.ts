export interface InstallAllResult {
  installed: string[];
  held: string[];
  failed: string[];
}

/** Names, not ids, so the result can go straight into a notice. */
export async function installAll<P extends { name: string }>(
  items: P[],
  install: (item: P) => Promise<boolean>,
  onStep?: (item: P, done: number, total: number) => void,
): Promise<InstallAllResult> {
  const result: InstallAllResult = { installed: [], held: [], failed: [] };
  for (const [done, item] of items.entries()) {
    onStep?.(item, done, items.length);
    try {
      ((await install(item)) ? result.installed : result.held).push(item.name);
    } catch {
      result.failed.push(item.name);
    }
  }
  return result;
}
