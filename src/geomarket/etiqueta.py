"""Etiqueta de 32 bits de um CNPJ: Speck64/128 com chave secreta, só a metade alta do bloco.

Serve para o navegador reconhecer empresas que o cliente já tem sem que o arquivo público mostre CNPJs.
O Worker tem a mesma função em `apps/api/src/dados/etiqueta.ts`; os testes dos dois lados usam os mesmos vetores.
"""

from __future__ import annotations

import numpy as np

M = np.uint32(0xFFFFFFFF)


def _chaves(chave: bytes) -> list[int]:
    if len(chave) < 16:
        raise ValueError("a chave precisa de pelo menos 16 bytes")
    k, *resto = np.frombuffer(chave[:16], dtype="<u4").tolist()
    l, saida = list(resto), [k]  # noqa: E741
    for i in range(26):
        novo = ((((l[i] >> 8) | (l[i] << 24)) + saida[i]) & 0xFFFFFFFF) ^ i
        l.append(novo)
        saida.append((((saida[i] << 3) | (saida[i] >> 29)) & 0xFFFFFFFF) ^ novo)
    return saida


def etiquetas(cnpjs: np.ndarray, chave: bytes) -> np.ndarray:
    """`cnpjs`: textos de 14 posições. Só os 12 primeiros contam (os 2 últimos são dígitos verificadores)."""
    b = np.asarray(cnpjs, dtype="S14").view("S1").reshape(-1, 14)[:, :12].view(np.uint8).reshape(-1, 12)
    d = np.where(b <= 57, b.astype(np.int16) - 48, b.astype(np.int16) - 55).astype(np.uint64)
    y = np.zeros(len(d), np.uint64)
    x = np.zeros(len(d), np.uint64)
    for i in range(6):
        x = x * np.uint64(36) + d[:, i]
        y = y * np.uint64(36) + d[:, i + 6]
    x, y = x.astype(np.uint32), y.astype(np.uint32)
    with np.errstate(over="ignore"):
        for k in _chaves(chave):
            x = (((x >> np.uint32(8)) | (x << np.uint32(24))) + y) ^ np.uint32(k)
            y = ((y << np.uint32(3)) | (y >> np.uint32(29))) ^ x
    return x
