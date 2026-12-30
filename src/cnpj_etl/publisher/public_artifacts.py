"""
Gera artefatos públicos versionados para o R2.

Layout (seção 5.0 do plano):
  v/{AAAA-MM}/vitrine/uf={UF}/cnae2={NN}/part-0.parquet
  v/{AAAA-MM}/blobs/uf={UF}/cnae2={NN}/part-0.bin
  v/{AAAA-MM}/cubo/uf={UF}.json.gz
  v/{AAAA-MM}/mercado/cubo_estab/uf={UF}.json.gz
  v/{AAAA-MM}/manifest.json
  current.json
  seo/{uf}/{municipio}/{segmento}.html
"""

from __future__ import annotations

import gzip
import hashlib
import json
import logging
import os
import struct
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

logger = logging.getLogger(__name__)

NIVEL_ESSENCIAL = 0
NIVEL_COMPLETO = 1
NIVEL_VERTICAL = 2


def _mask_cnpj(cnpj: str) -> str:
    c = cnpj.upper()
    if len(c) < 14:
        return c
    return f"{c[:2]}.***.***/{c[8:12]}-**"


def _mask_nome(nome: str, pessoa_natural: bool) -> str:
    if pessoa_natural:
        return "Empresário individual — food service"
    if not nome:
        return "Estabelecimento"
    visible = max(1, int(len(nome) * 0.4))
    return nome[:visible] + ("*" * max(0, len(nome) - visible))


def _derive_key(secret: bytes, version: str, lead_id: int, nivel: str) -> bytes:
    info = f"{lead_id}|{nivel}".encode("utf-8")
    return HKDF(
        algorithm=SHA256(),
        length=32,
        salt=version.encode("utf-8"),
        info=info,
    ).derive(secret)


def _encrypt(secret: bytes, version: str, lead_id: int, nivel: str, plaintext: bytes) -> bytes:
    key = _derive_key(secret, version, lead_id, nivel)
    nonce = os.urandom(12)
    ct = AESGCM(key).encrypt(nonce, plaintext, None)
    return nonce + ct


