"""Leva os pacotes para uma release do repositório PRIVADO de dados no GitHub e traz de volta na hora do deploy.

  python -m geomarket publicar --mes 2026-11
      monta a partir de ~/geomarket-dados/pacotes/MES e envia
  python -m geomarket montar-release --mes 2026-11 --para /tmp/release
      só grava privado-UF.bin/.indice, publico.tar e manifesto.json (já cifrados)
  python -m geomarket publicar --de /tmp/release
      envia arquivos já montados (sem recifrar)

Release `dados-AAAA-MM`: `privado-UF.bin` e `privado-UF.indice` (cifrados), `publico.tar` e `manifesto.json`.
O manifesto vai por último: release sem ele está incompleta e é ignorada pelo Worker e pelo deploy.
"""

from __future__ import annotations

import hashlib
import json
import os
import tarfile
import tempfile
from pathlib import Path

import requests

API = os.environ.get("GITHUB_API_URL", "https://api.github.com")
MANIFESTO = "manifesto.json"


class Release:
    def __init__(self, repo: str, token: str, etiqueta: str):
        if not repo or not token:
            raise SystemExit("Faltam GEOMARKET_REPO_DADOS (dono/nome) e GITHUB_DATA_TOKEN no ambiente.")
        self.repo, self.etiqueta = repo, etiqueta
        self.s = requests.Session()
        self.s.headers.update({"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json", "User-Agent": "geomarket"})

    def _pedir(self, metodo: str, url: str, aceitar: tuple[int, ...] = (), **k) -> requests.Response:
        r = self.s.request(metodo, url if url.startswith("http") else f"{API}/repos/{self.repo}{url}", timeout=600, **k)
        if not r.ok and r.status_code not in aceitar:
            raise SystemExit(f"GitHub respondeu {r.status_code} em {metodo} {url}: {r.text[:200]}")
        return r

    def exigir_privado(self) -> None:
        if not self._pedir("GET", "").json().get("private"):
            raise SystemExit(f"{self.repo} é público. Dados vendáveis só vão para repositório privado.")

    def abrir(self, criar: bool) -> bool:
        r = self._pedir("GET", f"/releases/tags/{self.etiqueta}", (404,))
        if r.status_code == 404:
            if not criar:
                return False
            r = self._pedir("POST", "/releases", json={"tag_name": self.etiqueta, "name": self.etiqueta, "body": "Gerada pelo pipeline."})
        d = r.json()
        self.id, self.envio = d["id"], d["upload_url"].split("{")[0]
        self.arquivos: dict[str, dict] = {}
        pagina = 1
        while lote := self._pedir("GET", f"/releases/{self.id}/assets", params={"per_page": 100, "page": pagina}).json():
            self.arquivos |= {a["name"]: a for a in lote}
            pagina += 1
        return True

    def enviar(self, nome: str, caminho: Path) -> str:
        """Devolve o SHA-256. Arquivo igual já enviado não sobe de novo; envio pela metade é refeito."""
        with open(caminho, "rb") as f:
            soma = hashlib.file_digest(f, "sha256").hexdigest()
        velho = self.arquivos.get(nome)
        if velho:
            if velho["state"] == "uploaded" and velho.get("digest") == f"sha256:{soma}":
                return soma
            self._pedir("DELETE", f"/releases/assets/{velho['id']}")
        with open(caminho, "rb") as f:
            self._pedir("POST", self.envio, params={"name": nome}, data=f,
                        headers={"Content-Type": "application/octet-stream", "Content-Length": str(caminho.stat().st_size)})  # fmt: skip
        print(f"  {nome}: {caminho.stat().st_size / 1e6:.1f} MB", flush=True)
        return soma

    def trazer(self, nome: str, destino: Path) -> None:
        with self._pedir("GET", f"/releases/assets/{self.arquivos[nome]['id']}", headers={"Accept": "application/octet-stream"}, stream=True) as r:
            with open(destino, "wb") as f:
                for pedaco in r.iter_content(1 << 20):
                    f.write(pedaco)

    def apagar(self, nome: str) -> None:
        self._pedir("DELETE", f"/releases/assets/{self.arquivos.pop(nome)['id']}")

    def renomear(self, de: str, para: str) -> None:
        self._pedir("PATCH", f"/releases/assets/{self.arquivos[de]['id']}", json={"name": para})
        self.arquivos[para] = self.arquivos.pop(de) | {"name": para}


def _blocos(pasta: Path) -> list[Path]:
    return sorted((p for p in pasta.glob("*.bin") if p.stem.isdigit()), key=lambda p: int(p.stem))


