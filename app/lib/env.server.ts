// ─── Environment keys ───
// A feature that needs keys reads them all at once: it gets every value, or
// null and runs without them (local dev, tests). Production refuses to start
// with a key missing, so a misconfigured server fails at boot, not on the
// first request.

type Env = Record<string, string | undefined>;

/**
 * The values of `keys`, or null when any is missing. In production a missing
 * key throws, naming every missing key and why it matters (`purpose`).
 */
export function requiredEnv<K extends string>(
  env: Env,
  keys: readonly K[],
  purpose: string
): Record<K, string> | null {
  const values: Partial<Record<K, string>> = {};
  const missing: K[] = [];
  for (const key of keys) {
    const value = env[key];
    if (value) values[key] = value;
    else missing.push(key);
  }
  if (hasEvery(values, keys)) return values;

  if (env.NODE_ENV === "production") {
    throw new Error(
      `${missing.join(", ")} not set. Production ${purpose}, so set them before starting the server.`
    );
  }
  return null;
}

function hasEvery<K extends string>(
  values: Partial<Record<K, string>>,
  keys: readonly K[]
): values is Record<K, string> {
  return keys.every((key) => typeof values[key] === "string");
}
