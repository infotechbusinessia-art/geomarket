import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { LandingPage } from "./pages/Landing";
import { LeadsPage } from "./pages/Leads";
import { CarteiraPage } from "./pages/Carteira";
import { MercadoPage } from "./pages/Mercado";
import { SeoFoodServicePage } from "./pages/SeoFoodService";
import { AdminPage } from "./pages/Admin";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="admin" element={<AdminPage />} />
        <Route element={<Layout />}>
          <Route index element={<LandingPage />} />
          <Route path="leads" element={<LeadsPage />} />
          <Route path="carteira" element={<CarteiraPage />} />
          <Route path="mercado" element={<MercadoPage />} />
          <Route path="seo/sp/sao-paulo/food-service" element={<SeoFoodServicePage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}