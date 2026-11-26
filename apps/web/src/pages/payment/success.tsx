import { Link, useSearchParams } from "react-router-dom";
import { CheckCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  API_WORKBENCH_RETURN_TO,
  paymentReturnButtonLabel,
  safePaymentReturnTo,
} from "@/pages/payment/payment-return";

export function PaymentSuccessPage() {
  const [searchParams] = useSearchParams();
  const returnTo = safePaymentReturnTo(searchParams.get("returnTo"), API_WORKBENCH_RETURN_TO);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-4 text-center">
      <CheckCircle className="h-16 w-16 text-emerald-500" />
      <h1 className="mt-6 text-3xl font-bold text-neutral-900">
        支付成功！
      </h1>
      <p className="mt-3 text-lg text-neutral-500">
        支付完成后即可继续使用服务。
      </p>
      <Link to={returnTo} className="mt-8">
        <Button size="lg">{paymentReturnButtonLabel(returnTo, "返回工作台")}</Button>
      </Link>
    </div>
  );
}
