"""Subtipo do negócio (pizzaria, barbearia, pet shop…) a partir do CNAE, do nome e do site.

As regras ficam em `data/ref/subtipos.json`. O mesmo método está em `packages/core/src/subtipo.ts`, e
`fixtures/subtipos/vetores.json` prende os dois ao mesmo resultado. Só há conta inteira e texto em A-Z0-9.
"""

from __future__ import annotations

import json
import re
import unicodedata
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any

DICIONARIO = Path(__file__).resolve().parents[2] / "data" / "ref" / "subtipos.json"
MINIMO_FILTRO = 60  # abaixo disso o subtipo não aparece para o comprador
ALTA = 80
TETO_IA = 75
AMBIGUO = 59
# Aceita também com espaços. O que vem depois só é espiado, para pegar dois CPFs seguidos.
_CPF = re.compile(r"(^|[^0-9])[0-9]{3}[. ]?[0-9]{3}[. ]?[0-9]{3}[- ]?[0-9]{2}(?=$|[^0-9])")


def sem_cpf(texto: str | None) -> str:
    return _CPF.sub(r"\1 ", texto or "")


@dataclass
class Resultado:
    id: int = 0
    chave: str = ""
    confianca: int = 0
    origem: str = "nenhuma"  # fantasia | site | razao | cnae | ia | admin | nenhuma
    ambiguo: bool = False
    evidencias: list[dict[str, Any]] = field(default_factory=list)  # {campo, termo, pontos}
    candidatos: list[list[int]] = field(default_factory=list)  # [[id, pontos]], os três melhores


