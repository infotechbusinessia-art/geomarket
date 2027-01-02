export function Robo() {
  return (
    <div className="pagina texto">
      <h1>Robô do Geo Market: contato e exclusão de sites</h1>
      <p>
        O Info Tech BI Geo Market usa um robô próprio, identificado como <strong>InfoTechBI-GeoMarketBot</strong>, para ler sites
        públicos de empresas. Esta página é o contato do robô, informado no User-Agent dele.
      </p>

      <h2>O que o robô coleta</h2>
      <ul className="lista-simples">
        <li>Só dados da própria empresa publicados no site dela: endereço do site, link do cardápio, telefone e e-mail corporativos (como contato@ ou comercial@), horário de funcionamento e sinais de que o site está ativo.</li>
        <li>Não coleta nome, CPF, e-mail pessoal nem qualquer dado de pessoa física.</li>
        <li>Não copia textos de avaliações nem nomes de quem avaliou.</li>
        <li>Não visita redes sociais, Google Maps nem buscadores.</li>
      </ul>

      <h2>Regras que o robô segue</h2>
      <ul className="lista-simples">
        <li>Lê o robots.txt de cada site antes de qualquer página. Se o robots.txt proíbe, ou se não dá para lê-lo, o robô não entra.</li>
        <li>Espera pelo menos 2 segundos entre duas visitas ao mesmo site e respeita o Crawl-delay publicado.</li>
        <li>Abre no máximo 3 páginas por site e não segue links para outros domínios.</li>
        <li>Volta ao mesmo site só depois de 30 dias.</li>
        <li>Para de visitar o site se encontrar captcha, bloqueio de firewall, pedido de login ou limite de acessos.</li>
      </ul>

      <h2>Como pedir para o robô não visitar um site</h2>
      <p>
        Mande um e-mail para <strong>infotech ponto business ponto ia arroba gmail ponto com</strong> com o assunto
        "Excluir site do robô" e o domínio (por exemplo, minhaempresa.com.br). Também aceitamos o pedido pelo formulário de{" "}
        <a href="/privacidade">Privacidade e remoção</a> se ele for sobre a empresa.
      </p>
      <p>
        O domínio entra na lista de exclusão, publicada no repositório do projeto, e o robô deixa de visitá-lo a partir da execução
        seguinte. Se preferir bloquear direto, basta proibir o robô no robots.txt do site:
      </p>
      <pre>
        <code>{"User-agent: InfoTechBI-GeoMarketBot\nDisallow: /"}</code>
      </pre>
      <p>Reclamações sobre o comportamento do robô podem ser enviadas pelo mesmo e-mail e são analisadas.</p>
    </div>
  );
}
