"""Roteador de LLM gratuito com fallback: Gemini (texto) -> Groq -> Cloudflare Workers AI -> OpenRouter (preparado).

A IA só extrai dados estruturados de texto limpo já coletado do site da empresa. Não busca nada na web.
Workers AI ligado (aprovado pelo revisor) quando há token (WORKERS_AI_API_TOKEN ou GEOMARKET_CLOUDFLARE_API_TOKEN);
WORKERS_AI_LIGADO=0 desliga. Teto de 3.000 NEURÔNIOS por dia (dia UTC), contado pelo campo usage.neurons da resposta;
sem esse campo, estima pelos tokens. Ao atingir o teto, desliga sozinho e registra em admin_auditoria pelo Worker. OpenRouter só entra se OPENROUTER_API_KEY existir (hoje não há chave).
Nunca lança erro: devolve estado ok / pulada / falhou e o motivo de cada provedor.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import time
from dataclasses import dataclass, field
from typing import Any

import requests

from .ia import primeiro_objeto_json, redigir

ORDEM = ("gemini", "groq", "workers_ai", "openrouter")
TIMEOUT = (5, 30)
MAX_TEXTO = 12_000
GEMINI_MODELO = os.environ.get("GEMINI_MODEL", "").strip() or "gemini-2.5-flash-lite"
GROQ_MODELO = os.environ.get("GROQ_MODEL", "").strip() or "llama-3.3-70b-versatile"
# Menor modelo testado que devolve o JSON pedido: ~0,8 a 1,1 neurônio por extração (llama-3.1-8b: ~2,5 a 3,5).
WORKERS_AI_MODELO = os.environ.get("WORKERS_AI_MODEL", "").strip() or "@cf/ibm-granite/granite-4.0-h-micro"
WORKERS_AI_TETO_NEURONIOS_DIA = 3000
# Estimativa conservadora quando a resposta não informa neurônios (granite micro ~0,006/token; llama 8b ~0,015/token).
NEURONIOS_POR_TOKEN_ESTIMADO = 0.02
NEURONIOS_RESERVA_SEM_USO = 10.0
OPENROUTER_MODELO = os.environ.get("OPENROUTER_MODEL", "").strip() or "meta-llama/llama-3.3-70b-instruct:free"
CONTA_CLOUDFLARE = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip() or "7aec01fe9356a5bec1ce430c9ca5f302"
CPF_RE = re.compile(r"\b\d{3}\.\d{3}\.\d{3}-\d{2}\b")

SISTEMA = (
    "Extraia apenas dados da empresa a partir do texto. Responda só um objeto JSON com as chaves: "
    "segmento (texto curto ou null), servicos (lista de até 8 textos curtos), horario (texto ou null), "
    "atende_online (true/false/null). Não inclua nomes de pessoas, CPF nem e-mails pessoais."
)


@dataclass
class Resposta:
    estado: str
    dados: dict[str, Any] = field(default_factory=dict)
    provedor: str = ""
    tentativas: list[str] = field(default_factory=list)


def _ligado(var: str) -> bool:
    return os.environ.get(var, "").strip().lower() in ("1", "true", "sim")


def _token_workers_ai() -> str:
    return os.environ.get("WORKERS_AI_API_TOKEN", "").strip() or os.environ.get("GEOMARKET_CLOUDFLARE_API_TOKEN", "").strip()


def _workers_ai_ligado() -> bool:
    v = os.environ.get("WORKERS_AI_LIGADO", "").strip().lower()
    if v in ("0", "false", "nao", "não"):
        return False
    return bool(_token_workers_ai())


class ContadorNeuronios:
    """Neurônios do Workers AI usados no dia (UTC). Persistente em arquivo JSON; no Actions, cifrado na release privada."""

    def __init__(self, caminho: str | os.PathLike[str] | None = None, teto: float = WORKERS_AI_TETO_NEURONIOS_DIA):
        self.caminho = Path(caminho) if caminho else None
        self.teto = teto
        self.estado = self._ler()

    def _dia(self) -> str:
        return time.strftime("%Y-%m-%d", time.gmtime())

    def _ler(self) -> dict[str, Any]:
        d: dict[str, Any] = {}
        if self.caminho and self.caminho.exists():
            try:
                d = json.loads(self.caminho.read_text())
            except (OSError, ValueError):
                d = {}
        if d.get("dia") != self._dia():
            d = {"dia": self._dia(), "neuronios": 0.0, "chamadas": 0, "desligado_registrado": False}
        return d

    def usados(self) -> float:
        if self.estado.get("dia") != self._dia():
            self.estado = self._ler()
        return float(self.estado.get("neuronios") or 0)

    def permite(self, reserva: float = NEURONIOS_RESERVA_SEM_USO) -> bool:
        return self.usados() + reserva <= self.teto

    def somar(self, n: float) -> float:
        self.usados()
        self.estado["neuronios"] = round(float(self.estado.get("neuronios") or 0) + max(0.0, float(n)), 4)
        self.estado["chamadas"] = int(self.estado.get("chamadas") or 0) + 1
        self._gravar()
        return self.estado["neuronios"]

    def _gravar(self) -> None:
        if self.caminho:
            self.caminho.parent.mkdir(parents=True, exist_ok=True)
            self.caminho.write_text(json.dumps(self.estado))


def registrar_desligamento(contador: ContadorNeuronios) -> bool:
    """Registra uma vez por dia, em admin_auditoria, que o Workers AI desligou pelo teto de neurônios."""
    if contador.estado.get("desligado_registrado"):
        return False
    api = os.environ.get("GEOMARKET_API_URL", "").strip().rstrip("/")
    tok = os.environ.get("ROBO_TOKEN", "").strip()
    ok = False
    if api and tok:
        try:
            r = requests.post(f"{api}/api/robos/auditoria", headers={"Authorization": f"Bearer {tok}"}, timeout=20,
                              json={"acao": "workers_ai.teto", "dados": {"teto_neuronios": contador.teto,
                                                                        "usados": contador.usados(), "dia": contador.estado.get("dia")}})
            ok = r.ok
        except requests.RequestException:
            ok = False
    contador.estado["desligado_registrado"] = True
    contador.estado["desligado_auditoria_ok"] = ok
    contador._gravar()
    return ok


_CONTADOR: ContadorNeuronios | None = None


def contador_padrao() -> ContadorNeuronios:
    global _CONTADOR
    if _CONTADOR is None:
        _CONTADOR = ContadorNeuronios(os.environ.get("WORKERS_AI_CONTADOR") or None)
    return _CONTADOR


def provedores_disponiveis() -> list[str]:
    out = []
    if os.environ.get("GEMINI_API_KEY", "").strip():
        out.append("gemini")
    if os.environ.get("GROQ_API_KEY", "").strip():
        out.append("groq")
    if _workers_ai_ligado():
        out.append("workers_ai")
    if os.environ.get("OPENROUTER_API_KEY", "").strip():
        out.append("openrouter")
    return out


def limpar_texto(texto: str) -> str:
    """Tira marcação residual e corta o texto; remove CPF antes de enviar."""
    t = re.sub(r"<[^>]+>", " ", texto or "")
    t = CPF_RE.sub(" ", t)
    t = re.sub(r"\s+", " ", t).strip()
    return t[:MAX_TEXTO]


def _neuronios(j: dict[str, Any]) -> float:
    uso = j.get("usage") if isinstance(j, dict) else None
    if isinstance(uso, dict):
        if isinstance(uso.get("neurons"), (int, float)):
            return float(uso["neurons"])
        tot = uso.get("total_tokens") or ((uso.get("prompt_tokens") or 0) + (uso.get("completion_tokens") or 0))
        if tot:
            return float(tot) * NEURONIOS_POR_TOKEN_ESTIMADO
    return NEURONIOS_RESERVA_SEM_USO


def _chamar(nome: str, prompt: str, sessao: Any, uso: dict[str, Any] | None = None) -> tuple[str, str]:
    msgs = [{"role": "system", "content": SISTEMA}, {"role": "user", "content": prompt}]
    if nome == "gemini":
        chave = os.environ["GEMINI_API_KEY"].strip()
        url = "https://generativelanguage.googleapis.com/v1beta/models/" + GEMINI_MODELO + ":generateContent"
        corpo = {
            "systemInstruction": {"parts": [{"text": SISTEMA}]},
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {"temperature": 0, "responseMimeType": "application/json"},
        }
        r = sessao.post(url, headers={"x-goog-api-key": chave, "Content-Type": "application/json"}, json=corpo, timeout=TIMEOUT)
        if r.status_code >= 400:
            return "", f"HTTP {r.status_code}"
        partes = ((r.json().get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
        return " ".join(str(p.get("text", "")) for p in partes if isinstance(p, dict)), ""
    if nome == "groq":
        url, chave, modelo = "https://api.groq.com/openai/v1/chat/completions", os.environ["GROQ_API_KEY"].strip(), GROQ_MODELO
    elif nome == "workers_ai":
        url = "https://api.cloudflare.com/client/v4/accounts/" + CONTA_CLOUDFLARE + "/ai/run/" + WORKERS_AI_MODELO
        chave, modelo = _token_workers_ai(), None
    else:
        url, chave, modelo = "https://openrouter.ai/api/v1/chat/completions", os.environ["OPENROUTER_API_KEY"].strip(), OPENROUTER_MODELO
    corpo2: dict[str, Any] = {"messages": msgs, "temperature": 0, "max_tokens": 600}
    if modelo:
        corpo2["model"] = modelo
    r = sessao.post(url, headers={"Authorization": "Bearer " + chave, "Content-Type": "application/json"}, json=corpo2, timeout=TIMEOUT)
    if r.status_code >= 400:
        return "", f"HTTP {r.status_code}"
    j = r.json()
    if nome == "workers_ai":
        res = j.get("result") or {}
        if uso is not None:
            uso["neuronios"] = _neuronios(res if isinstance(res, dict) else {})
        if isinstance(res, dict) and not res.get("response") and not res.get("choices"):
            return "", "sem resposta"
        if isinstance(res.get("response"), (dict, list)):
            return json.dumps(res["response"], ensure_ascii=False), ""
        if res.get("response"):
            return str(res["response"]), ""
        j = res if isinstance(res, dict) and res.get("choices") else j
    try:
        return str(j["choices"][0]["message"].get("content") or ""), ""
    except (KeyError, IndexError, TypeError, AttributeError):
        return "", "corpo inesperado"


def extrair(texto: str, *, sessao: Any = None, ordem: tuple[str, ...] = ORDEM) -> Resposta:
    sessao = sessao or requests.Session()
    limpo = limpar_texto(texto)
    disponiveis = provedores_disponiveis()
    resp = Resposta("pulada")
    if not limpo:
        resp.tentativas.append("texto vazio")
        return resp
    chamou = False
    for nome in ordem:
        if nome not in disponiveis:
            resp.tentativas.append(f"{nome}: indisponível ou desligado")
            continue
        contador = contador_padrao() if nome == "workers_ai" else None
        if contador is not None and not contador.permite():
            registrar_desligamento(contador)
            resp.tentativas.append(f"workers_ai: desligado pelo teto de {contador.teto} neurônios/dia")
            continue
        chamou = True
        t0 = time.monotonic()
        uso: dict[str, Any] = {}
        try:
            bruto, erro = _chamar(nome, limpo, sessao, uso)
        except (requests.RequestException, ValueError) as e:
            bruto, erro = "", type(e).__name__
        if contador is not None:
            contador.somar(float(uso.get("neuronios", NEURONIOS_RESERVA_SEM_USO)))
            if not contador.permite(0):
                registrar_desligamento(contador)
        dt = round(time.monotonic() - t0, 2)
        if erro:
            resp.tentativas.append(f"{nome}: {redigir(erro)} ({dt}s)")
            continue
        obj = primeiro_objeto_json(bruto)
        if isinstance(obj, list) and obj and isinstance(obj[0], dict):
            obj = obj[0]
        if not isinstance(obj, dict):
            resp.tentativas.append(f"{nome}: JSON inválido ({dt}s)")
            continue
        resp.tentativas.append(f"{nome}: ok ({dt}s)")
        resp.estado, resp.dados, resp.provedor = "ok", _filtrar(obj), nome
        return resp
    resp.estado = "falhou" if chamou else "pulada"
    return resp


_PERMITIDOS = ("segmento", "servicos", "horario", "atende_online")


def _filtrar(obj: dict[str, Any]) -> dict[str, Any]:
    out = {}
    for k in _PERMITIDOS:
        v = obj.get(k)
        if isinstance(v, str) and CPF_RE.search(v):
            v = None
        if isinstance(v, list):
            v = [str(x)[:80] for x in v[:8] if not CPF_RE.search(str(x))]
        if k == "atende_online" and not isinstance(v, bool) and v is not None:
            t = str(v).strip().lower()
            v = True if t in ("true", "sim", "yes") else False if t in ("false", "nao", "não", "no") else None
        out[k] = v
    return out


CONTADOR_PRIVADO = "workers-ai-neuronios.aes"


def abrir_contador_privado() -> tuple[Any, ContadorNeuronios] | None:
    """Carrega o contador diário de neurônios da release privada (cifrado) para um arquivo temporário local."""
    repo = os.environ.get("GEOMARKET_REPO_DADOS", "").strip()
    tok = (os.environ.get("DADOS_TOKEN", "") or os.environ.get("GITHUB_DATA_TOKEN", "")).strip()
    if not repo or not tok:
        return None
    import tempfile

    from geomarket.enriquecimento.coletor_executar import ler_json_cifrado
    from geomarket.enriquecimento.deposito import Deposito, ETIQUETA
    from geomarket.publicar import Release

    rel = Release(repo, tok, ETIQUETA)
    rel.exigir_privado()
    if not rel.abrir(criar=False):
        return None
    dep = Deposito(rel)
    d = ler_json_cifrado(dep, CONTADOR_PRIVADO, "workers-ai/neuronios")
    caminho = Path(tempfile.mkdtemp()) / "workers-ai-neuronios.json"
    if isinstance(d, dict):
        caminho.write_text(json.dumps(d))
    global _CONTADOR
    _CONTADOR = ContadorNeuronios(caminho)
    return dep, _CONTADOR


def salvar_contador_privado(dep: Any, contador: ContadorNeuronios) -> None:
    from geomarket.enriquecimento.coletor_executar import gravar_json_cifrado

    gravar_json_cifrado(dep, CONTADOR_PRIVADO, "workers-ai/neuronios", contador.estado)
