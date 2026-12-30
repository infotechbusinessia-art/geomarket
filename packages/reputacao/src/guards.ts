import type { FetchResult, FonteReputacao, ScraperConfig } from "./types.js";

const BLOCK_MARKERS = [
  "captcha",
  "recaptcha",
  "cf-challenge",
  "access denied",
  "unusual traffic",
  "verify you are human",
  "bloqueado",
];

export class SourceGuard {
  private counts = new Map<FonteReputacao, number>();
  private stopped = new Set<FonteReputacao>();
  private logs: Array<{ fonte: FonteReputacao; event: string; at: string }> = [];

  constructor(private readonly dayKey = new Date().toISOString().slice(0, 10)) {}

  isStopped(fonte: FonteReputacao): boolean {
    return this.stopped.has(fonte);
  }

  remaining(fonte: FonteReputacao, limit: number): number {
    return Math.max(0, limit - (this.counts.get(fonte) ?? 0));
  }

  recordUse(fonte: FonteReputacao): void {
    this.counts.set(fonte, (this.counts.get(fonte) ?? 0) + 1);
  }

  stop(fonte: FonteReputacao, reason: string): void {
    this.stopped.add(fonte);
    this.logs.push({
      fonte,
      event: `STOP: ${reason}`,
      at: new Date().toISOString(),
    });
  }

  getLogs() {
    return [...this.logs];
  }

  /**
   * Interpreta resposta HTTP. Em 429 / captcha / bloqueio: para a fonte.
   * NÃO tenta contornar (sem proxy, sem resolver captcha, sem rotacionar IP).
   */
  inspectResponse(fonte: FonteReputacao, status: number, body: string): FetchResult {
    const lower = body.slice(0, 8000).toLowerCase();
    if (status === 429) {
      this.stop(fonte, "HTTP 429");
      return { ok: false, status, blocked: true, reason: "rate_limit_429" };
    }
    if (status === 403 || status === 401) {
      this.stop(fonte, `HTTP ${status}`);
      return { ok: false, status, blocked: true, reason: `http_${status}` };
    }
    if (BLOCK_MARKERS.some((m) => lower.includes(m))) {
      this.stop(fonte, "captcha_or_block_page");
      return { ok: false, status, blocked: true, reason: "captcha_or_block", body };
    }
    if (status >= 400) {
      return { ok: false, status, reason: `http_${status}`, body };
    }
    return { ok: true, status, body };
  }

  async throttle(cfg: ScraperConfig): Promise<void> {
    const span = Math.max(0, cfg.maxDelayMs - cfg.minDelayMs);
    const delay = cfg.minDelayMs + Math.floor(Math.random() * (span + 1));
    await new Promise((r) => setTimeout(r, delay));
  }

  assertEnabled(fonte: FonteReputacao, enabled: boolean): void {
    if (!enabled) {
      throw new Error(`Fonte ${fonte} desligada por configuração`);
    }
  }

  assertUnderLimit(fonte: FonteReputacao, limit: number): void {
    if (this.remaining(fonte, limit) <= 0) {
      this.stop(fonte, "daily_limit");
      throw new Error(`Limite diário atingido para ${fonte}`);
    }
  }
}

/** Remove campos que parecem pessoa (nomes, fotos, textos longos de review). */
export function stripPersonFields(
  input: Record<string, unknown>,
): Record<string, number | string | boolean | null> {
  const banned = [
    "nome",
    "name",
    "author",
    "reviewer",
    "avatar",
    "photo",
    "foto",
    "comment",
    "comentario",
    "texto",
    "text",
    "review_text",
    "username",
    "perfil",
    "profile",
  ];
  const out: Record<string, number | string | boolean | null> = {};
  for (const [k, v] of Object.entries(input)) {
    const key = k.toLowerCase();
    if (banned.some((b) => key.includes(b))) continue;
    if (typeof v === "string" && v.length > 120) continue;
    if (typeof v === "number" || typeof v === "boolean" || v === null) {
      out[k] = v;
    } else if (typeof v === "string") {
      out[k] = v;
    }
  }
  return out;
}
