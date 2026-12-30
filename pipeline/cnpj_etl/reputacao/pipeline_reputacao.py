"""
Fila de reputação para o nível Completo.

Fontes grátis: consumidor.gov (CSV), Instagram Graph (token), site próprio.
Scrapers (Maps / RA / IG HTML): desligados por padrão via env.
Ciclo: 30 dias. Prioridade: food service PJ em SP.
"""

from __future__ import annotations

import csv
import json
import logging
import os
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

logger = logging.getLogger(__name__)

CICLO_DIAS = 30
UA = "InfoTechBI-GeoMarketBot/0.1 (+https://infotech.example/bot)"


@dataclass
class LeadRef:
    lead_id: int
    cnpj: str
    uf: str
    cnae: str
    pessoa_natural: bool
    razao: str = ""
    site: str = ""


@dataclass
class ReputationResult:
    lead_id: int
    nota: float
    componentes: List[Dict[str, Any]] = field(default_factory=list)
    sinais: List[Dict[str, Any]] = field(default_factory=list)
    atualizado_em: str = ""
    ciclo_dias: int = CICLO_DIAS


def prioridade(lead: LeadRef) -> int:
    p = 0
    if lead.uf.upper() == "SP":
        p += 100
    if str(lead.cnae).startswith("56"):
        p += 50
    if not lead.pessoa_natural:
        p += 20
    return p


class ReputationEnricher:
    def __init__(
        self,
        consumidor_csv: Optional[Path] = None,
        env: Optional[Dict[str, str]] = None,
    ):
        self.env = env or dict(os.environ)
        self.consumidor_rows = self._load_consumidor(consumidor_csv)
        self.scrape_maps = self.env.get("SCRAPE_GOOGLE_MAPS") == "true"
        self.scrape_ra = self.env.get("SCRAPE_RECLAME_AQUI") == "true"
        self.scrape_ig = self.env.get("SCRAPE_INSTAGRAM") == "true"
        self.ig_token = self.env.get("INSTAGRAM_GRAPH_TOKEN", "")

    def _load_consumidor(self, path: Optional[Path]) -> List[Dict[str, Any]]:
        if path is None or not path.exists():
            return []
        rows = []
        with path.open(encoding="utf-8") as f:
            reader = csv.DictReader(f)
            for r in reader:
                rows.append(r)
        return rows

    def build_queue(self, leads: List[LeadRef]) -> List[LeadRef]:
        return sorted(leads, key=lambda L: (-prioridade(L), L.lead_id))

    def enrich_one(self, lead: LeadRef) -> ReputationResult:
        sinais: List[Dict[str, Any]] = []
        # consumidor.gov match
        for r in self.consumidor_rows:
            cnpj = (r.get("CNPJ") or "").replace(".", "").replace("/", "").replace("-", "")
            if lead.cnpj[:8] in cnpj.replace(" ", "").upper() or cnpj[:8] in lead.cnpj.upper():
                sinais.append(
                    {
                        "fonte": "consumidor_gov",
                        "coletado_em": datetime.now(timezone.utc).isoformat(),
                        "metricas": {
                            "reclamacoes": float(r.get("Total") or 0),
                            "pct_resolvidas": float(r.get("% Resolvidas") or 0),
                            "nota_media": float(r.get("Nota do Consumidor") or 0),
                            "tempo_resposta_dias": float(r.get("Tempo Resposta (dias)") or 0),
                            "periodo": r.get("AnoMes") or "",
                        },
                    }
                )
                break

        if self.ig_token:
            # Token presente: placeholder de chamada Graph (sem rede forçada aqui)
            sinais.append(
                {
                    "fonte": "instagram_graph",
                    "coletado_em": datetime.now(timezone.utc).isoformat(),
                    "metricas": {"status": "token_configured_call_deferred"},
                }
            )
        else:
            logger.info("Instagram Graph desligado: sem INSTAGRAM_GRAPH_TOKEN")

        if self.scrape_maps or self.scrape_ra or self.scrape_ig:
            logger.warning(
                "Scrapers habilitados via env — use ritmo baixo; bloqueio/captcha/429 param a fonte"
            )

        # Score simples alinhado ao pacote TS (só consumidor.gov se presente)
        nota = 50.0
        componentes = []
        for s in sinais:
            if s["fonte"] == "consumidor_gov":
                m = s["metricas"]
                pontos = min(
                    100,
                    (float(m["nota_media"]) / 5) * 60 + (float(m["pct_resolvidas"]) / 100) * 40,
                )
                componentes.append(
                    {
                        "fonte": "consumidor_gov",
                        "peso": 0.35,
                        "pontos": pontos,
                        "resumo": f"Consumidor.gov nota {m['nota_media']}",
                    }
                )
                nota = pontos
        return ReputationResult(
            lead_id=lead.lead_id,
            nota=round(nota, 1),
            componentes=componentes,
            sinais=sinais,
            atualizado_em=datetime.now(timezone.utc).isoformat(),
        )

    def run(self, leads: List[LeadRef], limit: int = 100) -> List[Dict[str, Any]]:
        queue = self.build_queue(leads)[:limit]
        out = []
        for lead in queue:
            res = self.enrich_one(lead)
            out.append(asdict(res))
        return out


def export_json(results: List[Dict[str, Any]], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