class Classificador:
    def __init__(self, dic: dict[str, Any]):
        self.versao: str = dic["versao"]
        self.campos: dict[str, int] = dic["campos"]
        self.sufixos = sorted((s.split() for s in dic["sufixos"]), key=len, reverse=True)
        self.abreviacoes: dict[str, str] = dic["abreviacoes"]
        self.descartes = set(dic["descartes"])
        self.subtipos: dict[int, dict] = {s["id"]: s for s in dic["subtipos"]}
        self.por_chave: dict[str, dict] = {s["chave"]: s for s in dic["subtipos"]}
        self.grupos: list[dict] = dic["grupos"]
        self._cnaes: dict[str, dict] = {}
        for c in dict.fromkeys(c for g in self.grupos for c in g["cnaes"]):
            self._cnaes[c] = self._montar(c)

    def _montar(self, cnae: str) -> dict:
        """Tudo que vale para um CNAE: regras indexadas pela primeira palavra, para não varrer a lista por empresa."""
        grupos = [g for g in self.grupos if cnae in g["cnaes"]]
        abrev = dict(self.abreviacoes)
        for g in grupos:
            abrev.update(g.get("abreviacoes", {}))
        nomes = {g["chave"] for g in grupos}
        subs = [s for s in self.subtipos.values() if s["grupo"] in nomes and cnae in s.get("so_em", [cnae])]
        exatas: dict[str, list] = {}
        prefixos: dict[str, list] = {}
        for s in subs:
            for r in s["regras"]:
                exceto = [self._termo(t, abrev) for t in r.get("exceto", [])]
                for t in r["termos"]:
                    palavras = self._termo(t, abrev)
                    p, prefixo = palavras[0]
                    item = (s["id"], r["peso"], t, palavras, exceto)
                    if prefixo:
                        prefixos.setdefault(p, []).append(item)
                    else:
                        for v in (p, p + "S", p + "ES"):
                            exatas.setdefault(v, []).append(item)
        return {
            "abrev": abrev,
            "exatas": exatas,
            "prefixos": prefixos,
            "tamanhos": sorted({len(p) for p in prefixos}),
            "define": [(s["id"], s["cnaes"][cnae]) for s in subs if cnae in s["cnaes"]],
            "tipicos": {s["id"] for s in subs if cnae in s["cnaes"] or cnae in s.get("tipicos", [])},
            "ids": {s["id"] for s in subs},
        }

    def _termo(self, termo: str, abrev: dict[str, str]) -> list[tuple[str, bool]]:
        """Palavras do termo, com a marca de prefixo (`ODONT*`). Passa pela mesma limpeza do nome."""
        out = [(p[:-1], True) if p.endswith("*") else (abrev.get(p, p), False) for p in termo.split()]
        return [x for x in out if x[0] not in self.descartes]

    def normalizar(self, texto: str | None, cnae: str = "") -> list[str]:
        t = unicodedata.normalize("NFD", sem_cpf(texto))
        t = "".join(ch for ch in t if not "\u0300" <= ch <= "\u036f").upper().replace("&", " E ")
        p = re.sub(r"[^A-Z0-9]+", " ", t).split()
        tirou = True
        while tirou:
            tirou = False
            for s in self.sufixos:
                if len(p) >= len(s) and p[-len(s) :] == s:
                    p, tirou = p[: -len(s)], True
                    break
        abrev = self._cnaes[cnae]["abrev"] if cnae in self._cnaes else self.abreviacoes
        return [y for y in (abrev.get(x, x) for x in p) if y not in self.descartes]

    @staticmethod
    def _casa(palavras: list[str], i: int, termo: list[tuple[str, bool]]) -> bool:
        if i + len(termo) > len(palavras):
            return False
        for j, (t, prefixo) in enumerate(termo):
            p = palavras[i + j]
            if not (p.startswith(t) if prefixo else p in (t, t + "S", t + "ES")):
                return False
        return True

    def _tem(self, palavras: list[str], termo: list[tuple[str, bool]]) -> bool:
        return any(self._casa(palavras, i, termo) for i in range(len(palavras)))

    def _achados(self, regras: dict, palavras: list[str]) -> dict[int, tuple[int, str]]:
        """Por subtipo, o termo de maior peso neste campo; no empate, o que vem primeiro no dicionário."""
        out: dict[int, tuple[int, str]] = {}
        for i, p in enumerate(palavras):
            itens = list(regras["exatas"].get(p, ()))
            for n in regras["tamanhos"]:
                if len(p) >= n:
                    itens += regras["prefixos"].get(p[:n], ())
            for sid, peso, termo, seq, exceto in itens:
                if sid in out and out[sid][0] >= peso:
                    continue
                if self._casa(palavras, i, seq) and not any(self._tem(palavras, e) for e in exceto):
                    out[sid] = (peso, termo)
        return out

    def classificar(self, cnae: str, fantasia: str | None = None, razao: str | None = None, site: str | None = None, tipo: str = "pj") -> Resultado:
        """`tipo`: pj; pn (empresário individual: só o CNAE conta); mei (nunca é classificado)."""
        regras = self._cnaes.get(cnae)
        if regras is None or tipo == "mei":
            return Resultado()
        pontos: dict[int, int] = {}
        evid: dict[int, list[dict[str, Any]]] = {}
        if tipo == "pj":
            for campo, texto in (("fantasia", fantasia), ("site", site), ("razao", razao)):
                if not texto:
                    continue
                for sid, (peso, termo) in self._achados(regras, self.normalizar(texto, cnae)).items():
                    n = (peso * self.campos[campo] + 50) // 100
                    evid.setdefault(sid, []).append({"campo": campo, "termo": termo, "pontos": n})
        for sid, es in evid.items():
            n = max(e["pontos"] for e in es) + (10 if len(es) > 1 else 0) + (5 if sid in regras["tipicos"] else 0)
            pontos[sid] = min(99, n)
        nomes = dict(pontos)
        for sid, conf in regras["define"]:
            # Atividade genérica cede ao nome; atividade exata só cede a um tipo mais específico dela mesma.
            if conf < ALTA and any(n >= MINIMO_FILTRO for s, n in nomes.items() if s != sid):
                continue
            if any(n >= ALTA and self.subtipos[s].get("dentro_de") == sid for s, n in nomes.items()):
                continue
            evid.setdefault(sid, []).append({"campo": "cnae", "termo": cnae, "pontos": conf})
            pontos[sid] = max(pontos.get(sid, 0), conf)
        if not pontos:
            return Resultado()
        ordem = sorted(pontos.items(), key=lambda x: (-x[1], x[0]))
        sid, n = ordem[0]
        ambiguo = len(ordem) > 1 and n - ordem[1][1] < 15
        melhor = max(evid[sid], key=lambda e: e["pontos"])
        return Resultado(sid, self.subtipos[sid]["chave"], min(n, AMBIGUO) if ambiguo else n, melhor["campo"], ambiguo, evid[sid], [list(x) for x in ordem[:3]])

    def permitidos(self, cnae: str) -> list[dict]:
        """Subtipos que podem valer para a atividade. É a lista fechada que a IA recebe."""
        return [self.subtipos[i] for i in sorted(self._cnaes.get(cnae, {}).get("ids", ()))]

    def combinar(self, cnae: str, regra: Resultado, ia: Any = None, admin: int | None = None) -> Resultado:
        """Junta a regra com a escolha da IA (chave do subtipo) e a correção manual, que vence sempre."""
        if admin is not None:
            s = self.subtipos.get(admin)
            return Resultado(admin if s else 0, s["chave"] if s else "", 100, "admin", False, regra.evidencias, regra.candidatos)
        s = self.por_chave.get(ia) if isinstance(ia, str) else None
        if not s or s["id"] not in self._cnaes.get(cnae, {}).get("ids", ()) or regra.confianca >= TETO_IA:
            return regra
        return Resultado(s["id"], s["chave"], TETO_IA, "ia", False, regra.evidencias, regra.candidatos)

    def publico(self) -> dict[str, Any]:
        """Lista para o filtro do comprador, sem as regras."""
        nomes = {g["chave"]: g["nome"] for g in self.grupos}
        por_id = {s["id"]: sorted(c for c, r in self._cnaes.items() if s["id"] in r["ids"]) for s in self.subtipos.values()}
        return {
            "versao": self.versao,
            "subtipos": [{"id": s["id"], "chave": s["chave"], "nome": s["nome"], "grupo": nomes[s["grupo"]], "cnaes": por_id[s["id"]]} for s in self.subtipos.values()],
        }


@lru_cache(maxsize=1)
def padrao() -> Classificador:
    return Classificador(json.loads(DICIONARIO.read_text(encoding="utf-8")))
