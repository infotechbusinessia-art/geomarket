import { stripPersonFields } from "../guards.js";
import type { SinalAgregado } from "../types.js";

export type ToneLabel = "positivo" | "neutro" | "negativo" | "indefinido";

/**
 * Heurística local (sem rede). Em produção, Workers AI classifica o tom;
 * aqui há fallback determinístico para testes offline.
 */
export function extractSiteSignals(
  html: string,
  aiTone?: ToneLabel,
): SinalAgregado {
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ");
  const words = text.toLowerCase();
  let tone: ToneLabel = aiTone ?? "indefinido";
  if (!aiTone) {
    const pos = (words.match(/ótim|excelen|bem-vind|qualidade|sazonal|contempor/g) || []).length;
    const neg = (words.match(/péssim|horrív|reclam|problema|demora/g) || []).length;
    tone = pos > neg + 1 ? "positivo" : neg > pos + 1 ? "negativo" : "neutro";
  }

  const metricas = stripPersonFields({
    tom: tone,
    tem_https_hint: html.toLowerCase().includes("https") || html.includes("contato@"),
    tamanho_texto: Math.min(text.trim().length, 50_000),
  });

  return {
    fonte: "site_proprio",
    coletado_em: new Date().toISOString(),
    metricas,
  };
}

/** Stub do prompt para Workers AI — só números/tom, sem PII de depoimentos. */
export function buildWorkersAiTonePrompt(cleanText: string): string {
  const clipped = cleanText.slice(0, 900).replace(/\s+/g, " ");
  return `Classifique o tom institucional do site da empresa em positivo|neutro|negativo. Responda só a palavra. Texto: ${clipped}`;
}
