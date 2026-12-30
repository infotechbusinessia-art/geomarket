import { NavLink, Outlet } from "react-router-dom";
import { IaChatPanel } from "./IaChatPanel";

export function Layout() {
  return (
    <div className="app-shell">
      <div className="app-main">
        <header className="site-nav">
          <NavLink to="/" className="brand">
            Info Tech BI Geo Market
          </NavLink>
          <nav>
            <NavLink to="/mercado" className={({ isActive }) => (isActive ? "active" : undefined)}>
              Mapa mercado
            </NavLink>
            <NavLink to="/leads" className={({ isActive }) => (isActive ? "active" : undefined)}>
              Leads
            </NavLink>
            <NavLink to="/carteira" className={({ isActive }) => (isActive ? "active" : undefined)}>
              Carteira
            </NavLink>
            <NavLink
              to="/seo/sp/sao-paulo/food-service"
              className={({ isActive }) => (isActive ? "active" : undefined)}
            >
              SEO SP
            </NavLink>
            <NavLink to="/admin" className={({ isActive }) => (isActive ? "active" : undefined)}>
              Admin
            </NavLink>
          </nav>
        </header>
        <Outlet />
      </div>
      <IaChatPanel />
    </div>
  );
}