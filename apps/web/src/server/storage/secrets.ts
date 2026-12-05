// The storage key id and secret, once decrypted from the staff panel's settings (settings.ts), held here so every log line can mask
// them (log.ts describeError and config.ts logSecretsOf read this). Values are only compared, never written out. A value stays held
// after the settings change, so a line that quotes an old key is still masked.
const held = new Set<string>();

export function holdStorageSecrets(...values: Array<string | null | undefined>): void {
  for (const v of values) if (v && v.length >= 6) held.add(v);
}

export function storageSecrets(): string[] {
  return [...held];
}