class PublicArtifactsPublisher:
    """Empacota a base vendável em arquivos públicos versionados."""

    def __init__(
        self,
        output_dir: Path,
        version: str,
        version_secret: Optional[bytes] = None,
    ):
        self.output_dir = Path(output_dir)
        self.version = version  # YYYY-MM
        self.version_secret = version_secret or hashlib.sha256(
            f"dev-secret-{version}".encode()
        ).digest()
        self.version_dir = self.output_dir / "v" / version
        self.stats: Dict[str, Any] = {
            "leads_vitrine": 0,
            "mei_agregados": 0,
            "pessoa_natural": 0,
            "arquivos": [],
            "max_file_bytes": 0,
        }

    def publish_from_rows(
        self,
        vendaveis: List[Dict[str, Any]],
        agregados_mercado: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        """Gera todos os artefatos a partir de linhas já filtradas (LGPD)."""
        self.version_dir.mkdir(parents=True, exist_ok=True)

        # Portas de qualidade
        self._gate_mei_zero(vendaveis)
        self._gate_pessoa_natural(vendaveis)

        vitrine_rows, blob_index = self._build_vitrine_and_blobs(vendaveis)
        self._write_cubo(vitrine_rows)
        self._write_mercado_cubo(agregados_mercado or self._fallback_mercado(vendaveis))
        self._write_seo_pages(vitrine_rows)
        manifest = self._write_manifest(vitrine_rows)
        self._write_current(manifest)
        return {
            "version": self.version,
            "manifest": manifest,
            "stats": self.stats,
            "version_secret_hex": self.version_secret.hex(),
        }

    def _gate_mei_zero(self, rows: List[Dict[str, Any]]) -> None:
        for row in rows:
            if row.get("mei") or row.get("opcao_mei") == "S":
                raise ValueError(
                    "Porta MEI zero falhou: registro MEI na base vendável "
                    f"(cnpj={row.get('cnpj_completo')})"
                )

    def _gate_pessoa_natural(self, rows: List[Dict[str, Any]]) -> None:
        for row in rows:
            if not row.get("pessoa_natural"):
                continue
            for field in ("telefone_1", "telefone_2", "email", "numero"):
                if str(row.get(field) or "").strip():
                    raise ValueError(
                        "Porta Pessoa natural falhou: campo pessoal presente "
                        f"({field}) em {row.get('cnpj_completo')}"
                    )

    def _build_vitrine_and_blobs(
        self, vendaveis: List[Dict[str, Any]]
    ) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        import pyarrow as pa
        import pyarrow.parquet as pq

        by_part: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
        vitrine_all: List[Dict[str, Any]] = []
        blob_index: List[Dict[str, Any]] = []

        for idx, raw in enumerate(vendaveis, start=1):
            pessoa_natural = bool(raw.get("pessoa_natural"))
            uf = (raw.get("uf") or "SP").upper()
            cnae = str(raw.get("cnae_fiscal_principal") or raw.get("cnae") or "0000000")
            cnae2 = cnae[:2]
            cnpj = raw.get("cnpj_completo") or ""
            fantasia = raw.get("nome_fantasia") or ""

            lead = {
                "lead_id": idx,
                "cnpj_mascara": _mask_cnpj(cnpj),
                "nome_mascara": _mask_nome(fantasia, pessoa_natural),
                "uf": uf,
                "municipio_ibge": int(raw.get("municipio") or 0) if str(raw.get("municipio") or "").isdigit() else 0,
                "bairro": raw.get("bairro") or "",
                "setor": raw.get("setor") or f"SETOR-{uf}-{raw.get('bairro', 'X')[:8]}",
                "lat3": float(raw.get("lat3") or (-23.550 if pessoa_natural else -23.551)),
                "lon3": float(raw.get("lon3") or (-46.633 if pessoa_natural else -46.634)),
                "cnae": cnae,
                "porte": raw.get("porte_empresa") or raw.get("porte") or "05",
                "natureza": raw.get("natureza_juridica") or raw.get("natureza") or "",
                "pessoa_natural": pessoa_natural,
                "simples": bool(raw.get("simples")),
                "abertura": raw.get("data_inicio_atividade") or "",
                "matriz": (raw.get("matriz_filial") or "1") == "1",
                "filiais": 0,
                "score": int(raw.get("score") or 70),
                "gatilhos": 0,
                "niveis": 0b001,  # Essencial disponível no MVP
                "cat_bits": 0,
                "blob_k": 0,
                "blob_off": 0,
                "blob_len": 0,
            }

            essencial = {
                "cnpj": cnpj if not pessoa_natural else cnpj[:8] + "****" + cnpj[-2:],
                "razao": "EMPRESARIO INDIVIDUAL" if pessoa_natural else (raw.get("razao_social") or fantasia),
                "fantasia": lead["nome_mascara"] if pessoa_natural else fantasia,
                "cnae": cnae,
                "uf": uf,
                "municipio": raw.get("municipio") or "",
                "bairro": raw.get("bairro") or "",
                "cep": (raw.get("cep") or "")[:5] if pessoa_natural else (raw.get("cep") or ""),
                "email": "" if pessoa_natural else (raw.get("email") or ""),
                "telefone": "" if pessoa_natural else f"{raw.get('ddd_1', '')}{raw.get('telefone_1', '')}",
                "logradouro": raw.get("logradouro") or "",
                "numero": "" if pessoa_natural else (raw.get("numero") or ""),
            }
            payload = json.dumps(essencial, ensure_ascii=False).encode("utf-8")
            encrypted = _encrypt(
                self.version_secret, self.version, idx, "essencial", payload
            )

            key = (uf, cnae2)
            by_part.setdefault(key, []).append(
                {"lead": lead, "encrypted": encrypted, "raw": raw}
            )
            if pessoa_natural:
                self.stats["pessoa_natural"] += 1

        for (uf, cnae2), items in sorted(by_part.items()):
            blob_buf = bytearray()
            vitrine_part: List[Dict[str, Any]] = []
            for item in items:
                lead = item["lead"]
                enc = item["encrypted"]
                lead["blob_k"] = 0
                lead["blob_off"] = len(blob_buf)
                lead["blob_len"] = len(enc)
                # length-prefixed segment
                blob_buf.extend(struct.pack(">I", len(enc)))
                blob_buf.extend(enc)
                vitrine_part.append(lead)
                vitrine_all.append(lead)
                blob_index.append(
                    {
                        "lead_id": lead["lead_id"],
                        "blob_off": lead["blob_off"],
                        "blob_len": lead["blob_len"],
                    }
                )

            vit_dir = self.version_dir / "vitrine" / f"uf={uf}" / f"cnae2={cnae2}"
            blob_dir = self.version_dir / "blobs" / f"uf={uf}" / f"cnae2={cnae2}"
            vit_dir.mkdir(parents=True, exist_ok=True)
            blob_dir.mkdir(parents=True, exist_ok=True)

            table = pa.Table.from_pylist(vitrine_part)
            vit_path = vit_dir / "part-0.parquet"
            pq.write_table(table, vit_path, compression="zstd")
            blob_path = blob_dir / "part-0.bin"
            blob_path.write_bytes(bytes(blob_buf))

            for path in (vit_path, blob_path):
                size = path.stat().st_size
                if size > 256 * 1024 * 1024:
                    raise ValueError(f"Arquivo acima de 256 MB: {path} ({size})")
                self.stats["max_file_bytes"] = max(self.stats["max_file_bytes"], size)
                self.stats["arquivos"].append(
                    {
                        "path": str(path.relative_to(self.output_dir)),
                        "bytes": size,
                        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                    }
                )

        self.stats["leads_vitrine"] = len(vitrine_all)
        return vitrine_all, blob_index

    def _write_cubo(self, vitrine: List[Dict[str, Any]]) -> None:
        cubo: Dict[str, Any] = {"uf": {}, "versao": self.version}
        for lead in vitrine:
            uf = lead["uf"]
            cubo["uf"].setdefault(uf, {"total": 0, "por_cnae2": {}, "por_municipio": {}, "pessoa_natural": 0})
            bucket = cubo["uf"][uf]
            bucket["total"] += 1
            c2 = lead["cnae"][:2]
            bucket["por_cnae2"][c2] = bucket["por_cnae2"].get(c2, 0) + 1
            mun = str(lead["municipio_ibge"])
            bucket["por_municipio"][mun] = bucket["por_municipio"].get(mun, 0) + 1
            if lead["pessoa_natural"]:
                bucket["pessoa_natural"] += 1

        for uf, data in cubo["uf"].items():
            out = self.version_dir / "cubo" / f"uf={uf}.json.gz"
            out.parent.mkdir(parents=True, exist_ok=True)
            payload = json.dumps({"uf": uf, **data}, ensure_ascii=False).encode("utf-8")
            out.write_bytes(gzip.compress(payload))
            self.stats["arquivos"].append(
                {
                    "path": str(out.relative_to(self.output_dir)),
                    "bytes": out.stat().st_size,
                    "sha256": hashlib.sha256(out.read_bytes()).hexdigest(),
                }
            )

    def _fallback_mercado(self, vendaveis: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        # Contagens agregadas (com slot para MEI) a partir dos vendáveis + zeros MEI
        agg: Dict[Tuple[str, str, str], Dict[str, int]] = {}
        for row in vendaveis:
            uf = row.get("uf") or "SP"
            bairro = row.get("bairro") or "DESCONHECIDO"
            cnae2 = str(row.get("cnae_fiscal_principal") or row.get("cnae") or "00")[:2]
            key = (uf, bairro, cnae2)
            slot = agg.setdefault(key, {"total": 0, "mei": 0, "vendaveis": 0})
            slot["total"] += 1
            slot["vendaveis"] += 1
        # Inclui MEI agregados fictícios apenas se fornecidos via stats externos
        return [
            {
                "uf": uf,
                "bairro": bairro,
                "cnae2": cnae2,
                "total": vals["total"] + vals.get("mei", 0),
                "mei": vals.get("mei", 0),
                "vendaveis": vals["vendaveis"],
            }
            for (uf, bairro, cnae2), vals in agg.items()
        ]

    def _write_mercado_cubo(self, agregados: List[Dict[str, Any]]) -> None:
        by_uf: Dict[str, List[Dict[str, Any]]] = {}
        for row in agregados:
            by_uf.setdefault(row["uf"], []).append(row)
            self.stats["mei_agregados"] += int(row.get("mei") or 0)

        for uf, rows in by_uf.items():
            out = self.version_dir / "mercado" / "cubo_estab" / f"uf={uf}.json.gz"
            out.parent.mkdir(parents=True, exist_ok=True)
            payload = json.dumps({"uf": uf, "setores": rows}, ensure_ascii=False).encode(
                "utf-8"
            )
            out.write_bytes(gzip.compress(payload))
            self.stats["arquivos"].append(
                {
                    "path": str(out.relative_to(self.output_dir)),
                    "bytes": out.stat().st_size,
                    "sha256": hashlib.sha256(out.read_bytes()).hexdigest(),
                }
            )

    def _write_seo_pages(self, vitrine: List[Dict[str, Any]]) -> None:
        # Uma página pública por UF×segmento food service
        counts: Dict[Tuple[str, str], int] = {}
        for lead in vitrine:
            if lead["cnae"][:2] != "56":
                continue
            key = (lead["uf"].lower(), "food-service")
            counts[key] = counts.get(key, 0) + 1

        for (uf, segmento), total in counts.items():
            path = self.output_dir / "seo" / uf / "sao-paulo" / f"{segmento}.html"
            path.parent.mkdir(parents=True, exist_ok=True)
            html = f"""<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>Info Tech BI Geo Market — {segmento} em São Paulo</title>
  <meta name="description" content="Leads e potencial de mercado de {segmento} em SP. Fonte: Receita Federal {self.version}." />
</head>
<body>
  <header><strong>Info Tech BI Geo Market</strong></header>
  <main>
    <h1>Food service em São Paulo</h1>
    <p>Compradores vendáveis (sem MEI) nesta carga: <strong>{total}</strong>.</p>
    <p>Fonte: Receita Federal · competência {self.version} · MEI excluído da lista vendável.</p>
    <p><a href="/">Abrir o mapa</a></p>
  </main>
</body>
</html>
"""
            path.write_text(html, encoding="utf-8")
            self.stats["arquivos"].append(
                {
                    "path": str(path.relative_to(self.output_dir)),
                    "bytes": path.stat().st_size,
                    "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                }
            )

    def _write_manifest(self, vitrine: List[Dict[str, Any]]) -> Dict[str, Any]:
        manifest = {
            "versao": self.version,
            "publicado_em": datetime.now(timezone.utc).isoformat(),
            "leads_vendaveis": len(vitrine),
            "pessoa_natural": self.stats["pessoa_natural"],
            "arquivos": self.stats["arquivos"],
            "portas": {
                "mei_zero": "verde",
                "pessoa_natural": "verde",
                "tamanho_max_mb": round(self.stats["max_file_bytes"] / (1024 * 1024), 3),
            },
        }
        path = self.version_dir / "manifest.json"
        path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        return manifest

    def _write_current(self, manifest: Dict[str, Any]) -> None:
        current = {
            "versao": self.version,
            "publicado_em": manifest["publicado_em"],
            "manifest": f"v/{self.version}/manifest.json",
        }
        path = self.output_dir / "current.json"
        path.write_text(json.dumps(current, ensure_ascii=False, indent=2), encoding="utf-8")
