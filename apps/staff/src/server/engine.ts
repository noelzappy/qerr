// The engine (@qerr/engine) and the AI library (@qerr/ai) are workspace packages run by Node as they are (TypeScript, type
// stripping). Loaded by name with a dynamic import; the caller casts the result to the interface it uses. Copied in spirit from
// apps/web/src/server/engine/root.ts (the staff app imports nothing from apps/web).
export async function engineImport<T = unknown>(name: string): Promise<T> {
  const specifier = `@qerr/engine/${name}`;
  return (await import(/* @vite-ignore */ specifier)) as T;
}

export async function engineHas(name: string): Promise<boolean> {
  try {
    await engineImport(name);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') return false;
    throw e;
  }
}

export async function aiImport<T = unknown>(): Promise<T> {
  const specifier = '@qerr/ai';
  return (await import(/* @vite-ignore */ specifier)) as T;
}
