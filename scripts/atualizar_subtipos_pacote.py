"""Atualiza localmente um pacote de dados reais (16 bytes/linha) para 17 bytes/linha com subtipos reais.

Lê os blocos cifrados privado/<versao>/<UF>/<b.bin> (já existentes no deploy v6), classifica cada empresa
pelo nome fantasia + razão social + CNAE com geomarket.subtipo (respeitando pn=True -> só CNAE, e confiança >= 60
no arquivo público) e grava l/<UF>, s/<UF>/*.json, subtipos.json e br.json (bytes_por_linha: 17) no destino.
"""

from __future__ import annotations

import argparse
import json
import shutil
import time
import zlib
from pathlib import Path

import numpy as np
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from geomarket import subtipo as subtipo_mod
from geomarket.enriquecimento import de_privado
from geomarket.pacotes import Arquivo, BLOCO, LINHAS_POR_BLOCO, _esparso


def ler_blocos_privados_uf(pasta_uf: Path, versao: str, uf: str, n_esperado: int, chave: bytes) -> list[tuple[str, str, str, bool]]:
    """Retorna lista de (cnae, fantasia, razao, pn) indexada por linha da UF a partir dos blocos fatiados + indice.bin."""
    aes = AESGCM(chave)
    ind_raw = (pasta_uf / "indice.bin").read_bytes()
    off = np.frombuffer(zlib.decompress(aes.decrypt(ind_raw[:12], ind_raw[12:], f"{versao}/{uf}/indice".encode())), dtype="<u4")
    partes = sorted((p for p in pasta_uf.glob("*.bin") if p.stem.isdigit()), key=lambda p: int(p.stem))
    corpo = b"".join(p.read_bytes() for p in partes)
    linhas: list[tuple[str, str, str, bool]] = []
    for b in range(len(off) - 1):
        bloco_raw = corpo[int(off[b]) : int(off[b + 1])]
        texto = zlib.decompress(aes.decrypt(bloco_raw[:12], bloco_raw[12:], f"{versao}/{uf}/{b}".encode())).decode()
        for line in texto.split("\n"):
            if not line:
                continue
            c = line.split("\t")
            linhas.append((c[3], c[2], c[1], c[10] == "1"))
    return linhas


def ler_trecho(pasta_l: Path, inicio: int, tamanho: int, por_bloco: int) -> bytes:
    primeiro = inicio // por_bloco
    ultimo = (inicio + tamanho - 1) // por_bloco
    partes = []
    for b in range(primeiro, ultimo + 1):
        raw = (pasta_l / f"{b}.bin").read_bytes()
        ini = inicio - primeiro * por_bloco if b == primeiro else 0
        fim = inicio + tamanho - ultimo * por_bloco if b == ultimo else len(raw)
        partes.append(raw[ini:fim])
    return b"".join(partes)


