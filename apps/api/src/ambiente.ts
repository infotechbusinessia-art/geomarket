import type { Context } from "hono";
import type { BancoMedido } from "./db/medido.js";
import type { Banco } from "./db/types.js";

/** KV opcional (geomarket-kv) para config:cotas em runtime. */
export type KvBinding = {
  get(key: string, type?: "text" | "json"): Promise<string | null | unknown>;
  put(key: string, value: string): Promise<void>;
};

/** Variáveis e recursos do Worker. Nenhum segredo daqui pode ir para log ou resposta. */
export type Env = {
  DB: Banco;
  ASSETS: { fetch(url: string): Promise<Response> };
  /** Binding KV `geomarket-kv` — chave `config:cotas`. */
  KV?: KvBinding;
  AI?: { run(modelo: string, entrada: unknown): Promise<unknown> };
  ENVIRONMENT?: string;
  PAYMENT_PROVIDER?: string;
  MOCK_WEBHOOK_SECRET?: string;
  ADMIN_EMAILS?: string;
  /** Código de acesso do /admin gerado no deploy; vale um login. */
  ADMIN_BOOTSTRAP_CODE?: string;
  CF_ACCOUNT_ID?: string;
  /** Preferido: mesmo valor que CF_ACCOUNT_ID. */
  CLOUDFLARE_ACCOUNT_ID?: string;
  /** Id do D1 geomarket-db: parte própria no Analytics (inclui importações por CLI). */
  D1_DATABASE_ID?: string;
  /**
   * Token separado só Account Analytics Read (corte da conta).
   * Nunca é o token de deploy. Sem ele, fail-safe no teto próprio 60%.
   */
  CF_ANALYTICS_TOKEN?: string;
  /** Legado: ainda aceito se CF_ANALYTICS_TOKEN faltar. */
  CF_API_TOKEN?: string;
  /** Testes: neurons usados pela conta no dia, ou "unavailable". */
  MOCK_ACCOUNT_AI_NEURONS?: string;
  /** Legado (ignorado se KV config:cotas existir). */
  GEOMARKET_AI_FRAC?: string;
  PUBLIC_RATE_LIMIT_PER_MIN?: string;

  /** Segredo: 64 hexadecimais. Decifra os contatos e gera as etiquetas dos CNPJs. */
  GEOMARKET_DATA_KEY?: string;
  /** Repositório privado com as releases de dados (dono/nome). Sem ele, vale o que foi no deploy. */
  GITHUB_DATA_REPO?: string;
  /** Segredo: token só de leitura (Contents: read) desse repositório. */
  GITHUB_DATA_TOKEN?: string;

  /** "brevo" ou "resend". Sem provedor, o acesso é por aparelho e código pessoal. */
  EMAIL_PROVIDER?: string;
  EMAIL_FROM?: string;
  /** Segredo. */
  EMAIL_API_KEY?: string;
  /** Cloudflare Turnstile, opcional: chave pública e segredo. */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  /** Segredo dos robôs do GitHub Actions. */
  ROBO_TOKEN?: string;
};

export type Ctx = { Bindings: Env; Variables: { db: BancoMedido; admin?: string } };
export type Contexto = Context<Ctx>;

export function emProducao(env: Env): boolean {
  return env.ENVIRONMENT === "production";
}

/** Erro que pode ser mostrado a quem usa o site, com o texto como está. */
export class ErroDeUso extends Error {
  constructor(
    readonly status: 400 | 401 | 402 | 403 | 404 | 409 | 413 | 429 | 502 | 503,
    mensagem: string,
    readonly detalhes: Record<string, unknown> = {},
  ) {
    super(mensagem);
  }
}