def _sha(caminho: Path) -> str:
    with open(caminho, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def montar(saida: Path, destino: Path) -> Path:
    """Grava em `destino` os assets da release (privado já cifrado no pacote). Não sobe nada."""
    if not (saida / "privado").is_dir():
        raise SystemExit(f"Pacote incompleto: falta {saida / 'privado'}")
    destino.mkdir(parents=True, exist_ok=True)
    manifesto: dict = {"versao": saida.name, "arquivos": {}}
    for uf in sorted(p.name for p in (saida / "privado").iterdir() if p.is_dir()):
        binario = destino / f"privado-{uf}.bin"
        with open(binario, "wb") as f:
            for b in _blocos(saida / "privado" / uf):
                f.write(b.read_bytes())
        indice = saida / "privado" / uf / "indice.bin"
        destino_indice = destino / f"privado-{uf}.indice"
        destino_indice.write_bytes(indice.read_bytes())
        for nome, caminho in ((f"privado-{uf}.bin", binario), (f"privado-{uf}.indice", destino_indice)):
            manifesto["arquivos"][nome] = {"bytes": caminho.stat().st_size, "sha256": _sha(caminho)}
            print(f"  {nome}: {caminho.stat().st_size / 1e6:.1f} MB", flush=True)

    publico = destino / "publico.tar"
    with tarfile.open(publico, "w") as tar:
        for p in sorted(saida.rglob("*")):
            rel = p.relative_to(saida)
            if p.is_file() and (rel.parts[0] not in ("privado", "ufs.json") or rel.name == "admin.json"):
                info = tarfile.TarInfo(str(rel))
                info.size = p.stat().st_size
                info.mtime = 0
                info.uid = info.gid = 0
                info.uname = info.gname = ""
                with open(p, "rb") as f:
                    tar.addfile(info, f)
    manifesto["arquivos"]["publico.tar"] = {"bytes": publico.stat().st_size, "sha256": _sha(publico)}
    print(f"  publico.tar: {publico.stat().st_size / 1e6:.1f} MB", flush=True)
    (destino / MANIFESTO).write_text(json.dumps(manifesto, indent=1) + "\n", encoding="utf-8")
    print(f"Release montada em {destino} (manifesto por último no upload).", flush=True)
    return destino


def publicar_pronto(pasta: Path, repo: str, token: str, etiqueta: str | None = None) -> None:
    """Sobe assets já cifrados/montados. Exige manifesto.json e os arquivos listados nele."""
    manifesto_path = pasta / MANIFESTO
    if not manifesto_path.is_file():
        raise SystemExit(f"Falta {manifesto_path}")
    manifesto = json.loads(manifesto_path.read_text(encoding="utf-8"))
    versao = manifesto.get("versao") or pasta.name.replace("dados-", "")
    r = Release(repo, token, etiqueta or f"dados-{versao}")
    r.exigir_privado()
    r.abrir(criar=True)
    # Manifesto por último.
    ordem = [n for n in manifesto["arquivos"] if n != MANIFESTO] + [MANIFESTO]
    for nome in ordem:
        caminho = pasta / nome
        if not caminho.is_file():
            raise SystemExit(f"Falta o arquivo cifrado/montado: {caminho}")
        esperado = manifesto["arquivos"].get(nome, {}).get("sha256")
        soma = r.enviar(nome, caminho)
        if esperado and soma != esperado:
            raise SystemExit(f"{nome}: sha256 local {soma} ≠ manifesto {esperado}")


def publicar(saida: Path, repo: str, token: str) -> None:
    """Monta a partir do pacote local e envia (comportamento antigo)."""
    with tempfile.TemporaryDirectory(dir=saida.parent) as t:
        destino = Path(t) / "release"
        montar(saida, destino)
        publicar_pronto(destino, repo, token, f"dados-{saida.name}")


def trazer(saida: Path, repo: str, token: str) -> None:
    r = Release(repo, token, f"dados-{saida.name}")
    if not r.abrir(criar=False) or MANIFESTO not in r.arquivos:
        raise SystemExit(f"A release dados-{saida.name} não existe ou está incompleta em {repo}.")
    saida.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=saida.parent) as t:
        r.trazer(MANIFESTO, m := Path(t) / "m")
        esperado = json.loads(m.read_text())["arquivos"]["publico.tar"]["sha256"]
        r.trazer("publico.tar", p := Path(t) / "p")
        with open(p, "rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != esperado:
                raise SystemExit("publico.tar chegou corrompido.")
        with tarfile.open(p) as tar:
            tar.extractall(saida, filter="data")


def existe(mes: str, repo: str, token: str) -> bool:
    r = Release(repo, token, f"dados-{mes}")
    return r.abrir(criar=False) and MANIFESTO in r.arquivos
