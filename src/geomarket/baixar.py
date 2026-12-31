"""Download em segmentos paralelos, retomável e idempotente.

A Receita entrega ~0,6 MB/s por conexão; um arquivo de 2,3 GB em uma conexão só levaria mais de uma hora.
Cada arquivo em andamento tem um `.parte` (dados) e um `.segmentos` (quais blocos já chegaram).
"""

from __future__ import annotations

import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests

BLOCO = 8 * 1024 * 1024
AGENTE = {"User-Agent": "InfoTechBI-GeoMarket/2.0 (dados publicos)"}
_local = threading.local()


def _sessao() -> requests.Session:
    if not hasattr(_local, "s"):
        _local.s = requests.Session()
        _local.s.headers.update(AGENTE)
    return _local.s


def tamanho_remoto(url: str) -> tuple[int | None, bool]:
    """Tamanho e se o servidor aceita pedaços (Range). Pergunta com GET de 1 byte: HEAD mente em alguns CDNs."""
    for tentativa in range(6):
        try:
            with _sessao().get(url, headers={"Range": "bytes=0-0"}, stream=True, timeout=60) as r:
                if r.status_code == 206:
                    return int(r.headers["Content-Range"].rsplit("/", 1)[1]), True
                r.raise_for_status()
                n = r.headers.get("Content-Length")
                return (int(n) if n else None), False
        except requests.HTTPError as e:
            if e.response is not None and e.response.status_code in (403, 404):
                raise
            time.sleep(3 * (tentativa + 1))
        except requests.RequestException:
            time.sleep(3 * (tentativa + 1))
    raise RuntimeError(f"sem resposta: {url}")


def _bloco(url: str, ini: int, fim: int, tentativas: int = 12) -> bytes:
    for t in range(tentativas):
        try:
            with _sessao().get(url, headers={"Range": f"bytes={ini}-{fim}"}, timeout=(30, 90)) as r:
                if r.status_code == 206 and len(r.content) == fim - ini + 1:
                    return r.content
        except requests.RequestException:
            pass
        time.sleep(min(60, 2 * (t + 1)))
    raise RuntimeError(f"bloco {ini}-{fim} falhou: {url}")


def baixar(url: str, destino: Path, conexoes: int = 8) -> Path:
    """Baixa `url` em `destino`. Se já está completo (mesmo tamanho), não faz nada."""
    destino = Path(destino)
    destino.parent.mkdir(parents=True, exist_ok=True)
    total, aceita_pedacos = tamanho_remoto(url)
    if destino.exists() and (total is None or destino.stat().st_size == total):
        return destino
    parte = destino.with_name(destino.name + ".parte")
    if not aceita_pedacos or total is None or total <= BLOCO:
        for t in range(8):
            try:
                with _sessao().get(url, stream=True, timeout=(30, 120)) as r, open(parte, "wb") as f:
                    r.raise_for_status()
                    for c in r.iter_content(1 << 20):
                        f.write(c)
                if total is None or parte.stat().st_size == total:
                    parte.replace(destino)
                    return destino
            except requests.RequestException:
                pass
            time.sleep(3 * (t + 1))
        raise RuntimeError(f"download falhou: {url}")

    marca = destino.with_name(destino.name + ".segmentos")
    feitos: set[int] = set()
    if marca.exists() and parte.exists():
        m = json.loads(marca.read_text())
        if m["total"] == total and m["bloco"] == BLOCO:
            feitos = set(m["feitos"])
    if not feitos:
        with open(parte, "wb") as f:
            f.truncate(total)
    trava = threading.Lock()
    faltam = [i for i in range((total + BLOCO - 1) // BLOCO) if i not in feitos]

    def um(i: int) -> None:
        ini = i * BLOCO
        dados = _bloco(url, ini, min(total, ini + BLOCO) - 1)
        with trava:
            with open(parte, "r+b") as f:
                f.seek(ini)
                f.write(dados)
            feitos.add(i)
            marca.write_text(json.dumps({"total": total, "bloco": BLOCO, "feitos": sorted(feitos)}))

    with ThreadPoolExecutor(conexoes) as ex:
        list(ex.map(um, faltam))
    parte.replace(destino)
    marca.unlink(missing_ok=True)
    return destino


def baixar_varios(itens: list[tuple[str, Path]], arquivos: int = 3, conexoes: int = 8) -> list[Path]:
    """Vários arquivos ao mesmo tempo. Falha no fim, listando todos os que não vieram."""
    erros: list[str] = []

    def um(item: tuple[str, Path]) -> Path | None:
        t = time.time()
        try:
            p = baixar(item[0], item[1], conexoes)
            print(f"{p.name}: {p.stat().st_size / 1e6:.1f} MB em {time.time() - t:.0f}s", flush=True)
            return p
        except Exception as e:  # noqa: BLE001 - o erro é relatado junto com os demais
            erros.append(f"{item[0]}: {e}")
            print(f"ERRO {item[0]}: {e}", flush=True)
            return None

    with ThreadPoolExecutor(arquivos) as ex:
        saida = [p for p in ex.map(um, itens) if p]
    if erros:
        raise RuntimeError(f"{len(erros)} arquivo(s) não baixados:\n" + "\n".join(erros))
    return saida
