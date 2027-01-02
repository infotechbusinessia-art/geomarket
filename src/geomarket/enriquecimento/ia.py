"""Chamadas de IA que nunca derrubam o robô: Gemini → Groq → segue sem IA.

`IA.pedir_json` não lança erro. Cada provedor tem disjuntor, respeita `retry-after` e gasta de um orçamento
curto de tempo e de chamadas. Quando ele acaba, a empresa volta na próxima execução.
"""

from __future__ import annotations

import json
import os
import re
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from email.utils import parsedate_to_datetime
from typing import Any

import requests

GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{modelo}:generateContent"
ORDEM = (("gemini", "GEMINI_API_KEY"), ("groq", "GROQ_API_KEY"))
CONEXAO_S, LEITURA_S = 5.0, 20.0
FALHAS_PARA_ABRIR, PAUSA_DISJUNTOR_S, ESPERA_MAX_S = 3, 120.0, 30.0
# Por job. Com 12 jobs por dia, 8 chamadas ficam abaixo das 100 diárias que a Groq publica.
ORCAMENTO_S, MAX_CHAMADAS = 360.0, {"gemini": 12, "groq": 8}
UFS_POR_EXECUCAO = 3


@dataclass
class ResultadoIA:
    estado: str  # ok | pulada (nem chamou: sem chave, sem orçamento, provedor desligado) | falhou
    dados: dict[str, Any] = field(default_factory=dict)
    provedor: str = ""
    motivo: str = ""


def numero(var: str, padrao: float) -> float:
    """Variável numérica; ausente ou inválida vale o padrão. Zero é zero."""
    try:
        return max(0.0, float(os.environ.get(var, "").strip() or padrao))
    except ValueError:
        return padrao


