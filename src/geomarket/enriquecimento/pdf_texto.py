"""Texto de um PDF, em processo separado: arquivo malformado não trava nem derruba o robô.

Uso: python -I pdf_texto.py < arquivo.pdf   → uma linha de texto por linha do PDF
"""

from __future__ import annotations

import io
import subprocess
import sys

PAGINAS, TEMPO_S, MEMORIA, MAX_TEXTO = 8, 20, 1_500_000_000, 200_000


def extrair(corpo: bytes) -> str | None:
    """None quando o arquivo não pôde ser lido; texto vazio quando ele é só imagem."""
    try:
        r = subprocess.run([sys.executable, "-I", __file__], input=corpo, capture_output=True, timeout=TEMPO_S, check=False)
    except (subprocess.TimeoutExpired, OSError):
        return None
    return r.stdout.decode("utf-8", "replace")[:MAX_TEXTO] if r.returncode == 0 else None


def _principal() -> None:
    try:
        import resource

        resource.setrlimit(resource.RLIMIT_AS, (MEMORIA, MEMORIA))
        resource.setrlimit(resource.RLIMIT_CPU, (TEMPO_S, TEMPO_S))
    except (ImportError, ValueError, OSError):
        pass
    import logging

    from pypdf import PdfReader

    logging.disable(logging.CRITICAL)
    leitor = PdfReader(io.BytesIO(sys.stdin.buffer.read()))
    n = 0
    for i in range(min(PAGINAS, len(leitor.pages))):
        t = leitor.pages[i].extract_text() or ""
        n += len(t)
        sys.stdout.buffer.write((t + "\n").encode("utf-8", "replace"))
        if n > MAX_TEXTO:
            break


if __name__ == "__main__":
    _principal()
