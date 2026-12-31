-- Apaga o schema operacional do Geo Market (e nomes legados) para recriar limpo.
-- SÓ AMBIENTE LOCAL (RESET_D1=1 ./deploy.sh local). O deploy.mjs recusa este arquivo com --remote.
PRAGMA foreign_keys = OFF;

DROP TABLE IF EXISTS schema_meta;
DROP TABLE IF EXISTS acompanhamento;
DROP TABLE IF EXISTS robo_execucao;
DROP TABLE IF EXISTS enriquecimento_pedido;
DROP TABLE IF EXISTS subtipo_correcao;
DROP TABLE IF EXISTS enriquecimento_frente;
DROP TABLE IF EXISTS enriquecimento;
DROP TABLE IF EXISTS admin_auditoria;
DROP TABLE IF EXISTS controle;
DROP TABLE IF EXISTS robo;
DROP TABLE IF EXISTS lista;
DROP TABLE IF EXISTS acesso;
DROP TABLE IF EXISTS login_codigo;
DROP TABLE IF EXISTS conta_email;
DROP TABLE IF EXISTS sessao;
DROP TABLE IF EXISTS pedido;
DROP TABLE IF EXISTS busca_evento;
DROP TABLE IF EXISTS carga_aplicada;
DROP TABLE IF EXISTS admin_codigo_usado;
DROP TABLE IF EXISTS uso_dia;
DROP TABLE IF EXISTS admin_sessao;
DROP TABLE IF EXISTS metrica_carga;
DROP TABLE IF EXISTS assinatura;
DROP TABLE IF EXISTS ia_uso;
DROP TABLE IF EXISTS optout;
DROP TABLE IF EXISTS compra_item;
DROP TABLE IF EXISTS compra;
DROP TABLE IF EXISTS pagamento;
DROP TABLE IF EXISTS ledger;
DROP TABLE IF EXISTS credito_lote;
DROP TABLE IF EXISTS membro;
DROP TABLE IF EXISTS conta;

-- Nomes antigos (versões anteriores do portal).
DROP TABLE IF EXISTS lead_vitrine;
DROP TABLE IF EXISTS vitrine_lead;
DROP TABLE IF EXISTS entrega_lead;
DROP TABLE IF EXISTS cota_uso_dia;
DROP TABLE IF EXISTS metrica_evento;
DROP TABLE IF EXISTS fonte_saude;
DROP TABLE IF EXISTS admin_login_codigo;
DROP TABLE IF EXISTS visitante;
DROP TABLE IF EXISTS visitante_sessao;

PRAGMA foreign_keys = ON;
