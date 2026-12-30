import { Link } from "react-router-dom";

export function LandingPage() {
  return (
    <section className="hero">
      <div className="hero-bg" aria-hidden />
      <div className="hero-inner">
        <p className="hero-kicker">Inteligência territorial · São Paulo</p>
        <h1>
          <span className="accent">Info Tech BI Geo Market</span>
        </h1>
        <p className="hero-lead">
          Leads de food service em SP com mapa explorável grátis. Pague só na entrega — MEI fica fora
          da vitrine e aparece só na visão agregada de mercado.
        </p>
        <div className="hero-ctas">
          <Link className="btn btn-primary" to="/mercado">
            Explorar mapa
          </Link>
          <Link className="btn btn-secondary" to="/leads">
            Ver leads
          </Link>
        </div>
      </div>
    </section>
  );
}