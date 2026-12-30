import { stripPersonFields } from "../guards.js";
import type { SinalAgregado } from "../types.js";

export interface InstagramGraphClient {
  fetchBusinessDiscovery(username: string): Promise<SinalAgregado>;
}

/**
 * Instagram Graph API — Business Discovery.
 * Sem INSTAGRAM_GRAPH_TOKEN o conector fica desligado com mensagem clara.
 */
export function createInstagramGraphConnector(token: string): InstagramGraphClient {
  if (!token) {
    return {
      async fetchBusinessDiscovery() {
        throw new Error(
          "Instagram Graph desligado: defina o segredo INSTAGRAM_GRAPH_TOKEN (conta Instagram Business do projeto).",
        );
      },
    };
  }

  return {
    async fetchBusinessDiscovery(username: string): Promise<SinalAgregado> {
      // Em produção: GET graph.facebook.com/v21.0/{ig-user-id}?fields=business_discovery.username(x){followers_count,media_count,media.limit(1){timestamp}}
      // Aqui só o contrato tipado — chamada real exige token e app Meta.
      void username;
      void token;
      return {
        fonte: "instagram_graph",
        coletado_em: new Date().toISOString(),
        metricas: stripPersonFields({
          followers_count: null,
          media_count: null,
          last_post_date: null,
          note: "configure_token_and_call_graph_api",
        }),
      };
    },
  };
}
