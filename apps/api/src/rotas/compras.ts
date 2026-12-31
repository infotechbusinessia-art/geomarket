import {
  gerarCsv,
  gerarXlsx,
  LEVEL_CREDITS,
  MAX_EMPRESAS_POR_COMPRA,
  type Celula,
} from "@infotech/core";
import { Hono } from "hono";
import { ErroDeUso, type Contexto, type Ctx } from "../ambiente.js";
import { agora, contaExistente, garantirConta, sha256Hex } from "../visitante.js";
import { debito, saldoDaConta } from "../wallet.js";

type Compra = {
  id: string;
  versao: string;
  filtros_json: string | null;
  qtd_leads: number;
  creditos: number;
  criada_em: number;
};

const PORTES: Record<string, string> = {
  "00": "Não informado",
  "01": "Microempresa",
  "03": "Pequeno porte",
  "05": "Médio ou grande porte",
};

const COLUNAS = [
  "CNPJ",
  "Razão social",
  "Nome fantasia",
  "Telefone",
  "E-mail",
  "Atividade",
  "CNAE",
  "Endereço",
  "Bairro",
  "Cidade",
  "UF",
  "CEP",
  "Porte",
  "Abertura",
  "Tipo",
];

function resumo(compra: Compra) {
  return {
    id: compra.id,
    descricao: (JSON.parse(compra.filtros_json || "{}") as { resumo?: string }).resumo ?? "Empresas",
    qtd: compra.qtd_leads,
    creditos: compra.creditos,
    criada_em: compra.criada_em,
    versao: compra.versao,
  };
}

/** "Alimentação em Campinas e mais 2 cidades" */
function descrever(leads: Array<{ cidade: string; atividade: string }>): string {
  const maisComum = (nomes: string[]) => {
    const n = new Map<string, number>();
    nomes.forEach((x) => n.set(x, (n.get(x) ?? 0) + 1));
    return [...n].sort((a, b) => b[1] - a[1]).map(([nome]) => nome);
  };
  const parte = (nomes: string[], um: string, varios: string) => {
    const resto = nomes.length - 1;
    return `${nomes[0]}${resto ? ` e mais ${resto} ${resto === 1 ? um : varios}` : ""}`;
  };
  const atividades = parte(maisComum(leads.map((l) => l.atividade)), "atividade", "atividades");
  const cidades = parte(maisComum(leads.map((l) => l.cidade)), "cidade", "cidades");
  return `${atividades} · ${cidades}`;
}

async function compraDoVisitante(c: Contexto) {
  const db = c.get("db");
  const conta = await contaExistente(c, db);
  const compra = conta
    ? await db
        .prepare("SELECT * FROM compra WHERE id = ? AND conta_id = ?")
        .bind(c.req.param("id"), conta)
        .first<Compra>()
    : null;
  if (!conta || !compra) throw new ErroDeUso(404, "Compra não encontrada neste aparelho.");
  return { conta, compra };
}

type Entrega = {
  cnpj: string;
  razao: string | null;
  fantasia: string | null;
  telefone: string | null;
  email: string | null;
  atividade: string;
  cnae: string;
  logradouro: string | null;
  numero: string | null;
  bairro: string | null;
  cidade: string;
  uf: string;
  cep: string | null;
  porte: string | null;
  abertura: string | null;
  cnpj_mascara: string;
  pessoa_natural: number;
};

/** Empresas da compra que continuam disponíveis: quem pediu para sair não é mais entregue. */
async function entregar(c: Contexto, conta: string, compraId: string): Promise<Entrega[]> {
  const { results } = await c
    .get("db")
    .prepare(
      `SELECT e.*, v.atividade, v.cnae, v.bairro, v.cidade, v.uf, v.porte, v.abertura,
              v.cnpj_mascara, v.pessoa_natural
         FROM compra_item i
         JOIN entrega_lead e ON e.cnpj = i.cnpj
         JOIN vitrine_lead v ON v.lead_id = e.lead_id
        WHERE i.conta_id = ? AND i.compra_id = ? AND v.oculto = 0
        ORDER BY v.cidade, e.razao`,
    )
    .bind(conta, compraId)
    .all<Entrega>();
  return results;
}

