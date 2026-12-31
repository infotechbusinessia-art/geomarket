import { Hono } from "hono";
import { painelDe } from "../admin/rotas.js";
import { resumoDoDia } from "../admin/painel.js";
import { ErroDeUso, type Ctx } from "../ambiente.js";
import { enviarEmail, temEmail } from "../conta/email.js";
import { gravarControle, lerControles } from "../controle.js";
import { gravarExecucao, gravarLote, MAX_LOTE_BYTES, pendencias } from "../enriquecimento/lote.js";
import type { AccountUsageClient } from "../quotas/accountUsage.js";
import { agora, sha256Hex } from "../visitante.js";

const inteiro = (v: unknown) => Math.max(0, Math.floor(Number(v)) || 0);
const texto = (v: unknown, tamanho: number) => String(v ?? "").replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, tamanho);

/** Conversa com os robôs do GitHub Actions. Tudo aqui exige o segredo ROBO_TOKEN. */
export function criarRobos(usage: AccountUsageClient) {
  return new Hono<Ctx>()
    .use("/api/robos/*", async (c, next) => {
      const esperado = c.env.ROBO_TOKEN;
      const enviado = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
      // Comparar os hashes não revela, pelo tempo de resposta, quanto do segredo está certo.
      if (!esperado || esperado.length < 24 || (await sha256Hex(enviado)) !== (await sha256Hex(esperado))) {
        throw new ErroDeUso(401, "Robô não autorizado.");
      }
      await next();
    })
    .get("/api/robos/controle", async (c) => c.json(await lerControles(c.get("db"))))
    /** Marca um pedido de reprocessamento como atendido, se ninguém pediu de novo nesse meio tempo. */
    .post("/api/robos/atendido", async (c) => {
      const { chave, valor } = await c.req.json<{ chave?: unknown; valor?: unknown }>();
      const db = c.get("db");
      const nome = texto(chave, 40);
      if (nome.startsWith("reprocessar:") && (await lerControles(db))[nome] === String(valor)) {
        await gravarControle(db, nome, "0", "robô");
      }
      return c.json({ ok: true });
    })
    .post("/api/robos/progresso", async (c) => {
      const p = await c.req.json<Record<string, unknown>>();
      const frente = texto(p.frente, 40);
      const estado = texto(p.estado, 20);
      // quebrada = autoteste/fonte morta; ultimo_sucesso pode vir null do robô.
      if (!frente || !["rodando", "ok", "erro", "bloqueada", "desligada", "quebrada"].includes(estado)) {
        throw new ErroDeUso(400, "Progresso inválido.");
      }
      const ts = agora();
      let ultimo: number | null = null;
      if (p.ultimo_sucesso === null || p.ultimo_sucesso === undefined || p.ultimo_sucesso === "") {
        // null explícito do robô: não inventar timestamp (COALESCE no UPDATE preserva o anterior só se excluded for null — aqui gravamos null de propósito em quebrada/erro).
        ultimo =
          estado === "ok" || (estado === "rodando" && inteiro(p.feitos))
            ? ts
            : estado === "quebrada" || estado === "erro" || estado === "desligada" || estado === "bloqueada"
              ? null
              : null;
      } else {
        const n = Number(p.ultimo_sucesso);
        ultimo = Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
      }
      if (estado === "ok" && ultimo == null) ultimo = ts;
      await c
        .get("db")
        .prepare(
          `INSERT INTO robo (frente, uf, estado, fila, feitos, achados, erros, bloqueios, por_minuto, detalhe, ultimo_sucesso, atualizado_em)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (frente, uf) DO UPDATE SET estado = excluded.estado, fila = excluded.fila, feitos = excluded.feitos,
             achados = excluded.achados, erros = excluded.erros, bloqueios = excluded.bloqueios, por_minuto = excluded.por_minuto,
             detalhe = excluded.detalhe,
             ultimo_sucesso = COALESCE(excluded.ultimo_sucesso, ultimo_sucesso),
             atualizado_em = excluded.atualizado_em`,
        )
        .bind(
          frente,
          /^[A-Z]{2}$/.test(String(p.uf)) ? p.uf : "",
          estado,
          inteiro(p.fila),
          inteiro(p.feitos),
          inteiro(p.achados),
          inteiro(p.erros),
          inteiro(p.bloqueios),
          Math.max(0, Number(p.por_minuto) || 0),
          texto(p.detalhe, 160),
          ultimo,
          ts,
        )
        .all();
      return c.json({ ok: true, controles: await lerControles(c.get("db")) });
    })
    /** Quem pediu para sair, para a próxima carga nem incluir. */
    .get("/api/robos/optout", async (c) => {
      const { results } = await c.get("db").prepare("SELECT cnpj FROM optout ORDER BY cnpj").all<{ cnpj: string }>();
      // Pipeline (enriquecimento/carga) lê `cnpjs` para excluir quem pediu remoção.
      return c.json({ cnpjs: results.map((r) => r.cnpj) });
    })
    /** Resultado do enriquecimento, para o admin consultar. O arquivo completo continua cifrado na release. */
    .post("/api/robos/enriquecimento", async (c) => {
      const corpo = await c.req.text();
      // O limite geral olha o cabeçalho, que pode faltar.
      if (corpo.length > MAX_LOTE_BYTES) throw new ErroDeUso(413, "Lote grande demais.");
      return c.json(await gravarLote(c.get("db"), JSON.parse(corpo)));
    })
    .post("/api/robos/execucao", async (c) => {
      await gravarExecucao(c.get("db"), await c.req.json());
      return c.json({ ok: true });
    })
    /** Correções de subtipo e pedidos de reprocessamento feitos no admin. */
    .get("/api/robos/pendencias", async (c) => c.json(await pendencias(c.get("db"))))
    .post("/api/robos/resumo", async (c) => {
      const resumo = resumoDoDia(await painelDe(c, usage));
      const donos = (c.env.ADMIN_EMAILS ?? "").split(/[,;\s]+/).filter((e) => e.includes("@"));
      if (!temEmail(c.env) || !donos.length) return c.json({ enviado: false, texto: resumo });
      for (const para of donos) {
        await enviarEmail(c.env, { para, assunto: resumo.split("\n")[0]!, texto: resumo });
      }
      return c.json({ enviado: true, texto: resumo });
    });
}