def repartir(ufs: int) -> list[dict[str, int]]:
    """Divide as chamadas de uma execução entre as UFs. Pedir as 27 de uma vez não gasta mais que pedir 3."""
    def parte(teto: int, i: int) -> int:
        total = teto * UFS_POR_EXECUCAO
        return min(teto, total // ufs + (i < total % ufs))

    return [{nome: parte(teto, i) for nome, teto in MAX_CHAMADAS.items()} for i in range(ufs)]


def provedores() -> list[tuple[str, str]]:
    """Provedores com chave, na ordem de preferência."""
    return [(nome, c) for nome, var in ORDEM if (c := os.environ.get(var, "").strip())]


def redigir(texto: str, chave: str = "") -> str:
    """Tira chaves, e-mails e telefones do que vai para o log."""
    t = texto or ""
    if chave:
        t = t.replace(chave, "[REDACTED]")
    t = re.sub(r"key=[0-9A-Za-z_\-]{8,}", "key=[REDACTED]", t)
    t = re.sub(r"AIza[0-9A-Za-z_\-]{20,}", "[REDACTED]", t)
    t = re.sub(r"Bearer\s+[0-9A-Za-z_\-\.]+", "Bearer [REDACTED]", t, flags=re.I)
    t = re.sub(r"[\w.+-]+@[\w.-]+\.\w+", "[email]", t)
    t = re.sub(r"\b(?:\+?55\s?)?(?:\(?\d{2}\)?\s?)?\d{4,5}[-\s]?\d{4}\b", "[tel]", t)
    return t[:180].replace("\n", " ")


def registrar(ia: str, modelo: str, http_status: int | None, erro: str = "") -> None:
    """Uma linha por chamada, sem chave."""
    print(json.dumps({"ia": ia, "modelo": modelo, "http_status": http_status, "erro": redigir(erro)[:120]}, ensure_ascii=False), flush=True)


def primeiro_objeto_json(texto: str) -> Any | None:
    """Extrai o primeiro valor JSON balanceado (objeto/array), ignorando markdown/texto ao redor."""
    if not texto:
        return None
    s = re.sub(r"\s*```$", "", re.sub(r"^```(?:json|JSON)?\s*", "", texto.strip())).strip()
    try:
        return json.loads(s)
    except json.JSONDecodeError:
        pass
    leitor = json.JSONDecoder()
    for m in re.finditer(r"[{\[]", s):
        try:
            return leitor.raw_decode(s, m.start())[0]
        except json.JSONDecodeError:
            continue
    return None


def texto_groq(msg: Any) -> str:
    """Groq/gpt-oss: content, reasoning, ou partes."""
    if not isinstance(msg, dict):
        return str(msg or "")
    partes: list[str] = []
    content = msg.get("content")
    if isinstance(content, str) and content.strip():
        partes.append(content)
    elif isinstance(content, list):
        for p in content:
            if isinstance(p, dict) and p.get("text"):
                partes.append(str(p["text"]))
            elif isinstance(p, str):
                partes.append(p)
    for chave in ("reasoning", "reasoning_content", "refusal"):
        v = msg.get(chave)
        if isinstance(v, str) and "{" in v:
            partes.append(v)
    return "\n".join(partes)


def texto_gemini(corpo: Any) -> str:
    partes = ((corpo.get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
    return " ".join(str(p.get("text", "")) for p in partes if isinstance(p, dict))


def espera_pedida(resposta: Any) -> float | None:
    """Segundos pedidos num 429: cabeçalho retry-after (número ou data) ou o retryDelay do corpo do Google."""
    cab = str({str(k).lower(): v for k, v in dict(getattr(resposta, "headers", None) or {}).items()}.get("retry-after") or "").strip()
    if cab:
        try:
            return max(0.0, float(cab))
        except ValueError:
            try:
                return max(0.0, parsedate_to_datetime(cab).timestamp() - time.time())
            except (TypeError, ValueError):
                pass
    m = re.search(r'"retryDelay"\s*:\s*"([\d.]+)s"', getattr(resposta, "text", "") or "")
    return float(m.group(1)) if m else None


@dataclass
class _Provedor:
    nome: str
    chave: str
    restantes: int
    desligado: str = ""  # motivo; preenchido = não volta nesta execução
    falhas: int = 0  # seguidas
    aberturas: int = 0
    livre_em: float = 0.0
    testando: bool = False  # reabrindo depois da pausa: a próxima falha já conta como nova abertura
    descartados: set[str] = field(default_factory=set)
    sem_formato: set[str] = field(default_factory=set)  # modelos que recusam o modo JSON


class _Falha(Exception):
    """Uma tentativa que não deu certo. `conta`: vale para o disjuntor."""

    def __init__(self, motivo: str, conta: bool = False):
        super().__init__(motivo)
        self.conta = conta


class IA:
    """Uma por execução de UF. `modelos` devolve os modelos de cada provedor, do preferido ao último."""

    def __init__(
        self,
        modelos: dict[str, Callable[[str], list[str]]],
        *,
        sessao: Any = None,
        partes: int = 1,
        relogio: Callable[[], float] = time.monotonic,
        dormir: Callable[[float], None] = time.sleep,
        gemini_leitura_s: float = LEITURA_S,
    ):
        self.gemini_leitura_s = gemini_leitura_s
        self.modelos, self.sessao = modelos, sessao or requests.Session()
        self.relogio, self.dormir = relogio, dormir
        self.resta_s = numero("IA_ORCAMENTO_S", ORCAMENTO_S) / max(1, partes)
        self.provs = [
            _Provedor(n, c, int(numero(f"IA_MAX_{n.upper()}", MAX_CHAMADAS[n])) // max(1, partes)) for n, c in provedores()
        ]

    def disponivel(self) -> bool:
        return self.resta_s > 0 and any(not p.desligado and p.restantes > 0 for p in self.provs)

    def disjuntor(self) -> str:
        """O que o disjuntor fez nesta execução, por provedor; vazio = não abriu."""
        return "; ".join(f"{p.nome}: {p.desligado or 'pausou e voltou'}" for p in self.provs if p.desligado or p.aberturas)

    def pedir_json(self, prompt: str, stats: dict[str, Any] | None = None) -> ResultadoIA:
        """Um objeto JSON, ou o motivo de não ter vindo. Nunca lança."""
        st = stats if stats is not None else {}
        if not self.provs:
            return ResultadoIA("pulada", motivo="sem GEMINI_API_KEY nem GROQ_API_KEY")
        motivos, chamou = [], False
        self._esperar_se_so_falta_isso()
        for p in self.provs:
            if motivo := self._impedimento(p):
                motivos.append(f"{p.nome}: {motivo}")
                continue
            antes, t0 = p.restantes, self.relogio()
            try:
                dados = self._tentar(p, prompt, st)
                p.falhas, p.testando = 0, False
                st["respostas_ok"] = st.get("respostas_ok", 0) + 1
                return ResultadoIA("ok", dados, st.get("provedor_usado", p.nome))
            except _Falha as e:
                motivos.append(f"{p.nome}: {redigir(str(e), p.chave)}")
                if e.conta:
                    self._contar_falha(p)
                else:
                    p.falhas, p.testando = 0, False
            except Exception as e:  # noqa: BLE001  (resposta fora do formato esperado)
                motivos.append(f"{p.nome}: {type(e).__name__}: {redigir(str(e), p.chave)}")
            finally:
                self.resta_s -= self.relogio() - t0
                chamou = chamou or p.restantes < antes
            st["erros_ia"] = st.get("erros_ia", 0) + 1
        motivo = " | ".join(motivos)[:400]
        if chamou:
            st["ultimo_erro_ia"] = motivo
        return ResultadoIA("falhou" if chamou else "pulada", motivo=motivo)

    def _impedimento(self, p: _Provedor) -> str:
        if p.desligado:
            return p.desligado
        if self.resta_s <= 0:
            return "orçamento de tempo esgotado"
        if p.restantes <= 0:
            return "orçamento de chamadas esgotado"
        return "em pausa" if p.livre_em > self.relogio() else ""

    def _esperar_se_so_falta_isso(self) -> None:
        """Só dorme se nenhum provedor puder responder agora e um deles liberar em até 30 s."""
        vivos = [p for p in self.provs if not p.desligado and p.restantes > 0]
        if not vivos or self.resta_s <= 0:
            return
        falta = min(p.livre_em for p in vivos) - self.relogio()
        if 0 < falta <= min(ESPERA_MAX_S, self.resta_s):
            self.dormir(falta)
            self.resta_s -= falta

    def _contar_falha(self, p: _Provedor) -> None:
        p.falhas += 1
        if p.desligado or (p.falhas < FALHAS_PARA_ABRIR and not p.testando):
            return
        p.aberturas, p.falhas = p.aberturas + 1, 0
        if p.aberturas >= 2:
            p.desligado = "desligado após falhas repetidas"
        else:
            p.livre_em, p.testando = max(p.livre_em, self.relogio() + PAUSA_DISJUNTOR_S), True
        registrar(p.nome, "disjuntor", None, p.desligado or f"pausa de {PAUSA_DISJUNTOR_S:.0f} s")

    def _tentar(self, p: _Provedor, prompt: str, st: dict[str, Any]) -> dict[str, Any]:
        modelo = next((m for m in self.modelos[p.nome](p.chave) if m not in p.descartados), None)
        if modelo is None:
            p.desligado = "nenhum modelo disponível"
            raise _Falha(p.desligado)
        r = self._post(p, modelo, prompt, st)
        if r.status_code == 400 and modelo not in p.sem_formato and re.search(r"mime|response_format", r.text, re.I) and p.restantes > 0:
            p.sem_formato.add(modelo)
            r = self._post(p, modelo, prompt, st)
        if r.status_code >= 400:
            registrar(p.nome, modelo, r.status_code, redigir(r.text, p.chave))
            raise self._erro_http(p, modelo, r)
        try:
            corpo = r.json()
            bruto = texto_gemini(corpo) if p.nome == "gemini" else texto_groq(corpo["choices"][0]["message"])
        except (ValueError, KeyError, IndexError, TypeError, AttributeError) as e:
            registrar(p.nome, modelo, r.status_code, f"corpo inesperado: {type(e).__name__}")
            raise _Falha("corpo inesperado") from e
        obj = primeiro_objeto_json(bruto)
        if isinstance(obj, list) and obj and isinstance(obj[0], dict):
            obj = obj[0]
        problema = "" if isinstance(obj, dict) else "JSON inválido" if bruto.strip() else "resposta vazia"
        registrar(p.nome, modelo, r.status_code, problema)
        if problema:
            raise _Falha(problema)
        st["provedor_usado"] = f"{p.nome}:{modelo}"
        return obj

    def _post(self, p: _Provedor, modelo: str, prompt: str, st: dict[str, Any]) -> Any:
        p.restantes -= 1
        st["chamadas_ia"] = st.get("chamadas_ia", 0) + 1
        st[f"{p.nome}_chamadas"] = st.get(f"{p.nome}_chamadas", 0) + 1
        st[f"{p.nome}_modelo"] = modelo
        json_puro = modelo not in p.sem_formato
        if p.nome == "gemini":
            url, cab = GEMINI_URL.format(modelo=modelo), {"x-goog-api-key": p.chave}
            corpo: dict[str, Any] = {
                "contents": [{"parts": [{"text": prompt if json_puro else prompt + "\nResponda só JSON."}]}],
                "generationConfig": {"temperature": 0} | ({"responseMimeType": "application/json"} if json_puro else {}),
            }
        else:
            url, cab = GROQ_URL, {"Authorization": f"Bearer {p.chave}"}
            corpo = {
                "model": modelo,
                "messages": [
                    {"role": "system", "content": "Responda apenas um objeto JSON válido, sem markdown."},
                    {"role": "user", "content": prompt},
                ],
                "temperature": 0,
            } | ({"response_format": {"type": "json_object"}} if json_puro else {})
        espera_leitura = self.gemini_leitura_s if p.nome == "gemini" else LEITURA_S
        try:
            r = self.sessao.post(url, headers={"Content-Type": "application/json", **cab}, json=corpo,
                                 timeout=(CONEXAO_S, max(1.0, min(espera_leitura, self.resta_s))))  # fmt: skip
        except requests.RequestException as e:
            if isinstance(e, requests.Timeout):
                st[f"{p.nome}_timeouts"] = st.get(f"{p.nome}_timeouts", 0) + 1
            registrar(p.nome, modelo, None, f"{type(e).__name__}: {redigir(str(e), p.chave)}")
            raise _Falha(type(e).__name__, conta=True) from e
        st[f"{p.nome}_http"] = r.status_code
        if r.status_code == 429:
            st[f"{p.nome}_429"] = st.get(f"{p.nome}_429", 0) + 1
        return r

    def _erro_http(self, p: _Provedor, modelo: str, r: Any) -> _Falha:
        s, texto = r.status_code, r.text.lower()
        if s in (401, 403) or (s == 400 and re.search(r"api[ _]key", texto)):
            p.desligado = f"HTTP {s}: chave recusada"
            return _Falha(p.desligado)
        if s == 404 or (s == 400 and re.search(r"model_(?:not_found|decommissioned)", texto)):
            p.descartados.add(modelo)
            return _Falha(f"HTTP {s}: modelo {modelo} indisponível")
        if s == 429:
            espera = espera_pedida(r)
            if espera is not None and espera > ESPERA_MAX_S:
                p.desligado = f"HTTP 429: pediu {espera:.0f} s de espera"
            elif espera:
                p.livre_em = self.relogio() + espera
        return _Falha(f"HTTP {s}", conta=s == 429 or s >= 500)
