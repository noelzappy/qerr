// What the test network guard (test-network-guard.ts) removes from the environment, as a pure function the guard's spec can test
// without loading the guard itself.

export const BLOCKED = 'network is blocked in tests';

// Every key, mail, storage, seed, Buffer, AI or search variable, and anything named like a key, a secret, a token or a password
// (APP_ENCRYPTION_KEY, BETTER_AUTH_SECRET, STAFF_AUTH_SECRET, GH_TOKEN, SMTP_PASS ...). A test that needs one sets its own value.
const SECRET_ENV = /^(ZEPTOMAIL_|SMTP_|S3_|SEED_|BUFFER|OPENAI|ANTHROPIC|GEMINI|MISTRAL|GROQ|DEEPSEEK|OPENROUTER|XAI_|BRAVE_|TAVILY_|EXA_|SERP|PERPLEXITY|AWS_|MAIL_)|_KEY$|_KEY_ID$|_SECRET$|_SECRETS$|_TOKEN$|_PASSWORD$|_PASS$|_B64$/i;
const PROXY_ENV = /^(https?_proxy|all_proxy|global_agent_https?_proxy|npm_config_(https_)?proxy)$/i;

/** Removes every key and proxy variable from `env`; answers the ports of the proxies it named. Exported for the spec. */
export function scrubEnv(env: Record<string, string | undefined>): Set<number> {
  const ports = new Set<number>();
  for (const name of Object.keys(env)) {
    if (PROXY_ENV.test(name)) {
      try { const u = new URL(env[name]!); ports.add(Number(u.port || (u.protocol === 'https:' ? 443 : 80))); } catch { /* not a URL */ }
      delete env[name];
    } else if (SECRET_ENV.test(name)) {
      delete env[name];
    }
  }
  return ports;
}
