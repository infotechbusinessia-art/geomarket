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

export type Previa = { linha: number; nome: string; cnpj: string; rua: string | null };

export type Compra = {
  id: string;
  versao: string;
  descricao: string;
  qtd: number;
  creditos: number;
  criada_em: number;
};
