import { isDomesticDeployment } from "@/features/auth/auth-config";
import DomesticInvoicesPage from "./invoices-domestic";
import InternationalInvoicesPage from "./invoices-international";

export default function InvoicesPage() {
  return isDomesticDeployment() ? <DomesticInvoicesPage /> : <InternationalInvoicesPage />;
}
