"""Lê `privado-UF.bin` + `privado-UF.indice` da release (AES-GCM) e monta um parquet só em disco local.

Nunca grava o claro em release nem em artefato de Actions — só arquivo temporário no runner.
"""

from __future__ import annotations

import os
import zlib
from pathlib import Path

import numpy as np
import pandas as pd
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from geomarket.pacotes import LINHAS_POR_BLOCO

COLUNAS = [
    "cnpj",
    "razao",
    "fantasia",
    "cnae",
    "inicio",
    "porte",
    "capital",
    "simples",
    "matriz",
    "unidades",
    "pn",
    "municipio",
    "bairro",
    "logradouro",
    "numero",
    "cep",
    "fone1",
    "fone2",
    "fone_contador",
    "email",
    "email_tipo",
    "email_contador",
    "setor",
    "lat",
    "lon",
    "nivel",
    "score",
    "site",
    "extra",
]


def chave_de_env(texto: str | None = None) -> bytes:
    bruto = (texto if texto is not None else os.environ.get("GEOMARKET_DATA_KEY", "")).strip()
    if not bruto:
        pasta = Path(os.environ.get("GEOMARKET_DADOS", Path.home() / "geomarket-dados"))
        alvo = pasta / "chave-dos-dados.txt"
        if alvo.exists():
            bruto = alvo.read_text().strip()
    if len(bruto) != 64:
        raise SystemExit("GEOMARKET_DATA_KEY (64 hex) é obrigatória para ler privado-UF.bin.")
    return bytes.fromhex(bruto)


def _abrir(aes: AESGCM, corpo: bytes, contexto: str) -> bytes:
    if len(corpo) <= 28:
        raise ValueError(f"bloco curto: {contexto}")
    return zlib.decompress(aes.decrypt(corpo[:12], corpo[12:], contexto.encode()))


def ler_uf(binario: Path, indice: Path, *, versao: str, uf: str, chave: bytes | None = None) -> pd.DataFrame:
    """Decifra todos os blocos da UF. `municipio` = código usado no pacote (Receita/tom)."""
    aes = AESGCM(chave or chave_de_env())
    off = np.frombuffer(_abrir(aes, indice.read_bytes(), f"{versao}/{uf}/indice"), dtype="<u4")
    corpo = binario.read_bytes()
    if int(off[-1]) != len(corpo):
        raise SystemExit(f"{uf}: tamanho do bin ({len(corpo)}) ≠ índice ({int(off[-1])}).")
    linhas: list[dict] = []
    for b in range(len(off) - 1):
        texto = _abrir(aes, corpo[int(off[b]) : int(off[b + 1])], f"{versao}/{uf}/{b}").decode()
        base = b * LINHAS_POR_BLOCO
        for i, line in enumerate(texto.split("\n")):
            if not line:
                continue
            c = line.split("\t")
            if len(c) != 29:
                raise SystemExit(f"{uf} bloco {b} linha {i}: {len(c)} colunas")
            linhas.append(
                {
                    "uf": uf,
                    "linha": base + i,
                    "cnpj": c[0],
                    "razao": c[1] or None,
                    "fantasia": c[2] or None,
                    "cnae": c[3],
                    "inicio": c[4] or None,
                    "porte": c[5],
                    "capital": c[6] or None,
                    "simples": c[7] == "1",
                    "matriz": c[8] == "1",
                    "unidades": int(c[9] or 0),
                    "pn": c[10] == "1",
                    "municipio": int(c[11] or 0),
                    "bairro": c[12] or None,
                    "logradouro": c[13] or None,
                    "numero": c[14] or None,
                    "cep": c[15] or None,
                    "fone1": c[16] or None,
                    "fone2": c[17] or None,
                    "fone_contador": c[18] == "1",
                    "email": c[19] or None,
                    "email_tipo": c[20] or None,
                    "email_contador": c[21] == "1",
                    "setor": c[22] or None,
                    "lat": c[23] or None,
                    "lon": c[24] or None,
                    "nivel": int(c[25] or 0),
                    "score": int(c[26] or 0),
                    "site": c[27] or None,
                    "site_url": c[27] or None,
                    "extra": c[28] or None,
                    "tom": int(c[11] or 0),
                }
            )
    return pd.DataFrame(linhas)


def para_vendaveis(df: pd.DataFrame, destino: Path) -> Path:
    """Parquet compatível com `carregar_amostra` (colunas uf/cnae/pn/email/tom). Só uso local."""
    destino.parent.mkdir(parents=True, exist_ok=True)
    cols = ["cnpj", "razao", "fantasia", "email", "email_tipo", "tom", "municipio", "cnae", "site", "uf", "pn",
            "linha", "email_contador"]  # fmt: skip
    out = df.copy()
    if "tom" not in out.columns:
        out["tom"] = out["municipio"]
    if "site" not in out.columns and "site_url" in out.columns:
        out["site"] = out["site_url"]
    out[cols].to_parquet(destino, index=False)
    return destino


def cifrar_bytes(claro: bytes, chave: bytes, contexto: str) -> bytes:
    """AES-GCM + zlib, mesmo envelope dos blocos privados (nonce||ciphertext+tag)."""
    aes = AESGCM(chave)
    nonce = os.urandom(12)
    return nonce + aes.encrypt(nonce, zlib.compress(claro, 6), contexto.encode())


def decifrar_bytes(corpo: bytes, chave: bytes, contexto: str) -> bytes:
    return _abrir(AESGCM(chave), corpo, contexto)
