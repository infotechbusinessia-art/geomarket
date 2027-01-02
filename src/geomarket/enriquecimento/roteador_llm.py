"""Roteador de LLM gratuito com fallback: Gemini (texto) -> Groq -> Cloudflare Workers AI -> OpenRouter (preparado).

A IA só extrai dados estruturados de texto limpo já coletado do site da empresa. Não busca nada na web.
Workers AI só entra se WORKERS_AI_LIGADO=1 (o token GEOMARKET_CLOUDFLARE_API_TOKEN consegue chamar a API, mas ligar
fica para aprovação do revisor). OpenRouter só entra se OPENROUTER_API_KEY existir (hoje não há chave).
Nunca lança erro: devolve estado ok / pulada / falhou e o motivo de cada provedor.
"""

from __future__ import annotations

import json
import os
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
WORKERS_AI_MODELO = os.environ.get("WORKERS_AI_MODEL", "").strip() or "@cf/meta/llama-3.1-8b-instruct"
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


def provedores_disponiveis() -> list[str]:
    out = []
    if os.environ.get("GEMINI_API_KEY", "").strip():
        out.append("gemini")
    if os.environ.get("GROQ_API_KEY", "").strip():
        out.append("groq")
    if _ligado("WORKERS_AI_LIGADO") and os.environ.get("GEOMARKET_CLOUDFLARE_API_TOKEN", "").strip():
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


def _chamar(nome: str, prompt: str, sessao: Any) -> tuple[str, str]:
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
        chave, modelo = os.environ["GEOMARKET_CLOUDFLARE_API_TOKEN"].strip(), None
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
        chamou = True
        t0 = time.monotonic()
        try:
            bruto, erro = _chamar(nome, limpo, sessao)
        except (requests.RequestException, ValueError) as e:
            bruto, erro = "", type(e).__name__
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
        out[k] = v
    return out
