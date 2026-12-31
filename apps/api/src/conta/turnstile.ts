import { ErroDeUso, type Contexto } from "../ambiente.js";

/** Confere o Turnstile quando TURNSTILE_SECRET existe. Sem ele, valem só os limites por minuto. */
export async function exigirPessoa(c: Contexto, resposta: unknown, buscar: typeof fetch = fetch): Promise<void> {
  const segredo = c.env.TURNSTILE_SECRET;
  if (!segredo) return;
  const r = await buscar("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ secret: segredo, response: String(resposta ?? ""), remoteip: c.req.header("cf-connecting-ip") }),
  }).catch(() => null);
  const ok = r?.ok && ((await r.json()) as { success?: boolean }).success;
  if (!ok) throw new ErroDeUso(403, "Não conseguimos confirmar que você é uma pessoa. Recarregue a página e tente de novo.");
}
