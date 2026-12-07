import { AppShell } from "@/components/app-shell";
import { AuthGuard } from "@/components/auth-guard";
import { MaintenanceAlertsPanel } from "@/components/maintenance-alerts-panel";

export default function AdminAlertsPage() {
  return (
    <AppShell
      eyebrow="Control de mantenimiento vehicular"
      title="Alertas y seguimiento"
      subtitle="Mantenimiento preventivo, revision mensual, SOAT, tecnomecanica y licencias: que esta vencido, que se acerca, quien es responsable y como va el cumplimiento de cada vehiculo."
    >
      <AuthGuard requiredRole="administrador">
        <MaintenanceAlertsPanel />
      </AuthGuard>
    </AppShell>
  );
}
