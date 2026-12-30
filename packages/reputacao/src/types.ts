export type FonteReputacao =
  | "consumidor_gov"
  | "instagram_graph"
  | "site_proprio"
  | "google_maps_scrape"
  | "reclame_aqui_scrape"
  | "instagram_scrape";

export interface SinalAgregado {
  fonte: FonteReputacao;
  coletado_em: string; // ISO date
  /** Apenas números / enums — nunca PII */
  metricas: Record<string, number | string | boolean | null>;
}

export interface ExplicacaoComponente {
  fonte: FonteReputacao;
  peso: number;
  pontos: number; // 0–100 contribuição ponderada antes da soma final
  resumo: string;
}

export interface NotaReputacao {
  nota: number; // 0–100
  componentes: ExplicacaoComponente[];
  sinais: SinalAgregado[];
  atualizado_em: string;
  ciclo_dias: number;
}

export interface FetchResult {
  ok: boolean;
  status: number;
  body?: string;
  blocked?: boolean;
  reason?: string;
}

export interface ScraperConfig {
  enabled: boolean;
  dailyLimit: number;
  userAgent: string;
  minDelayMs: number;
  maxDelayMs: number;
}
