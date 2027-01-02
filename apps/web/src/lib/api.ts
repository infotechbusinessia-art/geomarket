export class ErroApi extends Error {
  constructor(
    readonly status: number,
    mensagem: string,
    readonly dados: Record<string, unknown> = {},
  ) {
    super(mensagem);
  }
}

export async function api<T>(caminho: string, corpo?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(caminho, {
      method: corpo === undefined ? "GET" : "POST",
      headers: corpo === undefined ? {} : { "content-type": "application/json" },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
  } catch {
    throw new ErroApi(0, "Sem conexão. Confira a internet e tente de novo.");
  }
  const dados = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok) {
    throw new ErroApi(
      r.status,
      typeof dados.error === "string" ? dados.error : "O serviço não respondeu. Tente de novo.",
      dados,
    );
  }
  return dados as T;
}

export function mensagemDe(erro: unknown): string {
  return erro instanceof ErroApi ? erro.message : "Algo deu errado. Tente de novo.";
}

export type ReputacaoPrevia = { nota: number; avaliacoes: number | null; fonte: string; url: string | null };
export type GeoPrevia = { nivel: number; precisao: string; fonte: string };
export type SinaisPrevia = { whatsapp: boolean; delivery: string[]; tech: string[]; horario: string | null; redes: string[] };
export type Previa = {
  linha: number;
  nome: string;
  cnpj: string;
  tipo?: string | null;
  rua: string | null;
  reputacao?: ReputacaoPrevia | null;
  /** Sinal de funcionamento pela data da avaliação mais recente ou por "permanentemente fechado". */
  atividade?: { situacao: "ativa" | "incerta" | "possivelmente_fechada" | "fechada"; ultima_avaliacao: string | null } | null;
  geo?: GeoPrevia | null;
  capital?: number | null;
  unidades?: number;
  simples?: boolean;
  sinais?: SinaisPrevia | null;
  /** Site e cardápio achados pelos robôs (só que existem; o endereço vem na compra). */
  site?: boolean;
  cardapio?: boolean;
  /** Só vem quando o servidor liberou o nome: admin logado, ou empresa já comprada pela conta. */
  aberto?: "admin" | "compra";
  razao?: string | null;
  fantasia?: string | null;
};

export type Compra = {
  id: string;
  versao: string;
  descricao: string;
  qtd: number;
  creditos: number;
  criada_em: number;
  /** admin: compra feita pelo admin, sem débito de crédito. */
  tipo?: "admin" | "cliente";
};