def atualizar_uf(origem_dados: Path, origem_priv: Path, destino_dados: Path, versao: str, uf: str, chave: bytes, bloco: int) -> dict:
    t0 = time.time()
    br = json.loads((origem_dados / "br.json").read_text(encoding="utf-8"))
    n_uf = int(br["ufs"][uf]["n"])
    registros = ler_blocos_privados_uf(origem_priv / uf, versao, uf, n_uf, chave)
    if len(registros) != n_uf:
        raise SystemExit(f"{uf}: linhas privadas ({len(registros)}) != br.json ({n_uf})")

    cl = subtipo_mod.padrao()
    tipos = np.zeros(n_uf, dtype="u1")
    cont_sub: dict[int, int] = {}
    for idx, (cnae, fantasia, razao, pn) in enumerate(registros):
        r = cl.classificar(cnae=cnae, fantasia="" if pn else fantasia, razao="" if pn else razao)
        if r.id and r.confianca >= getattr(subtipo_mod, 'MINIMO_FILTRO', 60):
            tipos[idx] = r.id
            cont_sub[r.id] = cont_sub.get(r.id, 0) + 1

    pasta_l_orig = origem_dados / "l" / uf
    pasta_s_orig = origem_dados / "s" / uf
    pasta_l_dest = destino_dados / "l" / uf
    pasta_s_dest = destino_dados / "s" / uf
    if pasta_l_dest.exists():
        shutil.rmtree(pasta_l_dest)
    if pasta_s_dest.exists():
        shutil.rmtree(pasta_s_dest)
    pasta_s_dest.mkdir(parents=True, exist_ok=True)

    arq_s = sorted(pasta_s_orig.glob("*.json"))
    segs: list[tuple[int, int, int, int, int, int]] = []
    dados_s: dict[int, dict] = {}
    for p in arq_s:
        dv = int(p.stem)
        d = json.loads(p.read_text(encoding="utf-8"))
        dados_s[dv] = d
        d["t"] = [None] * len(d["m"])
        for k in range(len(d["m"])):
            segs.append((int(d["l"][k]), dv, k, int(d["n"][k]), int(d["o"][k]), int(d["z"][k])))
    segs.sort(key=lambda x: x[0])

    arq_out = Arquivo(pasta_l_dest, bloco)
    novo_o: dict[tuple[int, int], tuple[int, int]] = {}
    for linha_ini, dv, k, n, o_orig, z_orig in segs:
        z_in = ler_trecho(pasta_l_orig, o_orig, z_orig, bloco)
        corpo_16 = zlib.decompress(z_in)
        if len(corpo_16) == n * 16:
            t_seg = tipos[linha_ini : linha_ini + n]
            corpo_17 = corpo_16 + t_seg.tobytes()
        elif len(corpo_16) == n * 17:
            t_seg = tipos[linha_ini : linha_ini + n]
            corpo_17 = corpo_16[: n * 16] + t_seg.tobytes()
        else:
            raise SystemExit(f"{uf} dv={dv} k={k}: tamanho inesperado {len(corpo_16)} para n={n}")
        z_out = zlib.compress(corpo_17, 6)
        o_new = arq_out.gravar(z_out)
        novo_o[(dv, k)] = (o_new, len(z_out))
        d = dados_s[dv]
        d["o"][k] = o_new
        d["z"][k] = len(z_out)
        u, c = np.unique(t_seg[t_seg > 0], return_counts=True)
        d["t"][k] = _esparso(u, c) if len(u) else []
    arq_out.fechar()

    for dv, d in dados_s.items():
        (pasta_s_dest / f"{dv:02d}.json").write_bytes(json.dumps(d, ensure_ascii=False, separators=(",", ":")).encode())

    uf_json = json.loads((origem_dados / "uf" / f"{uf}.json").read_text(encoding="utf-8"))
    pos_mun = {int(ib): idx for idx, ib in enumerate(uf_json["ib"])}
    for p_m in sorted((origem_dados / "m").glob(f"{uf}-*.json")):
        m_data = json.loads(p_m.read_text(encoding="utf-8"))
        for mun in (m_data.values() if isinstance(m_data, dict) else m_data):
            l_info = mun.get("l")
            if not l_info:
                continue
            m_idx = pos_mun.get(int(mun["ib"]))
            if m_idx is None:
                continue
            novos_z = []
            primeiro_o = None
            for dv in l_info["d"]:
                d = dados_s[int(dv)]
                k = d["m"].index(m_idx)
                o_k, z_k = novo_o[(int(dv), k)]
                if primeiro_o is None:
                    primeiro_o = o_k
                novos_z.append(z_k)
            if primeiro_o is not None:
                l_info["o"] = primeiro_o
                l_info["z"] = novos_z
        out_m = destino_dados / "m" / p_m.name
        out_m.parent.mkdir(parents=True, exist_ok=True)
        out_m.write_bytes(json.dumps(m_data, ensure_ascii=False, separators=(",", ":")).encode())

    top = sorted([(cl.subtipos[sid]["nome"], qtd) for sid, qtd in cont_sub.items()], key=lambda x: x[1], reverse=True)[:12]
    return {
        "uf": uf,
        "linhas": n_uf,
        "com_subtipo": int((tipos > 0).sum()),
        "pct_subtipo": round(100.0 * float((tipos > 0).sum()) / max(1, n_uf), 2),
        "subtipos_distintos": len(cont_sub),
        "top": top,
        "segundos": round(time.time() - t0, 2),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--origem", required=True)
    ap.add_argument("--destino", required=True)
    ap.add_argument("--versao", default="2026-11")
    ap.add_argument("--ufs", default="AC")
    args = ap.parse_args()

    origem = Path(args.origem)
    destino = Path(args.destino)
    orig_dados = origem / "dados" / args.versao
    orig_priv = origem / "privado" / args.versao
    dest_dados = destino / "dados" / args.versao
    dest_dados.mkdir(parents=True, exist_ok=True)

    for f in ("br.json", "categorias.json", "cidades.json", "cnae.json", "consumo.json", "exemplo.json"):
        if (orig_dados / f).exists():
            shutil.copy2(orig_dados / f, dest_dados / f)
    (destino / "dados" / "atual.json").write_bytes((origem / "dados" / "atual.json").read_bytes())

    cl = subtipo_mod.padrao()
    (dest_dados / "subtipos.json").write_bytes(json.dumps(cl.publico(), ensure_ascii=False, separators=(",", ":")).encode())

    br = json.loads((dest_dados / "br.json").read_text(encoding="utf-8"))
    bloco = int(br.get("bloco", BLOCO))
    chave = de_privado.chave_de_env()

    relatorios = []
    for uf in [u.strip().upper() for u in args.ufs.split(",") if u.strip()]:
        for sub in ("uf", "t", "f", "pontos", "areas"):
            src_sub = orig_dados / sub
            dst_sub = dest_dados / sub
            if src_sub.exists() and not dst_sub.exists():
                dst_sub.symlink_to(src_sub)
        rel = atualizar_uf(orig_dados, orig_priv, dest_dados, args.versao, uf, chave, bloco)
        relatorios.append(rel)

    br["bytes_por_linha"] = 17
    (dest_dados / "br.json").write_bytes(json.dumps(br, ensure_ascii=False, separators=(",", ":")).encode())
    print(json.dumps(relatorios, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())