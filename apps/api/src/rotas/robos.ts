import { Hono } from "hono";
import { painelDe } from "../admin/rotas.js";
import { resumoDoDia } from "../admin/painel.js";
import { ErroDeUso, type Ctx } from "../ambiente.js";
import { enviarEmail, temEmail } from "../conta/email.js";
import { gravarControle, lerControles } from "../controle.js";
import { gravarExecucao, gravarLote, MAX_LOTE_BYTES, pendencias } from "../enriquecimento/lote.js";
import type { AccountUsageClient } from "../quotas/accountUsage.js";
import { agora } from "../visitante.js";

/** Comparação em tempo constante sobre o SHA-256 dos dois valores (não vaza tamanho nem prefixo). */
async function segredoIgual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < ba.length; i++) diff |= ba[i]! ^ bb[i]!;
  return diff === 0;
}

/** Teto diário de escritas no D1 somando geocodificador e coletor (condição do revisor). */
export const TETO_ESCRITAS_DIA = 2000;

const inteiro = (v: unknown) => Math.max(0, Math.floor(Number(v)) || 0);
const texto = (v: unknown, tamanho: number) => String(v ?? "").replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, tamanho);

/** Conversa com os robôs do GitHub Actions. Tudo aqui exige o segredo ROBO_TOKEN. */
export function criarRobos(usage: AccountUsageClient) {
  return new Hono<Ctx>()
    .use("/api/robos/*", async (c, next) => {
      const esperado = c.env.ROBO_TOKEN;
      const enviado = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
      // Comparação em tempo constante; nunca registra o header Authorization em log.
      if (!esperado || esperado.length < 24 || !(await segredoIgual(enviado, esperado))) {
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
      if (!frente || !["rodando", "ok", "parcial", "erro", "bloqueada", "desligada", "quebrada"].includes(estado)) {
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
      const cursor = c.req.query("cursor") ?? "";
      if (cursor && !/^[0-9A-Z]{1,14}$/.test(cursor)) throw new ErroDeUso(400, "Cursor inválido.");
      const limite = Math.min(5000, Math.max(1, inteiro(c.req.query("limite")) || 5000));
      const { results } = await c
        .get("db")
        .prepare("SELECT cnpj FROM optout WHERE cnpj > ? ORDER BY cnpj LIMIT ?")
        .bind(cursor, limite + 1)
        .all<{ cnpj: string }>();
      const temMais = results.length > limite;
      const pagina = temMais ? results.slice(0, limite) : results;
      // Pipeline (enriquecimento/carga) lê `cnpjs` para excluir quem pediu remoção.
      return c.json({ cnpjs: pagina.map((r) => r.cnpj), ...(temMais ? { cursor: pagina.at(-1)!.cnpj } : {}) });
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

    /** Coordenadas melhoradas pelo robô Nominatim (natureza 2135 limitada no máximo a bairro). */
    .post("/api/robos/geo", async (c) => {
      const { itens } = await c.req.json<{ itens?: unknown }>();
      if (!Array.isArray(itens) || itens.length > 200) throw new ErroDeUso(400, "Lote de geocodificação inválido (máx 200).");
      const db = c.get("db");
      const ts = agora();
      // Teto de 2.000 escritas por dia (dia da cota: vira às 00:00 UTC = 21h BRT), somando geocodificador e coletor.
      // Cada linha gravada conta 1; ao atingir o teto, para e registra em admin_auditoria.
      const inicioDia = ts - (ts % 86400);
      const usadasHoje = await db
        .prepare("SELECT COALESCE(SUM(CAST(json_extract(para, '$.linhas') AS INTEGER)), 0) AS n FROM admin_auditoria WHERE acao = 'd1.escrita' AND em >= ?")
        .bind(inicioDia)
        .first<{ n: number }>();
      const jaUsadas = Number(usadasHoje?.n ?? 0);
      const restante = Math.max(0, TETO_ESCRITAS_DIA - jaUsadas);
      if (restante <= 0) {
        await db
          .prepare("INSERT INTO admin_auditoria (em, por, acao, de, para) VALUES (?, 'robo', 'd1.teto', NULL, ?)")
          .bind(ts, JSON.stringify({ teto: TETO_ESCRITAS_DIA, usadas: jaUsadas, pedidas: itens.length, parou: true }))
          .all();
        return c.json({ ok: false, gravados: 0, parou: "teto_2000_dia", usadas_hoje: jaUsadas }, 429);
      }
      const permitidos = itens.slice(0, restante);
      let gravados = 0;
      for (const raw of permitidos) {
        if (!raw || typeof raw !== "object") continue;
        const r = raw as Record<string, unknown>;
        const cnpj = String(r.cnpj ?? "").replace(/\D/g, "");
        const uf = String(r.uf ?? "").toUpperCase();
        const lat = Number(r.lat);
        const lon = Number(r.lon);
        const nivelRaw = Math.floor(Number(r.nivel));
        const precisaoRaw = texto(r.precisao, 24) || "nao_localizado";
        const fonte = texto(r.fonte, 24) || "nominatim";
        if (cnpj.length !== 14 || !/^[A-Z]{2}$/.test(uf)) continue;
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -34 || lat > 5.5 || lon < -74.5 || lon > -34) continue;
        if (nivelRaw < 1 || nivelRaw > 5) continue;
        // LGPD: empresário individual (natureza 2135 / pn !== false) fica no máximo em bairro (nivel >= 4).
        const nat = String(r.natureza ?? r.natureza_juridica ?? "").trim();
        const ehEi = r.pn !== false || nat === "2135";
        const nivel = ehEi ? Math.max(4, nivelRaw) : nivelRaw;
        const precisao = ehEi ? (nivel <= 4 ? "bairro" : "municipio") : precisaoRaw;
        await db
          .prepare(
            ehEi
              ? `INSERT INTO geo_enriquecimento (cnpj, uf, lat, lon, nivel, precisao, fonte, atualizado_em)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (cnpj) DO UPDATE SET
                   lat = excluded.lat,
                   lon = excluded.lon,
                   nivel = excluded.nivel,
                   precisao = excluded.precisao,
                   fonte = excluded.fonte,
                   atualizado_em = excluded.atualizado_em`
              : `INSERT INTO geo_enriquecimento (cnpj, uf, lat, lon, nivel, precisao, fonte, atualizado_em)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (cnpj) DO UPDATE SET
                   lat = CASE WHEN excluded.nivel <= geo_enriquecimento.nivel THEN excluded.lat ELSE geo_enriquecimento.lat END,
                   lon = CASE WHEN excluded.nivel <= geo_enriquecimento.nivel THEN excluded.lon ELSE geo_enriquecimento.lon END,
                   nivel = MIN(geo_enriquecimento.nivel, excluded.nivel),
                   precisao = CASE WHEN excluded.nivel <= geo_enriquecimento.nivel THEN excluded.precisao ELSE geo_enriquecimento.precisao END,
                   fonte = CASE WHEN excluded.nivel <= geo_enriquecimento.nivel THEN excluded.fonte ELSE geo_enriquecimento.fonte END,
                   atualizado_em = excluded.atualizado_em`,
          )
          .bind(cnpj, uf, lat, lon, nivel, precisao, fonte, ts)
          .all();
        gravados++;
      }
      await db
        .prepare("INSERT INTO admin_auditoria (em, por, acao, de, para) VALUES (?, 'robo', 'd1.escrita', NULL, ?)")
        .bind(ts, JSON.stringify({ origem: "geo", linhas: gravados, pedidas: itens.length }))
        .all();
      const cortado = permitidos.length < itens.length;
      if (cortado) {
        await db
          .prepare("INSERT INTO admin_auditoria (em, por, acao, de, para) VALUES (?, 'robo', 'd1.teto', NULL, ?)")
          .bind(ts, JSON.stringify({ teto: TETO_ESCRITAS_DIA, usadas: jaUsadas + gravados, pedidas: itens.length, gravadas: permitidos.length, parou: true }))
          .all();
      }
      return c.json({ ok: true, gravados, ...(cortado ? { parou: "teto_2000_dia" } : {}) });
    })
    /** Registro em admin_auditoria de eventos dos robôs que não gravam dados (ex.: Workers AI desligado pelo teto de neurônios). */
    .post("/api/robos/auditoria", async (c) => {
      const p = await c.req.json<{ acao?: unknown; dados?: unknown }>();
      const acao = texto(p.acao, 40);
      if (!["workers_ai.teto"].includes(acao)) throw new ErroDeUso(400, "Ação de auditoria inválida.");
      const d = p.dados && typeof p.dados === "object" ? (p.dados as Record<string, unknown>) : {};
      const para = {
        teto_neuronios: inteiro(d.teto_neuronios),
        usados: Math.max(0, Number(d.usados) || 0),
        dia: texto(d.dia, 10),
      };
      await c
        .get("db")
        .prepare("INSERT INTO admin_auditoria (em, por, acao, de, para) VALUES (?, 'robo', ?, NULL, ?)")
        .bind(agora(), acao, JSON.stringify(para))
        .all();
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
