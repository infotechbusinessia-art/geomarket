import { Link } from "react-router-dom";

export function Termos() {
  return (
    <div className="pagina texto">
      <h1>Termos de uso</h1>
      <p className="nota">Esta é uma versão de teste. Os pagamentos são simulados e nenhum valor é cobrado.</p>

      <h2>O que é o serviço</h2>
      <p>
        O Info Tech BI Geo Market organiza dados públicos de empresas e estatísticas do IBGE para você achar possíveis clientes e estimar
        mercados. Os dados cadastrais são os que cada empresa declarou à Receita Federal.
      </p>

      <h2>Como você pode usar os dados</h2>
      <ul className="lista-simples">
        <li>Para contato comercial entre empresas, análise de mercado e atualização do seu próprio cadastro.</li>
        <li>Quem pedir para não ser procurado precisa ser atendido e retirado da sua lista.</li>
        <li>Não é permitido revender ou publicar os arquivos, enviar mensagens em massa sem identificação ou usar os dados para decidir crédito, seguro ou contratação de pessoas.</li>
        <li>Ao receber dados de contato, você passa a responder pelo uso que faz deles, como prevê a Lei Geral de Proteção de Dados.</li>
      </ul>

      <h2>Limites do que entregamos</h2>
      <ul className="lista-simples">
        <li>Telefone e e-mail não são testados por ligação ou envio. Podem estar desatualizados.</li>
        <li>A atividade é a principal declarada no CNPJ e pode não ser a que a empresa exerce hoje.</li>
        <li>Consumo, renda e participação são estimativas, mostradas em faixa. Não garantem venda nem resultado.</li>
      </ul>

      <h2>Créditos</h2>
      <p>
        Um crédito comprado vale por um ano; o de boas-vindas, por 30 dias. A mesma empresa não é cobrada duas vezes na mesma conta, no
        nível em que foi comprada. Quando os pagamentos forem reais, estas regras serão revistas e avisadas antes.
      </p>

      <h2>Privacidade</h2>
      <p>
        O que guardamos e como tirar uma empresa da base está em <Link to="/privacidade">Privacidade e remoção</Link>.
      </p>
    </div>
  );
}
