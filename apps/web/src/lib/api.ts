import type { Nivel, PacoteId } from "@infotech/core";

const jsonHeaders = { "Content-Type": "application/json" };

async function parseJson<T>(res: Response): Promise<T> {
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? res.statusText);
  }
  return data;
}

export async function fetchHealth() {
  const res = await fetch("/health", { credentials: "same-origin" });
  return parseJson<{ ok: boolean; version: string }>(res);
}

export async function fetchCarteira() {
  const res = await fetch("/v1/carteira", { credentials: "same-origin" });
  return parseJson<{
    saldo: number;
    lotes: Array<Record<string, unknown>>;
    extrato: Array<{ id: string; delta: number; tipo: string; produto: string; criado_em: number }>;
  }>(res);
}

export async function fetchPacotes() {
  const res = await fetch("/v1/pacotes", { credentials: "same-origin" });
  return parseJson<{ pacotes: Array<{ id: PacoteId; priceReais: number; credits: number }> }>(res);
}

export async function criarPagamentoPix(pacoteId: PacoteId, idem?: string) {
  const res = await fetch("/v1/pagamentos/pix", {
    method: "POST",
    credentials: "same-origin",
    headers: jsonHeaders,
    body: JSON.stringify({ pacoteId, idem: idem ?? crypto.randomUUID() }),
  });
  return parseJson<{
    pagamentoId: string;
    qrCode: string;
    copiaECola: string;
    valorCentavos: number;
    creditos: number;
  }>(res);
}

export async function simularAprovacaoPix(pagamentoId: string) {
  const res = await fetch(`/v1/pagamentos/${encodeURIComponent(pagamentoId)}/simular-aprovacao`, {
    method: "POST",
    credentials: "same-origin",
    headers: jsonHeaders,
    body: "{}",
  });
  return parseJson<{ ok: boolean; credited: boolean; saldo: number }>(res);
}

export async function comprarLeads(
  itens: Array<{ lead_id: number; nivel: Nivel; pessoa_natural?: boolean }>,
  idem: string,
) {
  const res = await fetch("/v1/compras", {
    method: "POST",
    credentials: "same-origin",
    headers: jsonHeaders,
    body: JSON.stringify({ itens, idem }),
  });
  return parseJson<{ compraId: string; creditos: number; saldo: number }>(res);
}

export async function enviarMensagemIa(mensagem: string) {
  const res = await fetch("/v1/ia/mensagens", {
    method: "POST",
    credentials: "same-origin",
    headers: jsonHeaders,
    body: JSON.stringify({ mensagem }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error ?? "Erro na IA");
  }
  return data as {
    resposta: string;
    usadas: number;
    limite: number;
    modelo: string;
    fontes: string[];
  };
}

export interface LeadRow {
  id: number;
  cnpj: string;
  nome: string;
  bairro: string;
  cnae: string;
  pessoa_natural: boolean;
  score: number;
  lat: number;
  lon: number;
}

export interface LeadsFile {
  uf: string;
  version: string;
  total: number;
  leads: LeadRow[];
}

export async function fetchLeadsLocal(): Promise<LeadsFile> {
  const res = await fetch("/leads.json");
  if (!res.ok) throw new Error("Falha ao carregar leads.json");
  return res.json() as Promise<LeadsFile>;
}

export async function fetchCuboResumo(): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch("/data/v/2026-11/cubo/uf=SP.json.gz");
    if (!res.ok) return null;
    const raw = await res.arrayBuffer();
    const ds = new DecompressionStream("gzip");
    const stream = new Blob([raw]).stream().pipeThrough(ds);
    const text = await new Response(stream).text();
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export interface MercadoFile {
  uf: string;
  cidade: string;
  vertical: string;
  version: string;
  estabelecimentos_total: number;
  mei_total: number;
  bairros: Array<{
    nome: string;
    populacao: number;
    rendaMedia: number;
    estabelecimentos: number;
    mei: number;
    lat?: number;
    lon?: number;
    coefKgPerCapita: number;
    coefReaisPerCapita: number;
  }>;
}

export async function fetchMercadoLocal(): Promise<MercadoFile> {
  const res = await fetch("/mercado.json");
  if (!res.ok) throw new Error("Falha ao carregar mercado.json");
  return res.json() as Promise<MercadoFile>;
}