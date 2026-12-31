# Runbook — incidente LGPD

1. Conter: tirar o Worker `geomarket-api` do ar no painel da Cloudflare (desativar a rota `workers.dev`) e, se o painel admin foi exposto, rodar `./deploy.sh novo-codigo`, que encerra as sessões.
2. Avaliar: quantos leads/contatos expostos; se houve MEI ou pessoa natural com contato.
3. Notificar: encarregado → ANPD e titulares se risco relevante (prazos legais — conferir com advogado).
4. Corrigir: republicar versão limpa; porta MEI zero / pessoa natural obrigatórias.
5. Registrar: timeline no canal admin; lições no ADR.
