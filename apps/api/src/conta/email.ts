import { ErroDeUso, type Env } from "../ambiente.js";

type Mensagem = { para: string; assunto: string; texto: string };

/** Provedores com plano grátis. Trocar de um para outro é mudar EMAIL_PROVIDER e EMAIL_API_KEY. */
const PROVEDORES: Record<string, (env: Env, m: Mensagem) => [url: string, headers: Record<string, string>, corpo: unknown]> = {
  brevo: (env, m) => [
    "https://api.brevo.com/v3/smtp/email",
    { "api-key": env.EMAIL_API_KEY! },
    {
      sender: { name: "Geo Market", email: env.EMAIL_FROM },
      to: [{ email: m.para }],
      subject: m.assunto,
      textContent: m.texto,
    },
  ],
  resend: (env, m) => [
    "https://api.resend.com/emails",
    { authorization: `Bearer ${env.EMAIL_API_KEY}` },
    { from: `Geo Market <${env.EMAIL_FROM}>`, to: [m.para], subject: m.assunto, text: m.texto },
  ],
};

export function temEmail(env: Env): boolean {
  return Boolean(env.EMAIL_PROVIDER && PROVEDORES[env.EMAIL_PROVIDER] && env.EMAIL_API_KEY && env.EMAIL_FROM);
}

export async function enviarEmail(env: Env, m: Mensagem, buscar: typeof fetch = fetch): Promise<void> {
  if (!temEmail(env)) throw new ErroDeUso(503, "O envio de e-mail ainda não foi configurado.");
  const [url, headers, corpo] = PROVEDORES[env.EMAIL_PROVIDER!]!(env, m);
  const r = await buscar(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(corpo),
  }).catch(() => null);
  if (!r?.ok) {
    console.error("envio de e-mail recusado", env.EMAIL_PROVIDER, r?.status);
    throw new ErroDeUso(502, "Não foi possível enviar o e-mail agora. Tente de novo em alguns minutos.");
  }
}
