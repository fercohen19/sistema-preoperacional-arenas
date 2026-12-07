import { AppShell } from "@/components/app-shell";
import { AuthGuard } from "@/components/auth-guard";
import { SocialSecurityPanel } from "@/components/social-security-panel";

export default function AdminSocialSecurityPage() {
  return (
    <AppShell
      eyebrow="Talento humano"
      title="Seguridad social y parafiscales"
      subtitle="Planillas PILA de Aportes en Linea: que periodo esta pendiente y cuanto se va a pagar, soportes PDF de cada pago, gasto mensual y certificacion para clientes corporativos."
    >
      <AuthGuard requiredRole="administrador">
        <SocialSecurityPanel />
      </AuthGuard>
    </AppShell>
  );
}