function linha(e: Entrega): Celula[] {
  const ei = Boolean(e.pessoa_natural);
  return [
    ei ? e.cnpj_mascara : cnpjFormatado(e.cnpj),
    e.razao,
    e.fantasia,
    ei ? null : telefoneFormatado(e.telefone),
    ei ? null : e.email,
    e.atividade,
    `${e.cnae.slice(0, 4)}-${e.cnae[4]}/${e.cnae.slice(5)}`,
    [e.logradouro, ei ? null : e.numero].filter(Boolean).join(", "),
    e.bairro,
    e.cidade,
    e.uf,
    e.cep,
    PORTES[e.porte ?? "00"] ?? "Não informado",
    e.abertura?.replace(/^(\d{4})(\d{2})(\d{2})$/, "$3/$2/$1"),
    ei ? "Empresário individual (sem contato)" : "Empresa",
  ];
}

function cnpjFormatado(c: string): string {
  return `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}`;
}

function telefoneFormatado(t: string | null): string | null {
  return t && `(${t.slice(0, 2)}) ${t.slice(2, -4)}-${t.slice(-4)}`;
}

export const compras = new Hono<Ctx>()
  .post("/v1/compras", async (c) => {
    const db = c.get("db");
    const corpo = await c.req.json<{
      itens?: Array<{ lead_id: number; nivel?: string }>;
      idem?: string;
    }>();
    const itens = corpo.itens ?? [];
    const ids = [...new Set(itens.map((i) => i.lead_id))];
    if (!ids.length || ids.length > MAX_EMPRESAS_POR_COMPRA || !ids.every(Number.isSafeInteger)) {
      throw new ErroDeUso(400, `Escolha de 1 a ${MAX_EMPRESAS_POR_COMPRA} empresas por compra.`);
    }
    if (itens.some((i) => i.nivel && i.nivel !== "essencial")) {
      throw new ErroDeUso(400, "Por enquanto só existe a ficha Essencial.");
    }
    if (!/^[\w-]{8,64}$/.test(corpo.idem ?? "")) {
      throw new ErroDeUso(400, "Identificador da compra inválido.");
    }

    const conta = await garantirConta(c, db);
    const id = (await sha256Hex(`${conta}:${corpo.idem}`)).slice(0, 32);
    const jaFeita = async () => {
      const compra = await db
        .prepare("SELECT * FROM compra WHERE id = ?")
        .bind(id)
        .first<Compra>();
      return (
        compra && { compra: resumo(compra), repetida: true, saldo: await saldoDaConta(db, conta) }
      );
    };
    const repetida = await jaFeita();
    if (repetida) return c.json(repetida);

    const { results: leads } = await db
      .prepare(
        `SELECT v.lead_id AS id, v.cidade, v.atividade, e.cnpj, i.cnpj IS NOT NULL AS comprada
           FROM vitrine_lead v
           JOIN entrega_lead e ON e.lead_id = v.lead_id
           LEFT JOIN compra_item i ON i.conta_id = ? AND i.cnpj = e.cnpj
          WHERE v.lead_id IN (SELECT value FROM json_each(?)) AND v.oculto = 0`,
      )
      .bind(conta, JSON.stringify(ids))
      .all<{ id: number; cidade: string; atividade: string; cnpj: string; comprada: number }>();

    if (leads.length < ids.length) {
      const achadas = new Set(leads.map((l) => l.id));
      throw new ErroDeUso(409, "Algumas empresas saíram da base. Confira o carrinho.", {
        indisponiveis: ids.filter((x) => !achadas.has(x)),
      });
    }
    const novas = leads.filter((l) => !l.comprada);
    if (!novas.length) {
      throw new ErroDeUso(409, "Você já comprou estas empresas. O arquivo está em Compras.", {
        indisponiveis: ids,
      });
    }

    const creditos = novas.length * LEVEL_CREDITS.essencial;
    const instrucoes = await debito(db, {
      contaId: conta,
      creditos,
      produto: "lead_essencial",
      referencia: id,
      idem: id,
    });
    if (!instrucoes) {
      throw new ErroDeUso(402, "Créditos insuficientes.", {
        saldo: await saldoDaConta(db, conta),
        necessario: creditos,
      });
    }

    const compra: Compra = {
      id,
      versao: c.env.DATA_VERSION ?? "",
      filtros_json: JSON.stringify({ resumo: descrever(novas) }),
      qtd_leads: novas.length,
      creditos,
      criada_em: agora(),
    };
    try {
      await db.batch([
        ...instrucoes,
        db
          .prepare(
            `INSERT INTO compra (id, conta_id, usuario_id, versao, filtros_json, qtd_leads, creditos, bitmap_key, criada_em)
             VALUES (?, ?, ?, ?, ?, ?, ?, '', ?)`,
          )
          .bind(
            id,
            conta,
            conta,
            compra.versao,
            compra.filtros_json,
            compra.qtd_leads,
            creditos,
            compra.criada_em,
          ),
        db
          .prepare(
            "INSERT INTO compra_item (conta_id, cnpj, compra_id) SELECT ?, value, ? FROM json_each(?)",
          )
          .bind(conta, id, JSON.stringify(novas.map((l) => l.cnpj))),
      ]);
    } catch (erro) {
      // Dois cliques ao mesmo tempo: a transação que perdeu não debita nada.
      const vencedora = await jaFeita();
      if (vencedora) return c.json(vencedora);
      console.error("compra não concluída", erro);
      throw new ErroDeUso(409, "Seu saldo mudou durante a compra. Nada foi debitado; tente de novo.");
    }
    return c.json({
      compra: resumo(compra),
      ja_compradas: leads.length - novas.length,
      saldo: await saldoDaConta(db, conta),
    });
  })

  .get("/v1/compras", async (c) => {
    const db = c.get("db");
    const conta = await contaExistente(c, db);
    if (!conta) return c.json({ compras: [] });
    const { results } = await db
      .prepare("SELECT * FROM compra WHERE conta_id = ? ORDER BY criada_em DESC LIMIT 100")
      .bind(conta)
      .all<Compra>();
    return c.json({ compras: results.map(resumo) });
  })

  .get("/v1/compras/:id", async (c) => {
    const { conta, compra } = await compraDoVisitante(c);
    const linhas = (await entregar(c, conta, compra.id)).map(linha);
    return c.json({
      compra: resumo(compra),
      colunas: COLUNAS,
      empresas: linhas,
      indisponiveis: compra.qtd_leads - linhas.length,
    });
  })

  .get("/v1/compras/:id/arquivo", async (c) => {
    const formato = c.req.query("formato") ?? "csv";
    if (formato !== "csv" && formato !== "xlsx") throw new ErroDeUso(400, "Formato inválido.");
    const { conta, compra } = await compraDoVisitante(c);
    const linhas = (await entregar(c, conta, compra.id)).map(linha);
    const dia = new Date(compra.criada_em * 1000).toISOString().slice(0, 10);
    const corpo =
      formato === "csv" ? gerarCsv(COLUNAS, linhas) : gerarXlsx("Empresas", COLUNAS, linhas);
    return new Response(corpo as BodyInit, {
      headers: {
        "content-type":
          formato === "csv"
            ? "text/csv; charset=utf-8"
            : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="geomarket-${dia}-${linhas.length}-empresas.${formato}"`,
        "cache-control": "private, no-store",
      },
    });
  });
