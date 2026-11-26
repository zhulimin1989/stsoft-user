import { isDomesticDeployment } from "@/features/auth/auth-config";
import BillingDomesticPage from "./billing-domestic";
import BillingInternationalPage from "./billing-international";

export default function BillingPage() {
  return isDomesticDeployment() ? <BillingDomesticPage /> : <BillingInternationalPage />;
}
