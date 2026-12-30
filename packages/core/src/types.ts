export type Nivel = "essencial" | "completo" | "vertical";

export type PacoteId = "inicial" | "profissional" | "equipe" | "industria";

export interface CreditPackage {
  id: PacoteId;
  priceReais: number;
  credits: number;
}

export interface LeadVitrine {
  id: string;
  cnpj: string;
  razaoSocial: string;
  municipioIbge: string;
  uf: string;
  nivel: Nivel;
  segmentoCnae?: string;
  porte?: string;
  atualizadoEm: string;
}

export interface SimplesMeiFields {
  opcao_mei: string;
  data_exclusao_mei: string;
}